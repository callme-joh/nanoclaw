/**
 * Digest generator — fetches Slack messages and produces summaries
 * using the secretary agent prompt.
 *
 * Supports daily, weekly, and monthly digests with different prompts.
 * Results are posted to Slack + Telegram simultaneously.
 */
import fs from 'fs';
import path from 'path';
import { WebClient } from '@slack/web-api';

import {
  DIGEST_CHANNEL_IDS,
  DIGEST_POST_CHANNEL,
  SLACK_ADMIN_USER_ID,
  GROUPS_DIR,
  TELEGRAM_ADMIN_CHAT_ID,
  DATA_DIR,
} from '../config.js';
import { logger } from '../logger.js';
import { summarize } from './llm-client.js';
import { setPendingApproval } from './approval-store.js';
import { checkDigestOrAlert } from './digest-sanity.js';
import type { DigestResult, DigestType, IntegrationDeps } from './types.js';

/** Build a Telegram alert sink for the admin chat, or null if unconfigured. */
function adminAlertSink(
  deps: IntegrationDeps,
): ((msg: string) => Promise<void>) | null {
  if (!TELEGRAM_ADMIN_CHAT_ID) return null;
  return (msg) => deps.sendToTelegram(TELEGRAM_ADMIN_CHAT_ID, msg);
}

// ── Prompts per digest type ──

const DAILY_PROMPT = `아래 슬랙 채널 메시지를 요약해줘.

형식:
- 핵심 주제 3~5개 (한 줄씩)
- 주제별 요약 (2~3문장)
- 결정/합의 사항 별도 표기
- 후속 작업(TODO) 별도 표기

전체 500자 이내. 한국어로 작성.`;

const WEEKLY_PROMPT = `이번 주 슬랙 메시지를 주간 요약해줘.

형식:
- 이번 주 핵심 성과/진행 사항
- 미해결 이슈
- 다음 주 예정 작업
- 팀 무드/트렌드

전체 800자 이내. 한국어로 작성.`;

const MONTHLY_PROMPT = `이번 달 슬랙 메시지를 월간 종합 요약해줘.

형식:
- 월간 핵심 성과 및 진행 사항
- 주요 결정/합의 사항
- 미해결 이슈 및 리스크
- 팀 트렌드 및 전략적 시사점
- 다음 달 주요 예정 사항

전체 1200자 이내. 한국어로 작성.`;

const PROMPTS: Record<DigestType, string> = {
  daily: DAILY_PROMPT,
  weekly: WEEKLY_PROMPT,
  monthly: MONTHLY_PROMPT,
};

// ── Time ranges per digest type ──

/**
 * Compute Slack API oldest/latest timestamps.
 * @param type   Digest type (daily / weekly / monthly)
 * @param date   Optional ISO date string "YYYY-MM-DD" in KST for a specific day.
 *               When provided, returns the full KST day regardless of `type`.
 */
function getTimeRange(
  type: DigestType,
  date?: string,
): { oldest: string; latest?: string; label: string } {
  if (date) {
    // Parse as a KST day (UTC+9): YYYY-MM-DD 00:00 KST → YYYY-MM-DD 23:59:59 KST
    const startKst = new Date(`${date}T00:00:00+09:00`);
    const endKst = new Date(`${date}T23:59:59+09:00`);
    return {
      oldest: String(startKst.getTime() / 1000),
      latest: String(endKst.getTime() / 1000),
      label: `${date} (KST)`,
    };
  }
  const now = Date.now() / 1000;
  switch (type) {
    case 'daily':
      return { oldest: String(now - 86400), label: '최근 24시간' };
    case 'weekly':
      return { oldest: String(now - 86400 * 7), label: '최근 7일' };
    case 'monthly':
      return { oldest: String(now - 86400 * 30), label: '최근 30일' };
  }
}

// ── Core logic ──

