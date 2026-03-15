/**
 * Google Workspace CLI wrapper.
 * Executes `gws` commands via subprocess and returns parsed JSON.
 * All functions gracefully degrade if gws is not installed or auth fails.
 */
import { execFile } from 'child_process';

import { logger } from '../logger.js';

const GWS_TIMEOUT = 30_000;

/**
 * Execute a gws CLI command and return parsed JSON output.
 * Uses npx to resolve gws from global install.
 */
export async function gwsExec<T = unknown>(args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      'npx',
      ['gws', ...args, '--format', 'json'],
      { timeout: GWS_TIMEOUT },
      (err, stdout, stderr) => {
        if (err) {
          logger.error(
            { args, err, stderr: stderr?.slice(0, 300) },
            'gws CLI failed',
          );
          reject(new Error(`gws ${args.join(' ')} failed: ${err.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as T);
        } catch {
          logger.error(
            { args, stdout: stdout.slice(0, 500) },
            'gws output not JSON',
          );
          reject(new Error(`gws output parse error: ${stdout.slice(0, 200)}`));
        }
      },
    );
  });
}

/**
 * Execute a gws CLI command that doesn't return JSON (e.g. draft create with upload).
 * Returns raw stdout.
 */
export async function gwsExecRaw(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'npx',
      ['gws', ...args],
      { timeout: GWS_TIMEOUT },
      (err, stdout, stderr) => {
        if (err) {
          logger.error(
            { args, err, stderr: stderr?.slice(0, 300) },
            'gws CLI failed',
          );
          reject(new Error(`gws ${args.join(' ')} failed: ${err.message}`));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/** Check if gws CLI is available. */
export async function isGwsAvailable(): Promise<boolean> {
  try {
    await gwsExecRaw(['--version']);
    return true;
  } catch {
    return false;
  }
}
