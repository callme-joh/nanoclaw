/**
 * Integration scheduler — runs digest and HR analysis on cron schedules.
 * Separate from the container-based task-scheduler.ts.
 * This scheduler runs tasks directly in the host process.
 */
import { CronExpressionParser } from 'cron-parser';

import { TIMEZONE } from '../config.js';
import { logger } from '../logger.js';
import { runDigest } from './digest.js';
import { runHrDigest } from './hr-digest.js';
import type { DigestType, IntegrationDeps } from './types.js';

interface ScheduledJob {
  name: string;
  cron: string;
  nextRun: Date;
  lastRun: Date | null;
  fn: () => Promise<void>;
}

const jobs: ScheduledJob[] = [];
let running = false;

function computeNextRun(cron: string): Date {
  const interval = CronExpressionParser.parse(cron, { tz: TIMEZONE });
  return interval.next().toDate();
}

/** Register all integration scheduled jobs. */
export function registerJobs(deps: IntegrationDeps): void {
  // Daily Digest + HR (09:00 KST)
  jobs.push({
    name: 'daily-digest',
    cron: '0 9 * * *',
    nextRun: computeNextRun('0 9 * * *'),
    lastRun: null,
    fn: async () => {
      logger.info('Running daily digest + HR');
      const summary = await runDigest('daily', deps);
      // HR digest runs on the same data (fetched internally)
      if (summary) {
        // Re-fetch messages for HR (separate analysis of same data)
        await runDigest('daily', deps); // summary already sent
      }
      // Run HR digest separately with its own fetch
      await runHrDigestTask(deps);
    },
  });

  // Weekly Digest (Friday 17:00 KST)
  jobs.push({
    name: 'weekly-digest',
    cron: '0 17 * * 5',
    nextRun: computeNextRun('0 17 * * 5'),
    lastRun: null,
    fn: async () => {
      logger.info('Running weekly digest');
      await runDigest('weekly', deps);
    },
  });

  // Monthly Digest (last day of month 17:00 KST)
  // cron-parser doesn't support 'L', use day 28 as approximation
  // and check if it's actually the last day
  jobs.push({
    name: 'monthly-digest',
    cron: '0 17 28-31 * *',
    nextRun: computeNextRun('0 17 28-31 * *'),
    lastRun: null,
    fn: async () => {
      // Only run on the actual last day of the month
      const now = new Date();
      const lastDay = new Date(
        now.getFullYear(),
        now.getMonth() + 1,
        0,
      ).getDate();
      if (now.getDate() !== lastDay) {
        logger.debug('Not last day of month, skipping monthly digest');
        return;
      }
      logger.info('Running monthly digest');
      await runDigest('monthly', deps);
    },
  });

  logger.info(
    { jobCount: jobs.length, jobs: jobs.map((j) => `${j.name}: ${j.cron}`) },
    'Integration jobs registered',
  );
}

/** HR digest task — runs separately from regular digest. */
async function runHrDigestTask(deps: IntegrationDeps): Promise<void> {
  const { WebClient } = await import('@slack/web-api');
  const { readEnvFile } = await import('../env.js');
  const { DIGEST_CHANNEL_IDS, DATA_DIR } = await import('../config.js');

  const slackClient = deps.getSlackClient();
  if (!slackClient) return;

  // Fetch messages (same channels as digest)
  const oldest = String(Date.now() / 1000 - 86400);
  const results: string[] = [];

  for (const channelId of DIGEST_CHANNEL_IDS) {
    try {
      const resp = await slackClient.conversations.history({
        channel: channelId,
        oldest,
        limit: 500,
      });

      const msgs = (resp.messages || [])
        .filter((m) => m.text && !m.bot_id)
        .map((m) => {
          const ts = m.ts
            ? new Date(parseFloat(m.ts) * 1000).toISOString().slice(0, 16)
            : '';
          return `[${ts}] ${m.user || 'unknown'}: ${m.text}`;
        });

      if (msgs.length > 0) {
        results.push(`## Channel ${channelId}\n${msgs.join('\n')}`);
      }
    } catch (err) {
      logger.error({ channelId, err }, 'HR digest: failed to fetch channel');
    }
  }

  if (results.length > 0) {
    const messagesText = `# 슬랙 채널 메시지 (최근 24시간)\n\n${results.join('\n\n')}`;
    await runHrDigest(messagesText, deps);
  }
}

/** Start the integration scheduler polling loop. */
export function startIntegrationScheduler(deps: IntegrationDeps): void {
  if (running) return;
  running = true;

  registerJobs(deps);

  const loop = async () => {
    const now = new Date();

    for (const job of jobs) {
      if (now >= job.nextRun) {
        logger.info({ job: job.name }, 'Running scheduled integration job');
        try {
          await job.fn();
          job.lastRun = new Date();
        } catch (err) {
          logger.error({ job: job.name, err }, 'Integration job failed');
        }
        job.nextRun = computeNextRun(job.cron);
        logger.info(
          { job: job.name, nextRun: job.nextRun.toISOString() },
          'Next run scheduled',
        );
      }
    }

    setTimeout(loop, 60000); // Check every 60 seconds
  };

  loop();
  logger.info('Integration scheduler started');
}

/**
 * Manually trigger a digest (for /digest command).
 * Returns the generated summary text.
 */
export async function triggerManualDigest(
  type: DigestType,
  deps: IntegrationDeps,
  date?: string,
): Promise<string | null> {
  return runDigest(type, deps, undefined, date);
}

/** Get scheduler status for /status command. */
export function getSchedulerStatus(): {
  jobs: Array<{ name: string; nextRun: string; lastRun: string | null }>;
} {
  return {
    jobs: jobs.map((j) => ({
      name: j.name,
      nextRun: j.nextRun.toISOString(),
      lastRun: j.lastRun?.toISOString() || null,
    })),
  };
}
