import { App, LogLevel } from '@slack/bolt';
import type { GenericMessageEvent, BotMessageEvent } from '@slack/types';

import {
  ASSISTANT_NAME,
  NOTION_TRIGGER_EMOJI,
  TRIGGER_PATTERN,
} from '../config.js';
import { updateChatName } from '../db.js';
import { readEnvFile } from '../env.js';
import { handleReaction } from '../integrations/notion-sync.js';
import { logger } from '../logger.js';
import { notifyNewMessage } from '../message-notifier.js';
import { registerChannel, ChannelOpts } from './registry.js';
import {
  Channel,
  OnInboundMessage,
  OnChatMetadata,
  RegisteredGroup,
} from '../types.js';

// Slack's chat.postMessage API limits text to ~4000 characters per call.
// Messages exceeding this are split into sequential chunks.
const MAX_MESSAGE_LENGTH = 4000;

/**
 * Split text into chunks ≤ maxLength characters, preferring natural
 * boundaries in priority order: paragraph → newline → sentence → word → hard cut.
 *
 * A minimum-progress guard (25% of maxLength) prevents degenerate splits
 * when the nearest boundary is near the very start of the slice.
 */
export function splitMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];

  const chunks: string[] = [];
  let remaining = text;
  const minProgress = Math.floor(maxLength * 0.25);

  while (remaining.length > maxLength) {
    const slice = remaining.slice(0, maxLength);

    // 1. Paragraph break (\n\n)
    const paraBreak = slice.lastIndexOf('\n\n');
    if (paraBreak >= minProgress) {
      chunks.push(remaining.slice(0, paraBreak).trimEnd());
      remaining = remaining.slice(paraBreak + 2).trimStart();
      if (remaining.length === 0) break;
      continue;
    }

    // 2. Line break (\n)
    const lineBreak = slice.lastIndexOf('\n');
    if (lineBreak >= minProgress) {
      chunks.push(remaining.slice(0, lineBreak).trimEnd());
      remaining = remaining.slice(lineBreak + 1).trimStart();
      if (remaining.length === 0) break;
      continue;
    }

    // 3. Sentence end (. ! ?) followed by whitespace or end of slice
    let sentenceBreak = -1;
    for (let i = slice.length - 1; i >= minProgress; i--) {
      if (
        /[.!?]/.test(slice[i]) &&
        (i + 1 >= slice.length || /\s/.test(slice[i + 1]))
      ) {
        sentenceBreak = i + 1;
        break;
      }
    }
    if (sentenceBreak >= minProgress) {
      chunks.push(remaining.slice(0, sentenceBreak).trimEnd());
      remaining = remaining.slice(sentenceBreak).trimStart();
      if (remaining.length === 0) break;
      continue;
    }

    // 4. Word boundary (last space)
    const wordBreak = slice.lastIndexOf(' ');
    if (wordBreak >= minProgress) {
      chunks.push(remaining.slice(0, wordBreak));
      remaining = remaining.slice(wordBreak + 1);
      if (remaining.length === 0) break;
      continue;
    }

    // 5. Hard cut — single token/code block exceeds limit
    chunks.push(remaining.slice(0, maxLength));
    remaining = remaining.slice(maxLength);
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

// The message subtypes we process. Bolt delivers all subtypes via app.event('message');
// we filter to regular messages (GenericMessageEvent, subtype undefined) and bot messages
// (BotMessageEvent, subtype 'bot_message') so we can track our own output.
type HandledMessageEvent = GenericMessageEvent | BotMessageEvent;

export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  registeredGroups: () => Record<string, RegisteredGroup>;
  /**
   * Returns the last processed message timestamp for a JID.
   * Used on startup to catch up on messages missed during downtime.
   * Slack Socket Mode is event-driven and does NOT re-deliver missed events,
   * so we must poll history on reconnect to avoid message loss.
   */
  getLastTimestamp?: (jid: string) => string | undefined;
}

export class SlackChannel implements Channel {
  name = 'slack';

  private app: App;
  /** Captor bot app — used for reaction_added events (already in all channels). */
  private reactionApp: App | undefined;
  private botUserId: string | undefined;
  private connected = false;
  private outgoingQueue: Array<{ jid: string; text: string }> = [];
  private flushing = false;
  private userNameCache = new Map<string, string>();

  private opts: SlackChannelOpts;

