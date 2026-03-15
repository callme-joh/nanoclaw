import https from 'https';
import { Api, Bot } from 'grammy';

import {
  ASSISTANT_NAME,
  TELEGRAM_ADMIN_CHAT_ID,
  TRIGGER_PATTERN,
} from '../config.js';
import { readEnvFile } from '../env.js';
import {
  approvePendingDigest,
  getIntegrationDeps,
  getSchedulerStatus,
  runBriefing,
  triggerManualDigest,
} from '../integrations/index.js';
import type { DigestType } from '../integrations/types.js';
import { logger } from '../logger.js';
import { notifyNewMessage } from '../message-notifier.js';
import { registerChannel, ChannelOpts } from './registry.js';
import {
  Channel,
  OnChatMetadata,
  OnInboundMessage,
  RegisteredGroup,
} from '../types.js';

export interface TelegramChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  registeredGroups: () => Record<string, RegisteredGroup>;
}

/**
 * Send a message with Telegram Markdown parse mode, falling back to plain text.
 * Claude's output naturally matches Telegram's Markdown v1 format:
 *   *bold*, _italic_, `code`, ```code blocks```, [links](url)
 */
async function sendTelegramMessage(
  api: { sendMessage: Api['sendMessage'] },
  chatId: string | number,
  text: string,
  options: { message_thread_id?: number } = {},
): Promise<void> {
  try {
    await api.sendMessage(chatId, text, {
      ...options,
      parse_mode: 'Markdown',
    });
  } catch (err) {
    // Fallback: send as plain text if Markdown parsing fails
    logger.debug({ err }, 'Markdown send failed, falling back to plain text');
    await api.sendMessage(chatId, text, options);
  }
}

export class TelegramChannel implements Channel {
  name = 'telegram';

  private bot: Bot | null = null;
  private opts: TelegramChannelOpts;
  private botToken: string;

  constructor(botToken: string, opts: TelegramChannelOpts) {
    this.botToken = botToken;
    this.opts = opts;
  }