/** Build a Slack user-ID → display-name map. */
export async function buildUserMap(
  slackClient: WebClient,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const resp = await slackClient.users.list({});
    for (const member of resp.members || []) {
      if (member.id) {
        map.set(
          member.id,
          member.profile?.real_name || member.name || member.id,
        );
      }
    }
  } catch {
    /* fallback to raw IDs */
  }
  return map;
}

/** Fetch messages from configured Slack channels. */
async function fetchSlackMessages(
  slackClient: WebClient,
  channelIds: string[],
  oldest: string,
  latest?: string,
): Promise<{ channel: string; messages: string[] }[]> {
  const userMap = await buildUserMap(slackClient);
  const results: { channel: string; messages: string[] }[] = [];

  for (const channelId of channelIds) {
    try {
      const resp = await slackClient.conversations.history({
        channel: channelId,
        oldest,
        ...(latest ? { latest } : {}),
        limit: 500,
      });

      const msgs = (resp.messages || [])
        .filter((m) => m.text && !m.bot_id)
        .map((m) => {
          const ts = m.ts
            ? new Date(parseFloat(m.ts) * 1000).toISOString().slice(0, 16)
            : '';
          const displayName =
            (m.user && userMap.get(m.user)) || m.user || 'unknown';
          return `[${ts}] ${displayName}: ${m.text}`;
        });

      if (msgs.length > 0) {
        // Get channel name
        let channelName = channelId;
        try {
          const info = await slackClient.conversations.info({
            channel: channelId,
          });
          channelName = info.channel?.name || channelId;
        } catch {
          /* use ID as fallback */
        }
        results.push({ channel: channelName, messages: msgs });
      }
    } catch (err) {
      logger.error({ channelId, err }, 'Failed to fetch Slack channel history');
    }
  }

  return results;
}

/** Format fetched messages into a single text block for the LLM. */
function formatMessagesForLlm(
  data: { channel: string; messages: string[] }[],
  label: string,
): string {
  if (data.length === 0) return '';

  const sections = data.map(
    (d) =>
      `## #${d.channel} (${d.messages.length}건)\n${d.messages.join('\n')}`,
  );
  return `# 슬랙 채널 메시지 (${label})\n\n${sections.join('\n\n')}`;
}

/** Load the secretary agent system prompt from groups/secretary/CLAUDE.md. */
function loadSecretaryPrompt(): string {
  const promptPath = path.join(GROUPS_DIR, 'secretary', 'CLAUDE.md');
  try {
    return fs.readFileSync(promptPath, 'utf-8');
  } catch {
    return '당신은 슬랙 채널 데이터를 분석하고 핵심 요약을 제공하는 비서 에이전트입니다. 객관적 사실 중심으로, 한국어로 작성하세요.';
  }
}