  constructor(opts: SlackChannelOpts) {
    this.opts = opts;

    // Read tokens from .env (not process.env — keeps secrets off the environment
    // so they don't leak to child processes, matching NanoClaw's security pattern)
    const env = readEnvFile([
      'SLACK_BOT_TOKEN',
      'SLACK_APP_TOKEN',
      'DIGEST_BOT_TOKEN',
      'DIGEST_APP_TOKEN',
    ]);
    const botToken = env.SLACK_BOT_TOKEN;
    const appToken = env.SLACK_APP_TOKEN;

    if (!botToken || !appToken) {
      throw new Error(
        'SLACK_BOT_TOKEN and SLACK_APP_TOKEN must be set in .env',
      );
    }

    this.app = new App({
      token: botToken,
      appToken,
      socketMode: true,
      logLevel: LogLevel.ERROR,
    });

    // Use captor bot (DIGEST_BOT_TOKEN) for reaction_added events if configured.
    // The captor bot is already a member of all channels, so its Socket Mode
    // connection receives reaction events workspace-wide — unlike the main bot
    // which only gets events for channels it's joined.
    // Requires: DIGEST_BOT_TOKEN + DIGEST_APP_TOKEN in .env, plus reactions:read
    // and reactions:write scopes on the captor bot's Slack app.
    const digestBotToken = env.DIGEST_BOT_TOKEN;
    const digestAppToken = env.DIGEST_APP_TOKEN;
    if (digestBotToken && digestAppToken) {
      this.reactionApp = new App({
        token: digestBotToken,
        appToken: digestAppToken,
        socketMode: true,
        logLevel: LogLevel.ERROR,
      });
      this.setupReactionHandlers(this.reactionApp);
      logger.info(
        'Captor bot reaction app configured (DIGEST_BOT_TOKEN + DIGEST_APP_TOKEN)',
      );
    } else {
      // Fall back to main bot — only works for channels it's a member of
      this.setupReactionHandlers(this.app);
      logger.warn(
        'DIGEST_APP_TOKEN not set — reaction_added events limited to channels main bot has joined',
      );
    }

    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    // Use app.event('message') instead of app.message() to capture all
    // message subtypes including bot_message (needed to track our own output)
    this.app.event('message', async ({ event }) => {
      // Bolt's event type is the full MessageEvent union (17+ subtypes).
      // We filter on subtype first, then narrow to the two types we handle.
      const subtype = (event as { subtype?: string }).subtype;
      if (subtype && subtype !== 'bot_message') return;

      // After filtering, event is either GenericMessageEvent or BotMessageEvent
      const msg = event as HandledMessageEvent;

      if (!msg.text) return;

      // Threaded replies are flattened into the channel conversation.
      // The agent sees them alongside channel-level messages; responses
      // always go to the channel, not back into the thread.

      const jid = `slack:${msg.channel}`;
      const timestamp = new Date(parseFloat(msg.ts) * 1000).toISOString();
      const isGroup = msg.channel_type !== 'im';

      // Always report metadata for group discovery
      this.opts.onChatMetadata(jid, timestamp, undefined, 'slack', isGroup);

      // Only deliver full messages for registered groups
      const groups = this.opts.registeredGroups();
      if (!groups[jid]) return;

      const isBotMessage = !!msg.bot_id || msg.user === this.botUserId;

      let senderName: string;
      if (isBotMessage) {
        senderName = ASSISTANT_NAME;
      } else {
        senderName =
          (msg.user ? await this.resolveUserName(msg.user) : undefined) ||
          msg.user ||
          'unknown';
      }

      // Translate Slack <@UBOTID> mentions into TRIGGER_PATTERN format.
      // Slack encodes @mentions as <@U12345>, which won't match TRIGGER_PATTERN
      // (e.g., ^@<ASSISTANT_NAME>\b), so we prepend the trigger when the bot is @mentioned.
      let content = msg.text;
      if (this.botUserId && !isBotMessage) {
        const mentionPattern = `<@${this.botUserId}>`;
        if (
          content.includes(mentionPattern) &&
          !TRIGGER_PATTERN.test(content)
        ) {
          content = `@${ASSISTANT_NAME} ${content}`;
        }
      }

      this.opts.onMessage(jid, {
        id: msg.ts,
        chat_jid: jid,
        sender: msg.user || msg.bot_id || '',
        sender_name: senderName,
        content,
        timestamp,
        is_from_me: isBotMessage,
        is_bot_message: isBotMessage,
      });
      notifyNewMessage();
    });
  }

