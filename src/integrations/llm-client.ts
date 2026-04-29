/**
 * LLM client for integration modules.
 * Uses the `claude` CLI subprocess — no separate API key needed.
 * Sets NANOCLAW_LLM_SUBPROCESS=1 so the SessionStart hook skips its
 * interactive routine and the output is clean digest text only.
 */
import { spawn } from 'child_process';

import { logger } from '../logger.js';

const CLAUDE_MODEL = 'sonnet';

/**
 * Call Claude with a system prompt and user content via the claude CLI.
 * Content is passed through stdin to handle large Slack message payloads.
 */
export async function summarize(
  systemPrompt: string,
  content: string,
  _maxTokens = 2048,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'claude',
      [
        '-p',
        '--system-prompt',
        systemPrompt,
        '--model',
        CLAUDE_MODEL,
        '--no-session-persistence',
        '--output-format',
        'text',
      ],
      {
        env: { ...process.env, NANOCLAW_LLM_SUBPROCESS: '1' },
      },
    );

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.on('error', (err) => {
      logger.error({ err }, 'Failed to spawn claude CLI');
      reject(err);
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        const errMsg = `claude CLI exited with code ${code}: ${stderr.slice(0, 300)}`;
        logger.error(
          { code, stderr: stderr.slice(0, 300) },
          'claude CLI summarize failed',
        );
        reject(new Error(errMsg));
      }
    });

    proc.stdin.write(content);
    proc.stdin.end();
  });
}

/** No-op: CLI approach has no persistent client to reset. */
export function _resetClient(): void {}
