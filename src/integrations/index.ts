/**
 * Integration module initialization.
 * Sets up digest scheduling, Notion sync, and cross-channel communication.
 */
import { WebClient } from '@slack/web-api';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { Channel } from '../types.js';
import {
  startIntegrationScheduler,
  getSchedulerStatus,
  triggerManualDigest,
} from './scheduler.js';
import { runBriefing } from './digest.js';
import { getPendingApproval, clearPendingApproval } from './approval-store.js';
import { runMorningBriefing } from './morning-briefing.js';
import {
  getUnreadImportant,
  createDraft,
  sendDraft,
  getPendingDraft,
  clearPendingDraft,
  formatTriageForDisplay,
} from './gmail.js';
import { getTodayEvents, formatCalendarEvents } from './calendar.js';
import type { IntegrationDeps, DigestType } from './types.js';

export type { IntegrationDeps, DigestType } from './types.js';

let deps: IntegrationDeps | null = null;
let slackClientInstance: WebClient | null = null;
let slackSenderClientInstance: WebClient | null = null;

function findChannel(channels: Channel[], prefix: string): Channel | undefined {
  return channels.find((ch) => ch.ownsJid(`${prefix}:test`));
}

function getSlackClient(): WebClient | null {
  if (slackClientInstance) return slackClientInstance;

  // Prefer DIGEST_BOT_TOKEN (dashboard bot already in all channels) over SLACK_BOT_TOKEN.
  // DIGEST_BOT_TOKEN is read-only for conversations.history — no Socket Mode conflict.
  const secrets = readEnvFile(['DIGEST_BOT_TOKEN', 'SLACK_BOT_TOKEN']);
  const token = secrets.DIGEST_BOT_TOKEN || secrets.SLACK_BOT_TOKEN;
  if (!token) {
    logger.warn(
      'No Slack token available for digest (set DIGEST_BOT_TOKEN or SLACK_BOT_TOKEN)',
    );
    return null;
  }

  slackClientInstance = new WebClient(token);
  return slackClientInstance;
}

/**
 * Returns a Slack client with write permissions for sending DMs.
 * Uses SLACK_BOT_TOKEN (yeoungju bot, has im:write) since DIGEST_BOT_TOKEN
 * (captor bot) is read-only and cannot send DMs.
 */
function getSlackSenderClient(): WebClient | null {
  if (slackSenderClientInstance) return slackSenderClientInstance;

  const secrets = readEnvFile(['SLACK_BOT_TOKEN']);
  const token = secrets.SLACK_BOT_TOKEN;
  if (!token) {
    logger.warn('SLACK_BOT_TOKEN not available for sending DMs');
    return null;
  }

  slackSenderClientInstance = new WebClient(token);
  return slackSenderClientInstance;
}

/**
 * Initialize all integration modules.
 * Called from index.ts after channels are connected.
 */
export function startIntegrations(channels: Channel[]): void {
  const slackChannel = findChannel(channels, 'slack');
  const tgChannel = findChannel(channels, 'tg');

  deps = {
    sendToSlack: async (channelId: string, text: string) => {
      if (slackChannel) {
        await slackChannel.sendMessage(`slack:${channelId}`, text);
      } else {
        logger.warn('Slack channel not available for integration message');
      }
    },
    sendSlackDm: async (userId: string, text: string) => {
      // Use sender client (SLACK_BOT_TOKEN with im:write) for DMs,
      // not the read-only DIGEST_BOT_TOKEN.
      const client = getSlackSenderClient() || getSlackClient();
      if (!client) {
        logger.warn({ userId }, 'Slack client not available for DM');
        return;
      }
      try {
        const resp = await client.conversations.open({ users: userId });
        const dmChannelId = resp.channel?.id;
        if (!dmChannelId) {
          logger.warn({ userId }, 'Could not open DM channel');
          return;
        }
        await client.chat.postMessage({ channel: dmChannelId, text });
      } catch (err) {
        logger.error({ userId, err }, 'Failed to send Slack DM');
      }
    },
    sendToTelegram: async (chatId: string, text: string) => {
      if (tgChannel) {
        await tgChannel.sendMessage(`tg:${chatId}`, text);
      } else {
        logger.warn('Telegram channel not available for integration message');
      }
    },
    getSlackClient,
  };

  // Start the integration scheduler (digest cron jobs)
  startIntegrationScheduler(deps);

  logger.info(
    {
      slack: !!slackChannel,
      telegram: !!tgChannel,
      slackApi: !!getSlackClient(),
    },
    'Integrations initialized',
  );
}

/**
 * Get the integration dependencies (for use by command handlers).
 */
export function getIntegrationDeps(): IntegrationDeps | null {
  return deps;
}

/**
 * Approve pending digest: post to Slack digest channel and clear the pending state.
 * Returns a status message.
 */
export async function approvePendingDigest(): Promise<string> {
  if (!deps) return '서비스가 초기화되지 않았습니다.';
  const pending = getPendingApproval();
  if (!pending) return '승인 대기 중인 Digest가 없습니다.';

  await deps.sendToSlack(pending.targetChannelId, pending.fullText);
  clearPendingApproval();

  const typeLabel =
    pending.type === 'daily'
      ? 'Daily'
      : pending.type === 'weekly'
        ? 'Weekly'
        : 'Monthly';
  return `✅ ${typeLabel} Digest를 채널에 게시했습니다.`;
}

/**
 * Exposed to Telegram command handlers.
 */
export {
  triggerManualDigest,
  getSchedulerStatus,
  runBriefing,
  runMorningBriefing,
  getUnreadImportant,
  createDraft,
  sendDraft,
  getPendingDraft,
  clearPendingDraft,
  formatTriageForDisplay,
  getTodayEvents,
  formatCalendarEvents,
};