  /**
   * Register the reaction_added handler on the given Slack App instance.
   * Called with the captor bot App (preferred — already in all channels) or
   * the main bot App as a fallback.
   */
  private setupReactionHandlers(app: App): void {
    // Notion sync: reaction_added → save bookmarked messages to Notion
    app.event('reaction_added', async ({ event }) => {
      if (event.reaction !== NOTION_TRIGGER_EMOJI) return;
      if (!event.item || event.item.type !== 'message') return;

      const item = event.item as { channel: string; ts: string };
      try {
        await handleReaction(
          {
            reaction: event.reaction,
            channelId: item.channel,
            messageTs: item.ts,
            userId: event.user,
          },
          app.client,
        );
      } catch (err) {
        logger.error({ err, event }, 'Failed to handle Slack reaction');
      }
    });
  }

  /** Expose the Slack WebClient for integration modules (e.g. digest). */
  getClient(): import('@slack/web-api').WebClient {
    return this.app.client;
  }

  async connect(): Promise<void> {
    await this.app.start();
    if (this.reactionApp) {
      await this.reactionApp.start();
      // Verify captor bot identity and confirm Socket Mode connection
      try {
        const captorAuth = await this.reactionApp.client.auth.test();
        logger.info(
          {
            captorBotUserId: captorAuth.user_id,
            captorBotName: captorAuth.user,
          },
          'Captor bot reaction app connected',
        );
      } catch (err) {
        logger.error({ err }, 'Captor bot reaction app failed to authenticate');
      }
    }

    // Get bot's own user ID for self-message detection.
    // Resolve this BEFORE setting connected=true so that messages arriving
    // during startup can correctly detect bot-sent messages.
    try {
      const auth = await this.app.client.auth.test();
      this.botUserId = auth.user_id as string;
      logger.info({ botUserId: this.botUserId }, 'Connected to Slack');
    } catch (err) {
      logger.warn({ err }, 'Connected to Slack but failed to get bot user ID');
    }

    this.connected = true;

    // Flush any messages queued before connection
    await this.flushOutgoingQueue();

    // Sync channel names on startup
    await this.syncChannelMetadata();

    // Catch up on messages sent while the bot was offline.
    // Slack Socket Mode is purely event-driven — missed events are gone.
    // This polls recent history to recover them before the main loop starts.
    await this.syncMissedMessages();
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    const channelId = jid.replace(/^slack:/, '');

    if (!this.connected) {
      this.outgoingQueue.push({ jid, text });
      logger.info(
        { jid, queueSize: this.outgoingQueue.length },
        'Slack disconnected, message queued',
      );
      return;
    }

    try {
      // Slack limits messages to ~4000 characters; split at natural boundaries
      const chunks = splitMessage(text, MAX_MESSAGE_LENGTH);
      for (const chunk of chunks) {
        await this.app.client.chat.postMessage({
          channel: channelId,
          text: chunk,
        });
      }
      logger.info({ jid, length: text.length }, 'Slack message sent');
    } catch (err) {
      this.outgoingQueue.push({ jid, text });
      logger.warn(
        { jid, err, queueSize: this.outgoingQueue.length },
        'Failed to send Slack message, queued',
      );
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('slack:');
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.reactionApp) {
      await this.reactionApp.stop();
    }
    await this.app.stop();
  }

  // Slack does not expose a typing indicator API for bots.
  // This no-op satisfies the Channel interface so the orchestrator
  // doesn't need channel-specific branching.
  async setTyping(_jid: string, _isTyping: boolean): Promise<void> {
    // no-op: Slack Bot API has no typing indicator endpoint
  }

