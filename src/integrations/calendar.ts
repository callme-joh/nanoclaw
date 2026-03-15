/**
 * Google Calendar integration for morning briefing.
 * Fetches today's events from a specific calendar and filters by keywords.
 */
import { logger } from '../logger.js';
import { gwsExec, isGwsAvailable } from './gws-cli.js';

export interface CalendarEvent {
  summary: string;
  start: string;
  end: string;
  location: string;
  calendar: string;
}

interface AgendaResponse {
  count: number;
  events: Array<{
    summary?: string;
    start?: string;
    end?: string;
    location?: string;
    calendar?: string;
  }>;
}

/**
 * Fetch today's calendar events, filtered by title keywords.
 * Returns empty array if gws is unavailable or on error.
 */
export async function getTodayEvents(
  calendarId: string,
  filterKeywords: string[],
): Promise<CalendarEvent[]> {
  if (!(await isGwsAvailable())) {
    logger.warn('gws CLI not available, skipping calendar');
    return [];
  }

  try {
    const data = await gwsExec<AgendaResponse>([
      'calendar',
      '+agenda',
      '--today',
      '--calendar',
      calendarId,
      '--timezone',
      'Asia/Seoul',
    ]);

    if (!data?.events || !Array.isArray(data.events)) {
      logger.warn({ data }, 'Unexpected calendar response format');
      return [];
    }

    const events: CalendarEvent[] = data.events
      .map((e) => ({
        summary: e.summary || '(제목 없음)',
        start: e.start || '',
        end: e.end || '',
        location: e.location || '',
        calendar: e.calendar || '',
      }))
      .filter((e) => {
        if (filterKeywords.length === 0) return true;
        const title = e.summary;
        return filterKeywords.some((kw) => title.includes(kw));
      });

    logger.info(
      { total: data.events.length, filtered: events.length, calendarId },
      'Calendar events fetched',
    );
    return events;
  } catch (err) {
    logger.error({ err, calendarId }, 'Failed to fetch calendar events');
    return [];
  }
}

/** Format calendar events for display in the morning briefing. */
export function formatCalendarEvents(events: CalendarEvent[]): string {
  if (events.length === 0) return '  관련 일정 없음';

  return events
    .map((e) => {
      const startTime = e.start.includes('T')
        ? new Date(e.start).toLocaleTimeString('ko-KR', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'Asia/Seoul',
          })
        : '종일';
      const endTime =
        e.end.includes('T')
          ? new Date(e.end).toLocaleTimeString('ko-KR', {
              hour: '2-digit',
              minute: '2-digit',
              timeZone: 'Asia/Seoul',
            })
          : '';
      const timeRange = endTime ? `${startTime}-${endTime}` : startTime;
      const location = e.location ? ` @ ${e.location}` : '';
      return `  ${timeRange} ${e.summary}${location}`;
    })
    .join('\n');
}