  async connect(): Promise<void> {
    this.bot = new Bot(this.botToken, {
      client: {
        baseFetchConfig: { agent: https.globalAgent, compress: true },
      },
    });

    // Command to get chat ID (useful for registration)
    this.bot.command('chatid', (ctx) => {
      const chatId = ctx.chat.id;
      const chatType = ctx.chat.type;
      const chatName =
        chatType === 'private'
          ? ctx.from?.first_name || 'Private'
          : (ctx.chat as any).title || 'Unknown';

      ctx.reply(
        `Chat ID: \`tg:${chatId}\`\nName: ${chatName}\nType: ${chatType}`,
        { parse_mode: 'Markdown' },
      );
    });

    // Command to check bot status
    this.bot.command('ping', (ctx) => {
      ctx.reply(`${ASSISTANT_NAME} is online.`);
    });

    // /status — system status (deterministic, no LLM)
    this.bot.command('status', async (ctx) => {
      const schedulerStatus = getSchedulerStatus();
      const jobLines = schedulerStatus.jobs.map(
        (j) =>
          `  ${j.name}: next ${new Date(j.nextRun).toLocaleString('ko-KR')}${j.lastRun ? `, last ${new Date(j.lastRun).toLocaleString('ko-KR')}` : ''}`,
      );

      let openclawStatus = '❌ Not configured';
      try {
        const { isOpenClawConfigured, healthCheck } = await import(
          '../integrations/openclaw.js'
        );
        if (isOpenClawConfigured()) {
          const health = await healthCheck();
          openclawStatus = `✅ ${health.status}`;
        }
      } catch {
        openclawStatus = '⚠️ Configured but unreachable';
      }

      const text = [
        `🤖 ${ASSISTANT_NAME} Status`,
        `Channels: Slack ✅, Telegram ✅`,
        `OpenClaw: ${openclawStatus}`,
        `Scheduler jobs:`,
        ...jobLines,
      ].join('\n');
      await ctx.reply(text);
    });

    // /digest [daily|weekly|monthly] — manual digest trigger
    this.bot.command('digest', async (ctx) => {
      const deps = getIntegrationDeps();
      if (!deps) {
        await ctx.reply('Integration module not initialized.');
        return;
      }

      const arg = ctx.match?.trim() || 'daily';
      const validTypes = ['daily', 'weekly', 'monthly'];
      if (!validTypes.includes(arg)) {
        await ctx.reply(`Usage: /digest [daily|weekly|monthly]\nGot: ${arg}`);
        return;
      }

      await ctx.reply(`⏳ ${arg} digest 생성 중...`);
      try {
        const result = await triggerManualDigest(arg as DigestType, deps);
        if (!result) {
          await ctx.reply('메시지가 없거나 Slack 연결이 필요합니다.');
        }
        // Result already sent to Slack + TG admin by the digest module
      } catch (err) {
        logger.error({ err }, 'Manual digest failed');
        await ctx.reply(`Digest 생성 실패: ${err}`);
      }
    });

    // /brief [channel] [period] — ad-hoc channel briefing
    this.bot.command('brief', async (ctx) => {
      const deps = getIntegrationDeps();
      if (!deps) {
        await ctx.reply('Integration module not initialized.');
        return;
      }

      const args = (ctx.match || '').trim().split(/\s+/);
      if (args.length === 0 || !args[0]) {
        await ctx.reply(
          'Usage: /brief <channel-id> [period]\n' +
            'Examples:\n  /brief C01XXXXX\n  /brief C01XXXXX 3d\n  /brief C01XXXXX 12h',
        );
        return;
      }

      const channelId = args[0].replace(/^#/, '');
      let periodHours = 24; // default: 24 hours
      if (args[1]) {
        const match = args[1].match(/^(\d+)(h|d)$/);
        if (match) {
          periodHours =
            match[2] === 'd' ? parseInt(match[1]) * 24 : parseInt(match[1]);
        }
      }

      await ctx.reply(`⏳ 브리핑 생성 중 (${channelId}, ${periodHours}h)...`);
      try {
        const result = await runBriefing(channelId, periodHours, deps);
        if (result) {
          await ctx.reply(`📋 브리핑\n\n${result}`);
        } else {
          await ctx.reply('메시지가 없거나 Slack 연결이 필요합니다.');
        }
      } catch (err) {
        logger.error({ err }, 'Briefing failed');
        await ctx.reply(`브리핑 생성 실패: ${err}`);
      }
    });

    // /ask — delegate task to OpenClaw pipeline
    this.bot.command('ask', async (ctx) => {
      const { isOpenClawConfigured, submitTask } = await import(
        '../integrations/openclaw.js'
      );

      if (!isOpenClawConfigured()) {
        await ctx.reply(
          'OpenClaw 연동이 설정되지 않았습니다. .env에 OPENCLAW_API_URL과 OPENCLAW_API_KEY를 설정해주세요.',
        );
        return;
      }

      const prompt = (ctx.match || '').trim();
      if (!prompt) {
        await ctx.reply(
          'Usage: /ask <질문 또는 작업>\nExample: /ask 최근 AI 업계 동향 정리해줘',
        );
        return;
      }

      await ctx.reply('⏳ OpenClaw에 작업을 전송 중...');

      try {
        const result = await submitTask(prompt);
        await ctx.reply(
          `✅ 작업이 등록되었습니다.\n` +
            `Task ID: \`${result.task_id}\`\n` +
            `Status: ${result.status}\n\n` +
            `결과는 완료 시 자동으로 전달됩니다.`,
          { parse_mode: 'Markdown' },
        );
      } catch (err) {
        logger.error({ err }, '/ask command failed');
        await ctx.reply(
          `❌ OpenClaw 작업 전송 실패: ${err instanceof Error ? err.message : err}`,
        );
      }
    });

    // /run [subcommand] — admin operations + OpenClaw queries
    this.bot.command('run', async (ctx) => {
      const args = (ctx.match || '').trim();
      const parts = args.split(/\s+/);
      const sub = (parts[0] || '').toLowerCase();

      if (sub === 'approve') {
        try {
          const msg = await approvePendingDigest();
          await ctx.reply(msg);
        } catch (err) {
          logger.error({ err }, '/run approve failed');
          await ctx.reply(`게시 실패: ${err}`);
        }
        return;
      }

      if (sub === 'status') {
        const { isOpenClawConfigured, getTaskStatus, listTasks } = await import(
          '../integrations/openclaw.js'
        );
        if (!isOpenClawConfigured()) {
          await ctx.reply('OpenClaw 연동이 설정되지 않았습니다.');
          return;
        }

        const taskId = parts[1];
        try {
          if (taskId) {
            const status = await getTaskStatus(taskId);
            await ctx.reply(
              `📋 Task ${status.task_id}\n` +
                `Status: ${status.status}\n` +
                (status.result
                  ? `Result: ${status.result.slice(0, 500)}`
                  : '') +
                (status.error ? `Error: ${status.error}` : ''),
            );
          } else {
            const tasks = await listTasks();
            if (tasks.length === 0) {
              await ctx.reply('등록된 OpenClaw 작업이 없습니다.');
            } else {
              const lines = tasks
                .slice(0, 10)
                .map((t) => `  ${t.task_id}: ${t.status}`);
              await ctx.reply(`📋 최근 OpenClaw 작업:\n${lines.join('\n')}`);
            }
          }
        } catch (err) {
          logger.error({ err }, '/run status failed');
          await ctx.reply(
            `상태 조회 실패: ${err instanceof Error ? err.message : err}`,
          );
        }
        return;
      }

      if (sub === 'health') {
        const { isOpenClawConfigured, healthCheck } = await import(
          '../integrations/openclaw.js'
        );
        if (!isOpenClawConfigured()) {
          await ctx.reply('OpenClaw 연동이 설정되지 않았습니다.');
          return;
        }
        try {
          const health = await healthCheck();
          await ctx.reply(
            `✅ OpenClaw API: ${health.status}${health.version ? ` (v${health.version})` : ''}`,
          );
        } catch (err) {
          await ctx.reply(
            `❌ OpenClaw API 연결 실패: ${err instanceof Error ? err.message : err}`,
          );
        }
        return;
      }

      await ctx.reply(
        '사용 가능한 /run 명령:\n' +
          '  /run approve — 대기 중인 Digest를 채널에 게시\n' +
          '  /run status [task-id] — OpenClaw 작업 상태 조회\n' +
          '  /run health — OpenClaw API 연결 확인',
      );
    });

    this.bot.on('message:text', async (ctx) => {
      // Skip commands
      if (ctx.message.text.startsWith('/')) return;

      const chatJid = `tg:${ctx.chat.id}`;
      let content = ctx.message.text;
      const timestamp = new Date(ctx.message.date * 1000).toISOString();
      const senderName =
        ctx.from?.first_name ||
        ctx.from?.username ||
        ctx.from?.id.toString() ||
        'Unknown';
      const sender = ctx.from?.id.toString() || '';
      const msgId = ctx.message.message_id.toString();

      // Determine chat name
      const chatName =
        ctx.chat.type === 'private'
          ? senderName
          : (ctx.chat as any).title || chatJid;

      // Translate Telegram @bot_username mentions into TRIGGER_PATTERN format.
      // Telegram @mentions (e.g., @andy_ai_bot) won't match TRIGGER_PATTERN
      // (e.g., ^@Andy\b), so we prepend the trigger when the bot is @mentioned.
      const botUsername = ctx.me?.username?.toLowerCase();
      if (botUsername) {
        const entities = ctx.message.entities || [];
        const isBotMentioned = entities.some((entity) => {
          if (entity.type === 'mention') {
            const mentionText = content
              .substring(entity.offset, entity.offset + entity.length)
              .toLowerCase();
            return mentionText === `@${botUsername}`;
          }
          return false;
        });
        if (isBotMentioned && !TRIGGER_PATTERN.test(content)) {
          content = `@${ASSISTANT_NAME} ${content}`;
        }
      }

      // Store chat metadata for discovery
      const isGroup =
        ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
      this.opts.onChatMetadata(
        chatJid,
        timestamp,
        chatName,
        'telegram',
        isGroup,
      );

      // Only deliver full message for registered groups
      const group = this.opts.registeredGroups()[chatJid];
      if (!group) {
        logger.debug(
          { chatJid, chatName },
          'Message from unregistered Telegram chat',
        );
        return;
      }

      // Deliver message — startMessageLoop() will pick it up
      this.opts.onMessage(chatJid, {
        id: msgId,
        chat_jid: chatJid,
        sender,
        sender_name: senderName,
        content,
        timestamp,
        is_from_me: false,
      });

      notifyNewMessage();
      logger.info(
        { chatJid, chatName, sender: senderName },
        'Telegram message stored',
      );
    });

    // Handle non-text messages with placeholders so the agent knows something was sent
    const storeNonText = (ctx: any, placeholder: string) => {
      const chatJid = `tg:${ctx.chat.id}`;
      const group = this.opts.registeredGroups()[chatJid];
      if (!group) return;

      const timestamp = new Date(ctx.message.date * 1000).toISOString();
      const senderName =
        ctx.from?.first_name ||
        ctx.from?.username ||
        ctx.from?.id?.toString() ||
        'Unknown';
      const caption = ctx.message.caption ? ` ${ctx.message.caption}` : '';

      const isGroup =
        ctx.chat.type === 'group' || ctx.chat.type === 'supergroup';
      this.opts.onChatMetadata(
        chatJid,
        timestamp,
        undefined,
        'telegram',
        isGroup,
      );
      this.opts.onMessage(chatJid, {
        id: ctx.message.message_id.toString(),
        chat_jid: chatJid,
        sender: ctx.from?.id?.toString() || '',
        sender_name: senderName,
        content: `${placeholder}${caption}`,
        timestamp,
        is_from_me: false,
      });
      notifyNewMessage();
    };

    this.bot.on('message:photo', (ctx) => storeNonText(ctx, '[Photo]'));
    this.bot.on('message:video', (ctx) => storeNonText(ctx, '[Video]'));
    this.bot.on('message:voice', (ctx) => storeNonText(ctx, '[Voice message]'));
    this.bot.on('message:audio', (ctx) => storeNonText(ctx, '[Audio]'));
    this.bot.on('message:document', (ctx) => {
      const name = ctx.message.document?.file_name || 'file';
      storeNonText(ctx, `[Document: ${name}]`);
    });
    this.bot.on('message:sticker', (ctx) => {
      const emoji = ctx.message.sticker?.emoji || '';
      storeNonText(ctx, `[Sticker ${emoji}]`);
    });
    this.bot.on('message:location', (ctx) => storeNonText(ctx, '[Location]'));
    this.bot.on('message:contact', (ctx) => storeNonText(ctx, '[Contact]'));

    // Handle errors gracefully
    this.bot.catch((err) => {
      logger.error({ err: err.message }, 'Telegram bot error');
    });

    // Start polling — returns a Promise that resolves when started
    return new Promise<void>((resolve) => {
      this.bot!.start({
        onStart: (botInfo) => {
          logger.info(
            { username: botInfo.username, id: botInfo.id },
            'Telegram bot connected',
          );
          console.log(`\n  Telegram bot: @${botInfo.username}`);
          console.log(
            `  Send /chatid to the bot to get a chat's registration ID\n`,
          );
          resolve();
        },
      });
    });
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    if (!this.bot) {
      logger.warn('Telegram bot not initialized');
      return;
    }

    try {
      const numericId = jid.replace(/^tg:/, '');

      // Telegram has a 4096 character limit per message — split if needed
      const MAX_LENGTH = 4096;
      if (text.length <= MAX_LENGTH) {
        await sendTelegramMessage(this.bot.api, numericId, text);
      } else {
        for (let i = 0; i < text.length; i += MAX_LENGTH) {
          await sendTelegramMessage(
            this.bot.api,
            numericId,
            text.slice(i, i + MAX_LENGTH),
          );
        }
      }
      logger.info({ jid, length: text.length }, 'Telegram message sent');
    } catch (err) {
      logger.error({ jid, err }, 'Failed to send Telegram message');
    }
  }

  isConnected(): boolean {
    return this.bot !== null;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('tg:');
  }

  async disconnect(): Promise<void> {
    if (this.bot) {
      this.bot.stop();
      this.bot = null;
      logger.info('Telegram bot stopped');
    }
  }

  async setTyping(jid: string, isTyping: boolean): Promise<void> {
    if (!this.bot || !isTyping) return;
    try {
      const numericId = jid.replace(/^tg:/, '');
      await this.bot.api.sendChatAction(numericId, 'typing');
    } catch (err) {
      logger.debug({ jid, err }, 'Failed to send Telegram typing indicator');
    }
  }
}

registerChannel('telegram', (opts: ChannelOpts) => {
  const envVars = readEnvFile(['TELEGRAM_BOT_TOKEN']);
  const token =
    process.env.TELEGRAM_BOT_TOKEN || envVars.TELEGRAM_BOT_TOKEN || '';
  if (!token) {
    logger.warn('Telegram: TELEGRAM_BOT_TOKEN not set');
    return null;
  }
  return new TelegramChannel(token, opts);
});
