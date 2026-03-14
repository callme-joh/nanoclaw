/**
 * Integration module initialization.
 * Sets up digest scheduling, Notion sync, and cross-channel communication.
 */
import { WebClient } from '@slack/web-api';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { Channel } from '../types.js';
import { startIntegrationScheduler, getSchedulerStatus, triggerManualDigest } from './scheduler.js';
import { runBriefing } from './digest.js';
import type { IntegrationDeps, DigestType } from './types.js';

export type { IntegrationDeps, DigestType } from './types.js';

let deps: IntegrationDeps | null = null;
let slackClientInstance: WebClient | null = null;

function findChannel(channels: Channel[], prefix: string): Channel | undefined {
  return channels.find((ch) => ch.ownsJid(`${prefix}:test`));
}

function getSlackClient(): WebClient | null {
  if (slackClientInstance) return slackClientInstance;

  const secrets = readEnvFile(['SLACK_BOT_TOKEN']);
  if (!secrets.SLACK_BOT_TOKEN) {
    logger.warn('SLACK_BOT_TOKEN not available for integration Slack client');
    return null;
  }

  slackClientInstance = new WebClient(secrets.SLACK_BOT_TOKEN);
  return slackClientInstance;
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
 * Exposed to Telegram command handlers.
 */
export { triggerManualDigest, getSchedulerStatus, runBriefing };
