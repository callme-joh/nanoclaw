import os from 'os';
import path from 'path';

import { readEnvFile } from './env.js';

// Read config values from .env (falls back to process.env).
// Secrets (API keys, tokens) are NOT read here — they are loaded only
// by the credential proxy (credential-proxy.ts), never exposed to containers.
const envConfig = readEnvFile([
  'ASSISTANT_NAME',
  'ASSISTANT_HAS_OWN_NUMBER',
  // Integration config (non-secret identifiers)
  'DIGEST_CHANNEL_IDS',
  'DIGEST_POST_CHANNEL',
  'HR_DIGEST_CHANNEL',
  'TELEGRAM_ADMIN_CHAT_ID',
  'SLACK_ADMIN_USER_ID',
  'NOTION_DB_ID',
  'NOTION_TRIGGER_EMOJI',
  // GWS (Google Workspace) integration
  'GWS_CALENDAR_ID',
  'GWS_CALENDAR_FILTER_KEYWORDS',
]);

export const ASSISTANT_NAME =
  process.env.ASSISTANT_NAME || envConfig.ASSISTANT_NAME || 'Andy';
export const ASSISTANT_HAS_OWN_NUMBER =
  (process.env.ASSISTANT_HAS_OWN_NUMBER ||
    envConfig.ASSISTANT_HAS_OWN_NUMBER) === 'true';
export const POLL_INTERVAL = 1000;
export const SCHEDULER_POLL_INTERVAL = 60000;

// Absolute paths needed for container mounts
const PROJECT_ROOT = process.cwd();
const HOME_DIR = process.env.HOME || os.homedir();

// Mount security: allowlist stored OUTSIDE project root, never mounted into containers
export const MOUNT_ALLOWLIST_PATH = path.join(
  HOME_DIR,
  '.config',
  'nanoclaw',
  'mount-allowlist.json',
);
export const SENDER_ALLOWLIST_PATH = path.join(
  HOME_DIR,
  '.config',
  'nanoclaw',
  'sender-allowlist.json',
);
export const STORE_DIR = path.resolve(PROJECT_ROOT, 'store');
export const GROUPS_DIR = path.resolve(PROJECT_ROOT, 'groups');
export const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');

export const CONTAINER_IMAGE =
  process.env.CONTAINER_IMAGE || 'nanoclaw-agent:latest';
export const CONTAINER_TIMEOUT = parseInt(
  process.env.CONTAINER_TIMEOUT || '1800000',
  10,
);
export const CONTAINER_MAX_OUTPUT_SIZE = parseInt(
  process.env.CONTAINER_MAX_OUTPUT_SIZE || '10485760',
  10,
); // 10MB default
export const CREDENTIAL_PROXY_PORT = parseInt(
  process.env.CREDENTIAL_PROXY_PORT || '3001',
  10,
);
export const GWS_PROXY_PORT = parseInt(
  process.env.GWS_PROXY_PORT || '3002',
  10,
);
export const IPC_POLL_INTERVAL = 1000;
export const IDLE_TIMEOUT = parseInt(process.env.IDLE_TIMEOUT || '1800000', 10); // 30min default — how long to keep container alive after last result
export const MAX_CONCURRENT_CONTAINERS = Math.max(
  1,
  parseInt(process.env.MAX_CONCURRENT_CONTAINERS || '5', 10) || 5,
);

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const TRIGGER_PATTERN = new RegExp(
  `^@${escapeRegex(ASSISTANT_NAME)}\\b`,
  'i',
);

export const SLACK_TRIGGER_KEYWORDS: string[] = (
  process.env.SLACK_TRIGGER_KEYWORDS || ''
)
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

// Timezone for scheduled tasks (cron expressions, etc.)
// Uses system timezone by default
export const TIMEZONE =
  process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

// ── Integration config (OpenClaw UX layer) ──

/** Comma-separated Slack channel IDs to collect messages from for digests */
export const DIGEST_CHANNEL_IDS = (
  process.env.DIGEST_CHANNEL_IDS ||
  envConfig.DIGEST_CHANNEL_IDS ||
  ''
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/** Slack channel to post digest summaries to */
export const DIGEST_POST_CHANNEL =
  process.env.DIGEST_POST_CHANNEL || envConfig.DIGEST_POST_CHANNEL || '';

/** Slack channel for HR digest (private) */
export const HR_DIGEST_CHANNEL =
  process.env.HR_DIGEST_CHANNEL || envConfig.HR_DIGEST_CHANNEL || '';

/** Telegram chat ID for admin DM notifications */
export const TELEGRAM_ADMIN_CHAT_ID =
  process.env.TELEGRAM_ADMIN_CHAT_ID || envConfig.TELEGRAM_ADMIN_CHAT_ID || '';

/** Slack user ID for admin DM (digest previews, HR digest) */
export const SLACK_ADMIN_USER_ID =
  process.env.SLACK_ADMIN_USER_ID || envConfig.SLACK_ADMIN_USER_ID || '';

/** Notion database ID for bookmark sync */
export const NOTION_DB_ID =
  process.env.NOTION_DB_ID || envConfig.NOTION_DB_ID || '';

/** Slack emoji that triggers Notion bookmark */
export const NOTION_TRIGGER_EMOJI =
  process.env.NOTION_TRIGGER_EMOJI ||
  envConfig.NOTION_TRIGGER_EMOJI ||
  'bookmark';

// ── GWS (Google Workspace) integration config ──

/** Google Calendar ID for morning briefing */
export const GWS_CALENDAR_ID =
  process.env.GWS_CALENDAR_ID ||
  envConfig.GWS_CALENDAR_ID ||
  'impactsquare@impactsquare.com';

/** Comma-separated keywords to filter calendar events by title */
export const GWS_CALENDAR_FILTER_KEYWORDS = (
  process.env.GWS_CALENDAR_FILTER_KEYWORDS ||
  envConfig.GWS_CALENDAR_FILTER_KEYWORDS ||
  '로컬부문,로컬,조영진,영진,죠'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