  /**
   * Catch up on messages sent while the bot was offline.
   *
   * Slack Socket Mode is purely event-driven: events that arrive when no
   * socket is active are permanently lost. This method polls each registered
   * channel's recent history on startup so the main loop's
   * recoverPendingMessages() can find and process any missed user messages.
   *
   * Uses the per-channel agent cursor (getLastTimestamp) as the oldest bound
   * so we only fetch what hasn't been processed yet, falling back to a 24-hour
   * window when no cursor exists.
   */
  async syncMissedMessages(): Promise<void> {
    const groups = this.opts.registeredGroups();
    const LOOKBACK_SECS = 24 * 3600;
    const defaultOldest = Date.now() / 1000 - LOOKBACK_SECS;

    for (const [jid] of Object.entries(groups)) {
      if (!jid.startsWith('slack:')) continue;
      const channelId = jid.replace(/^slack:/, '');

      // Use the last processed cursor as the oldest bound, or fall back to 24h
      let oldest: number = defaultOldest;
      if (this.opts.getLastTimestamp) {
        const lastTs = this.opts.getLastTimestamp(jid);
        if (lastTs) {
          oldest = new Date(lastTs).getTime() / 1000;
        }
      }

      try {
        const resp = await this.app.client.conversations.history({
          channel: channelId,
          oldest: String(oldest),
          limit: 200,
        });

        const messages = resp.messages || [];
        if (messages.length === 0) continue;

        // History returns newest-first; process in chronological order
        const isDmChannel = channelId.startsWith('D');
        let storedCount = 0;

        for (const msg of [...messages].reverse()) {
          if (!msg.text || !msg.ts) continue;

          const subtype = (msg as { subtype?: string }).subtype;
          if (subtype && subtype !== 'bot_message') continue;

          const timestamp = new Date(parseFloat(msg.ts) * 1000).toISOString();
          const isBotMessage =
            !!(msg as { bot_id?: string }).bot_id ||
            msg.user === this.botUserId;

          let senderName: string;
          if (isBotMessage) {
            senderName = ASSISTANT_NAME;
          } else {
            senderName =
              (msg.user ? await this.resolveUserName(msg.user) : undefined) ||
              msg.user ||
              'unknown';
          }

          let content = msg.text;
          if (this.botUserId && !isBotMessage) {
            const mentionPattern = `<@${this.botUserId}>`;
            if (
              content.includes(mentionPattern) &&
              !TRIGGER_PATTERN.test(content)
            ) {
              content = `@${ASSISTANT_NAME} ${content}`;
            }
          }

          this.opts.onChatMetadata(
            jid,
            timestamp,
            undefined,
            'slack',
            !isDmChannel,
          );
          this.opts.onMessage(jid, {
            id: msg.ts,
            chat_jid: jid,
            sender: msg.user || (msg as { bot_id?: string }).bot_id || '',
            sender_name: senderName,
            content,
            timestamp,
            is_from_me: isBotMessage,
            is_bot_message: isBotMessage,
          });
          storedCount++;
        }

        if (storedCount > 0) {
          logger.info(
            { channelId, storedCount },
            'Synced missed Slack messages on startup',
          );
        }
      } catch (err) {
        logger.warn(
          { channelId, err },
          'Failed to sync missed Slack messages on startup',
        );
      }
    }
  }

  /**
   * Sync channel metadata from Slack.
   * Fetches channels the bot is a member of and stores their names in the DB.
   */
  async syncChannelMetadata(): Promise<void> {
    try {
      logger.info('Syncing channel metadata from Slack...');
      let cursor: string | undefined;
      let count = 0;

      do {
        const result = await this.app.client.conversations.list({
          types: 'public_channel,private_channel',
          exclude_archived: true,
          limit: 200,
          cursor,
        });

        for (const ch of result.channels || []) {
          if (ch.id && ch.name && ch.is_member) {
            updateChatName(`slack:${ch.id}`, ch.name);
            count++;
          }
        }

        cursor = result.response_metadata?.next_cursor || undefined;
      } while (cursor);

      logger.info({ count }, 'Slack channel metadata synced');
    } catch (err) {
      logger.error({ err }, 'Failed to sync Slack channel metadata');
    }
  }

  private async resolveUserName(userId: string): Promise<string | undefined> {
    if (!userId) return undefined;

    const cached = this.userNameCache.get(userId);
    if (cached) return cached;

    try {
      const result = await this.app.client.users.info({ user: userId });
      const name = result.user?.real_name || result.user?.name;
      if (name) this.userNameCache.set(userId, name);
      return name;
    } catch (err) {
      logger.debug({ userId, err }, 'Failed to resolve Slack user name');
      return undefined;
    }
  }

  private async flushOutgoingQueue(): Promise<void> {
    if (this.flushing || this.outgoingQueue.length === 0) return;
    this.flushing = true;
    try {
      logger.info(
        { count: this.outgoingQueue.length },
        'Flushing Slack outgoing queue',
      );
      while (this.outgoingQueue.length > 0) {
        const item = this.outgoingQueue.shift()!;
        const channelId = item.jid.replace(/^slack:/, '');
        for (const chunk of splitMessage(item.text, MAX_MESSAGE_LENGTH)) {
          await this.app.client.chat.postMessage({
            channel: channelId,
            text: chunk,
          });
        }
        logger.info(
          { jid: item.jid, length: item.text.length },
          'Queued Slack message sent',
        );
      }
    } finally {
      this.flushing = false;
    }
  }
}

registerChannel('slack', (opts: ChannelOpts) => {
  const envVars = readEnvFile(['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']);
  if (!envVars.SLACK_BOT_TOKEN || !envVars.SLACK_APP_TOKEN) {
    logger.warn('Slack: SLACK_BOT_TOKEN or SLACK_APP_TOKEN not set');
    return null;
  }
  return new SlackChannel(opts);
});
