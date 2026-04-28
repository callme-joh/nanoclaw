/**
 * Digest sanity check — block raw JSON / work-log artifacts from reaching
 * Slack DMs, Telegram, or the digest channel.
 *
 * Runs immediately before each outbound send. If a known leak signature is
 * detected, the send is blocked and an alert is dispatched to the admin via
 * Telegram (out-of-band). This is the defense-in-depth layer added after the
 * 4/27 regression where Stage-1 JSON / agent work-logs reached the admin DM.
 */
import { logger } from '../logger.js';

export class DigestSanityError extends Error {
  constructor(
    public readonly pattern: string,
    public readonly excerpt: string,
  ) {
    super(`Digest sanity check failed: ${pattern}`);
    this.name = 'DigestSanityError';
  }
}

/**
 * Patterns that indicate raw payload (JSON schema fields or agent work-log
 * banners) leaking into a digest body. Patterns are intentionally narrow —
 * specific schema keys or fixed banners — so that ordinary digest prose
 * containing the words "blocks" or "channel" does not trip the guard.
 */
const RAW_PAYLOAD_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'blocks-array', re: /"blocks"\s*:\s*\[/ },
  { name: 'slack-channel-id-key', re: /"channel_id"\s*:\s*"C[0-9A-Z]{6,}"/ },
  { name: 'raw_excerpt-key', re: /"raw_excerpt"\s*:/ },
  { name: 'markdown_summary-key', re: /"markdown_summary"\s*:/ },
  { name: 'block-id-key', re: /"id"\s*:\s*"blk_/ },
  { name: 'json-code-fence', re: /```json\s*\{/ },
  { name: 'session-start-banner', re: /^세션 시작 보고/m },
  { name: 'block-split-plan', re: /^블록 분할 계획/m },
  { name: 'work-log-git-pull', re: /^[•\-*]\s*~\/nanoclaw\s+git\s+pull/m },
];

/**
 * Throws DigestSanityError if `text` matches any known leak pattern.
 * Pure function — caller decides how to handle the failure.
 */
export function assertCleanDigest(text: string): void {
  for (const { name, re } of RAW_PAYLOAD_PATTERNS) {
    const match = text.match(re);
    if (match) {
      const idx = match.index ?? 0;
      const start = Math.max(0, idx - 40);
      const end = Math.min(text.length, idx + 160);
      throw new DigestSanityError(name, text.slice(start, end));
    }
  }
}

/** Exposed for tests — list of pattern names the guard recognizes. */
export const RAW_PAYLOAD_PATTERN_NAMES: readonly string[] =
  RAW_PAYLOAD_PATTERNS.map((p) => p.name);

/**
 * Check the body against the sanity guard. On detection, log a structured
 * error and dispatch a short out-of-band alert so the offending payload
 * never reaches the admin via the normal digest path. Returns true when the
 * body is safe to send, false when it was blocked.
 *
 * The alert message itself is short and contains no schema keys, so it
 * cannot re-trip the guard if the alert sink ever feeds back through the
 * digest pipeline.
 */
export async function checkDigestOrAlert(
  text: string,
  context: string,
  sendAlert: ((msg: string) => Promise<void>) | null,
): Promise<boolean> {
  try {
    assertCleanDigest(text);
    return true;
  } catch (err) {
    if (!(err instanceof DigestSanityError)) throw err;
    logger.error(
      { pattern: err.pattern, context, excerpt: err.excerpt },
      'Digest sanity check failed; outbound send blocked',
    );
    if (sendAlert) {
      const alert =
        `🚨 Digest sanity check 차단\n` +
        `맥락: ${context}\n` +
        `패턴: ${err.pattern}\n` +
        `발췌:\n${err.excerpt.slice(0, 240)}`;
      await sendAlert(alert).catch(() => {
        /* swallow — preserve the original block signal */
      });
    }
    return false;
  }
}
