/** Dependencies injected into integration modules at startup. */
export interface IntegrationDeps {
  /** Send a message to a Slack channel. channelId is raw Slack ID (no prefix). */
  sendToSlack: (channelId: string, text: string) => Promise<void>;
  /** Send a Slack DM to a user by Slack user ID (e.g. U091M9MJN). */
  sendSlackDm: (userId: string, text: string) => Promise<void>;
  /** Send a message to a Telegram chat. chatId is raw numeric string (no prefix). */
  sendToTelegram: (chatId: string, text: string) => Promise<void>;
  /** Get a Slack WebClient for fetching messages. */
  getSlackClient: () => import('@slack/web-api').WebClient | null;
}

export interface DigestResult {
  type: 'daily' | 'weekly' | 'monthly';
  summary: string;
  hrAnalysis?: string;
  messageCount: number;
  channelCount: number;
  generatedAt: string;
  /** Set when the sanity guard blocked outbound delivery of this digest. */
  blocked?: boolean;
}

export type DigestType = 'daily' | 'weekly' | 'monthly';
