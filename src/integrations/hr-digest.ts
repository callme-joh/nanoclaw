/**
 * HR Digest — analyzes Slack messages from an HR perspective.
 * Uses a specialized HR agent prompt with organizational psychology techniques.
 *
 * Security: Output is restricted to HR_DIGEST_CHANNEL (private) and ADMIN_CHAT_ID only.
 */
import fs from 'fs';
import path from 'path';
import { WebClient } from '@slack/web-api';

import {
  SLACK_ADMIN_USER_ID,
  GROUPS_DIR,
  TELEGRAM_ADMIN_CHAT_ID,
  DATA_DIR,
} from '../config.js';
import { logger } from '../logger.js';
import { summarize } from './llm-client.js';
import { checkDigestOrAlert } from './digest-sanity.js';
import type { IntegrationDeps } from './types.js';

/** Load HR analyst system prompt from groups/hr-analyst/CLAUDE.md. */
function loadHrPrompt(): string {
  const promptPath = path.join(GROUPS_DIR, 'hr-analyst', 'CLAUDE.md');
  try {
    return fs.readFileSync(promptPath, 'utf-8');
  } catch {
    return HR_FALLBACK_PROMPT;
  }
}

const HR_FALLBACK_PROMPT = `당신은 조직 커뮤니케이션 데이터를 HR 관점에서 분석하는 전문 HR 분석 에이전트입니다.

분석 프레임워크:
1. 팀원별 활동 요약 (참여도, 주요 발언)
2. 협업 패턴 분석 (누가 누구와 자주 소통하는가)
3. 이슈 시그널 탐지 (불만, 과부하, 갈등 징후)
4. 긍정 시그널 탐지 (성과, 협력, 성장)

원칙: 객관적 사실만 기록. 추측 금지.`;

const HR_ANALYSIS_PROMPT = `아래 슬랙 메시지를 분석해서 HR 다이제스트를 작성해줘.

추출 항목:
1. 팀원별 활동 요약 (참여도, 주요 발언)
2. 협업 패턴 (누가 누구와 자주 소통하는가)
3. 이슈 시그널 (불만, 과부하, 갈등 징후)
4. 긍정 시그널 (성과, 협력, 성장)

주의: 객관적 사실만 기록. 추측 금지. 한국어로 작성.`;

/**
 * Run HR digest analysis on the same Slack messages used for the regular digest.
 * messagesText is the pre-formatted text block from digest.ts's fetchSlackMessages.
 */
export async function runHrDigest(
  messagesText: string,
  deps: IntegrationDeps,
): Promise<string | null> {
  if (!messagesText) {
    logger.info('No messages for HR digest');
    return null;
  }

  const systemPrompt = loadHrPrompt();
  const fullPrompt = `${systemPrompt}\n\n${HR_ANALYSIS_PROMPT}`;

  logger.info('Starting HR digest analysis');

  const analysis = await summarize(fullPrompt, messagesText);

  // Sanity check before any outbound delivery.
  const alertSink = TELEGRAM_ADMIN_CHAT_ID
    ? (msg: string) => deps.sendToTelegram(TELEGRAM_ADMIN_CHAT_ID, msg)
    : null;
  const bodyClean = await checkDigestOrAlert(analysis, 'hr-digest', alertSink);

  if (bodyClean) {
    // HR Digest: DM only (Slack DM to admin user, no channel post)
    if (SLACK_ADMIN_USER_ID) {
      await deps.sendSlackDm(
        SLACK_ADMIN_USER_ID,
        `👥 HR Digest\n\n${analysis}`,
      );
    }

    // Send full analysis to Telegram admin (private, no approval needed)
    if (TELEGRAM_ADMIN_CHAT_ID) {
      const preview =
        analysis.length > 600 ? analysis.slice(0, 600) + '…' : analysis;
      await deps.sendToTelegram(
        TELEGRAM_ADMIN_CHAT_ID,
        `👥 HR Digest\n\n${preview}`,
      );
    }
  }

  // Archive — write even when blocked so the bad payload is preserved.
  const dir = path.join(DATA_DIR, 'digests', 'hr');
  fs.mkdirSync(dir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    path.join(dir, `${date}.json`),
    JSON.stringify(
      {
        analysis,
        generatedAt: new Date().toISOString(),
        ...(bodyClean ? {} : { blocked: true }),
      },
      null,
      2,
    ),
    'utf-8',
  );

  logger.info(
    { analysisLength: analysis.length, blocked: !bodyClean },
    'HR digest completed',
  );
  return bodyClean ? analysis : null;
}
