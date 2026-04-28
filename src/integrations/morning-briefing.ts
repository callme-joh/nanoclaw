/**
 * Morning briefing orchestrator.
 * Aggregates Calendar + Gmail + Slack digest into a single Telegram message.
 */
import {
  GWS_CALENDAR_ID,
  GWS_CALENDAR_FILTER_KEYWORDS,
  TELEGRAM_ADMIN_CHAT_ID,
  DIGEST_POST_CHANNEL,
} from '../config.js';
import { logger } from '../logger.js';
import { getTodayEvents, formatCalendarEvents } from './calendar.js';
import { runDigest } from './digest.js';
import { checkDigestOrAlert } from './digest-sanity.js';
import { getUnreadImportant, formatTriageForDisplay } from './gmail.js';
import type { IntegrationDeps } from './types.js';

/**
 * Run the morning briefing: Calendar + Gmail + Slack digest in one unified message.
 * runDigest handles its own Slack DM + approval hold, but TG sending is suppressed
 * so this function can include the digest in the combined briefing.
 */
export async function runMorningBriefing(
  deps: IntegrationDeps,
): Promise<string | null> {
  logger.info('Starting morning briefing');

  // Fetch all three sources in parallel
  const [calendarEvents, gmailEntries, digestSummary] = await Promise.all([
    getTodayEvents(GWS_CALENDAR_ID, GWS_CALENDAR_FILTER_KEYWORDS),
    getUnreadImportant(10),
    runDigest('daily', deps, undefined, undefined, { skipTelegram: true }),
  ]);

  // Build unified briefing message
  const now = new Date().toLocaleDateString('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });

  const sections: string[] = [];
  sections.push(`Good morning, 죠 — ${now}`);
  sections.push('');

  // Calendar
  sections.push('📅 오늘 일정');
  sections.push(formatCalendarEvents(calendarEvents));
  sections.push('');

  // Gmail
  sections.push('📧 미확인 중요 메일');
  sections.push(formatTriageForDisplay(gmailEntries));
  sections.push('');

  // Slack digest
  sections.push('💬 슬랙 다이제스트');
  if (digestSummary) {
    // Truncate to keep total within Telegram's 4096 char limit
    const maxLen = 2000;
    sections.push(
      digestSummary.length > maxLen
        ? digestSummary.slice(0, maxLen) + '…'
        : digestSummary,
    );
  } else {
    sections.push('  메시지 없음');
  }

  // Approval hint
  if (DIGEST_POST_CHANNEL) {
    sections.push('');
    sections.push('✅ 슬랙 채널 게시: /run approve');
  }

  const briefingText = sections.join('\n');

  // Defense-in-depth: even though runDigest returns null when its body is
  // blocked, re-check the combined briefing in case any other section
  // (calendar/gmail) ever surfaces raw payload text.
  const alertSink = TELEGRAM_ADMIN_CHAT_ID
    ? (msg: string) => deps.sendToTelegram(TELEGRAM_ADMIN_CHAT_ID, msg)
    : null;
  const bodyClean = await checkDigestOrAlert(
    briefingText,
    'morning-briefing',
    alertSink,
  );

  // Send unified message to Telegram admin
  if (bodyClean && TELEGRAM_ADMIN_CHAT_ID) {
    await deps.sendToTelegram(TELEGRAM_ADMIN_CHAT_ID, briefingText);
  }

  logger.info(
    {
      calendarCount: calendarEvents.length,
      emailCount: gmailEntries.length,
      hasDigest: !!digestSummary,
      briefingLength: briefingText.length,
    },
    'Morning briefing completed',
  );

  return briefingText;
}
