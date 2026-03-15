/**
 * Gmail integration for morning briefing and email draft workflow.
 * Uses gws CLI helpers (+triage) and raw API (drafts create/send).
 */
import { logger } from '../logger.js';
import { gwsExec } from './gws-cli.js';

export interface GmailTriageEntry {
  id: string;
  from: string;
  subject: string;
  date: string;
}

export interface GmailDraft {
  draftId: string;
  to: string;
  subject: string;
  body: string;
}

// In-memory pending draft (same pattern as approval-store.ts)
let pendingDraft: GmailDraft | null = null;

export function setPendingDraft(d: GmailDraft): void {
  pendingDraft = d;
}
export function getPendingDraft(): GmailDraft | null {
  return pendingDraft;
}
export function clearPendingDraft(): void {
  pendingDraft = null;
}

interface TriageResponse {
  messages: Array<{
    id?: string;
    from?: string;
    subject?: string;
    date?: string;
  }>;
  query: string;
  resultSizeEstimate: number;
}

/**
 * Get unread important emails using gws gmail +triage.
 * Returns up to `max` entries. Read-only.
 */
export async function getUnreadImportant(
  max = 10,
): Promise<GmailTriageEntry[]> {
  try {
    const data = await gwsExec<TriageResponse>([
      'gmail',
      '+triage',
      '--max',
      String(max),
      '--query',
      'is:unread is:important',
    ]);

    if (!data?.messages || !Array.isArray(data.messages)) {
      logger.warn({ data }, 'Unexpected gmail triage response');
      return [];
    }

    const entries: GmailTriageEntry[] = data.messages.map((m) => ({
      id: m.id || '',
      from: m.from || '(unknown)',
      subject: m.subject || '(제목 없음)',
      date: m.date || '',
    }));

    logger.info({ count: entries.length }, 'Gmail triage fetched');
    return entries;
  } catch (err) {
    logger.error({ err }, 'Failed to fetch Gmail triage');
    return [];
  }
}

/**
 * Create a Gmail draft. Non-destructive operation.
 * Returns the draft ID on success.
 */
export async function createDraft(
  to: string,
  subject: string,
  body: string,
): Promise<string | null> {
  try {
    // Build RFC 2822 message and base64url encode
    const rawMessage = [
      `To: ${to}`,
      `Subject: ${subject}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      body,
    ].join('\r\n');
    const encoded = Buffer.from(rawMessage)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const result = await gwsExec<{ id?: string; message?: { id?: string } }>([
      'gmail',
      'users',
      'drafts',
      'create',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify({ message: { raw: encoded } }),
    ]);

    const draftId = result?.id || '';
    if (draftId) {
      setPendingDraft({ draftId, to, subject, body });
      logger.info({ draftId, to, subject }, 'Gmail draft created');
    }
    return draftId || null;
  } catch (err) {
    logger.error({ err, to, subject }, 'Failed to create Gmail draft');
    return null;
  }
}

/**
 * Send a previously created draft. DESTRUCTIVE — requires explicit approval.
 */
export async function sendDraft(draftId: string): Promise<boolean> {
  try {
    await gwsExec([
      'gmail',
      'users',
      'drafts',
      'send',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify({ id: draftId }),
    ]);

    clearPendingDraft();
    logger.info({ draftId }, 'Gmail draft sent');
    return true;
  } catch (err) {
    logger.error({ err, draftId }, 'Failed to send Gmail draft');
    return false;
  }
}

/** Format triage entries for display in Telegram. */
export function formatTriageForDisplay(entries: GmailTriageEntry[]): string {
  if (entries.length === 0) return '  중요 미읽은 이메일 없음';

  return entries
    .map((e) => {
      // Extract sender name from "Name <email>" format
      const senderName = e.from.includes('<')
        ? e.from.split('<')[0].trim()
        : e.from;
      return `  ${senderName}: ${e.subject}`;
    })
    .join('\n');
}
