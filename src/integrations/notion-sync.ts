/**
 * Notion sync — saves Slack messages to a Notion database
 * when a configured emoji reaction is added.
 *
 * Triggered by the Slack `reaction_added` event handler in slack.ts.
 */
import { Client as NotionClient } from '@notionhq/client';
import { WebClient } from '@slack/web-api';

import { NOTION_DB_ID } from '../config.js';
import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';

let notionClient: NotionClient | null = null;

function getNotionClient(): NotionClient | null {
  if (notionClient) return notionClient;

  const secrets = readEnvFile(['NOTION_TOKEN']);
  if (!secrets.NOTION_TOKEN) {
    logger.warn('NOTION_TOKEN not set, Notion sync disabled');
    return null;
  }

  notionClient = new NotionClient({ auth: secrets.NOTION_TOKEN });
  return notionClient;
}

export interface ReactionEvent {
  reaction: string;
  channelId: string;
  messageTs: string;
  userId: string;
}

/**
 * Handle a Slack reaction_added event.
 * Creates a Notion page from the reacted message.
 */
export async function handleReaction(
  event: ReactionEvent,
  slackClient: WebClient,
): Promise<boolean> {
  const notion = getNotionClient();
  if (!notion || !NOTION_DB_ID) {
    logger.debug('Notion sync not configured, skipping reaction');
    return false;
  }

  try {
    // 1. Fetch the original message
    const history = await slackClient.conversations.history({
      channel: event.channelId,
      latest: event.messageTs,
      limit: 1,
      inclusive: true,
    });

    const msg = history.messages?.[0];
    if (!msg?.text) {
      logger.warn({ event }, 'Could not fetch reacted message');
      return false;
    }

    // 2. Get channel name
    let channelName = event.channelId;
    try {
      const info = await slackClient.conversations.info({
        channel: event.channelId,
      });
      channelName = info.channel?.name || event.channelId;
    } catch {
      /* fallback to ID */
    }

    // 3. Get user name
    let authorName = msg.user || 'unknown';
    try {
      if (msg.user) {
        const userInfo = await slackClient.users.info({ user: msg.user });
        authorName =
          userInfo.user?.real_name || userInfo.user?.name || msg.user;
      }
    } catch {
      /* fallback to user ID */
    }

    // 4. Build permalink
    let permalink = '';
    try {
      const linkResp = await slackClient.chat.getPermalink({
        channel: event.channelId,
        message_ts: event.messageTs,
      });
      permalink = linkResp.permalink || '';
    } catch {
      /* no permalink */
    }

    // 5. Create Notion page
    // DB properties (인박스): 메모 내용(title), 출처(select), 날짜(date)
    // Author and channel info are added as page body content.
    const msgDate = msg.ts
      ? new Date(parseFloat(msg.ts) * 1000).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    const bodyLines = [
      `채널: #${channelName}`,
      `작성자: ${authorName}`,
      ...(permalink ? [`원문: ${permalink}`] : []),
    ];

    await notion.pages.create({
      parent: { database_id: NOTION_DB_ID },
      properties: {
        '메모 내용': {
          title: [
            {
              text: { content: msg.text.slice(0, 100) },
            },
          ],
        },
        출처: {
          select: { name: '슬랙' },
        },
        날짜: {
          date: { start: msgDate },
        },
      },
      children: [
        {
          object: 'block',
          type: 'paragraph',
          paragraph: {
            rich_text: [
              {
                type: 'text',
                text: { content: bodyLines.join('\n') },
              },
            ],
          },
        },
        {
          object: 'block',
          type: 'quote',
          quote: {
            rich_text: [
              {
                type: 'text',
                text: { content: msg.text },
              },
            ],
          },
        },
      ],
    } as Parameters<typeof notion.pages.create>[0]);

    // 6. Confirm with emoji reaction on the original message
    await slackClient.reactions.add({
      channel: event.channelId,
      timestamp: event.messageTs,
      name: 'pokeball',
    });

    logger.info(
      { channel: channelName, author: authorName },
      'Message saved to Notion',
    );
    return true;
  } catch (err) {
    logger.error({ err, event }, 'Failed to sync reaction to Notion');
    return false;
  }
}