/** Save digest result to archive. */
function saveArchive(type: DigestType, result: DigestResult): void {
  const dir = path.join(DATA_DIR, 'digests', type);
  fs.mkdirSync(dir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const filePath = path.join(dir, `${date}.json`);
  fs.writeFileSync(filePath, JSON.stringify(result, null, 2), 'utf-8');
  logger.info({ type, filePath }, 'Digest archived');
}

/**
 * Generate and distribute a digest.
 * Returns the summary text, or null if no messages were found.
 */
export async function runDigest(
  type: DigestType,
  deps: IntegrationDeps,
  channelIds?: string[],
  date?: string,
  options?: { skipTelegram?: boolean },
): Promise<string | null> {
  const slackClient = deps.getSlackClient();
  if (!slackClient) {
    logger.warn('Slack client not available, cannot generate digest');
    return null;
  }

  const targetChannels = channelIds || DIGEST_CHANNEL_IDS;
  if (targetChannels.length === 0) {
    logger.warn('No DIGEST_CHANNEL_IDS configured');
    return null;
  }

  const { oldest, latest, label } = getTimeRange(type, date);
  logger.info(
    { type, date, channels: targetChannels.length, label },
    'Starting digest',
  );

  // 1. Fetch Slack messages
  const data = await fetchSlackMessages(
    slackClient,
    targetChannels,
    oldest,
    latest,
  );
  const totalMessages = data.reduce((sum, d) => sum + d.messages.length, 0);

  if (totalMessages === 0) {
    logger.info({ type }, 'No messages found for digest');
    return null;
  }

  // 2. Generate summary via LLM
  const messagesText = formatMessagesForLlm(data, label);
  const systemPrompt = loadSecretaryPrompt();
  const digestPrompt = PROMPTS[type];
  const fullSystemPrompt = `${systemPrompt}\n\n${digestPrompt}`;

  const summary = await summarize(fullSystemPrompt, messagesText);

  // 3. Format and distribute
  const header =
    type === 'daily'
      ? '📋 Daily Digest'
      : type === 'weekly'
        ? '📊 Weekly Digest'
        : '📈 Monthly Digest';
  const fullText = `${header}\n\n${summary}`;

  // Sanity check once up-front. If the body is unsafe (raw JSON / work-log
  // banner), block ALL outbound paths — DM, channel approval, Telegram —
  // and dispatch an out-of-band alert via Telegram.
  const bodyClean = await checkDigestOrAlert(
    fullText,
    `digest:${type}`,
    adminAlertSink(deps),
  );

  if (bodyClean) {
    // Send full text to admin via Slack DM
    if (SLACK_ADMIN_USER_ID) {
      await deps.sendSlackDm(SLACK_ADMIN_USER_ID, fullText);
    }

    // Hold digest pending approval before posting to the channel
    if (DIGEST_POST_CHANNEL) {
      setPendingApproval({
        type,
        fullText,
        targetChannelId: DIGEST_POST_CHANNEL,
        generatedAt: new Date().toISOString(),
      });
    }

    // Send full digest to Telegram (max 4096 chars — our summaries are well within this)
    // skipTelegram: morning-briefing sends its own unified TG message
    if (!options?.skipTelegram && TELEGRAM_ADMIN_CHAT_ID) {
      const approveHint = DIGEST_POST_CHANNEL
        ? '\n\n✅ 채널 게시: /run approve'
        : '';
      await deps.sendToTelegram(
        TELEGRAM_ADMIN_CHAT_ID,
        `${header}\n\n${summary}${approveHint}`,
      );
    }
  }

  // 4. Archive — written even when blocked, so the bad payload is preserved
  // for post-mortem alongside a `blocked` marker.
  const result: DigestResult = {
    type,
    summary,
    messageCount: totalMessages,
    channelCount: data.length,
    generatedAt: new Date().toISOString(),
    ...(bodyClean ? {} : { blocked: true }),
  };
  saveArchive(type, result);

  logger.info(
    {
      type,
      messageCount: totalMessages,
      summaryLength: summary.length,
      blocked: !bodyClean,
    },
    'Digest completed',
  );

  // When the body was blocked by the sanity guard, return null so callers
  // (e.g. morning-briefing) do not embed the unsafe summary downstream.
  return bodyClean ? summary : null;
}

/**
 * Run an ad-hoc briefing for a specific Slack channel.
 * Used by the /brief Telegram command.
 */
export async function runBriefing(
  channelId: string,
  periodHours: number,
  deps: IntegrationDeps,
): Promise<string | null> {
  const slackClient = deps.getSlackClient();
  if (!slackClient) return null;

  const oldest = String(Date.now() / 1000 - periodHours * 3600);
  const data = await fetchSlackMessages(slackClient, [channelId], oldest);

  if (data.length === 0 || data[0].messages.length === 0) {
    return '해당 채널에 지정 기간 동안 메시지가 없습니다.';
  }

  const label =
    periodHours <= 24
      ? `최근 ${periodHours}시간`
      : `최근 ${Math.round(periodHours / 24)}일`;
  const messagesText = formatMessagesForLlm(data, label);
  const systemPrompt = loadSecretaryPrompt();
  const briefPrompt = `아래 슬랙 채널 메시지를 브리핑해줘. 핵심 내용을 간결하게 정리하고, 중요도 순으로 나열해줘. 한국어로 작성.`;

  return summarize(`${systemPrompt}\n\n${briefPrompt}`, messagesText);
}
