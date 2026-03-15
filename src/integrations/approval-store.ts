/**
 * Pending digest approval store.
 * When a digest is generated, it is held here until the admin approves posting.
 * The store is in-process memory — cleared on service restart (acceptable).
 */
import type { DigestType } from './types.js';

export interface PendingDigestApproval {
  type: DigestType;
  /** Full formatted text to post to the Slack digest channel. */
  fullText: string;
  /** Slack channel ID where the digest will be posted on approval. */
  targetChannelId: string;
  generatedAt: string;
}

let _pending: PendingDigestApproval | null = null;

export function setPendingApproval(a: PendingDigestApproval): void {
  _pending = a;
}

export function getPendingApproval(): PendingDigestApproval | null {
  return _pending;
}

export function clearPendingApproval(): void {
  _pending = null;
}
