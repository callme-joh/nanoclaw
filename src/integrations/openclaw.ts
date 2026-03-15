/**
 * OpenClaw HTTP API client — delegates tasks to the OpenClaw pipeline.
 *
 * Follows the lazy-secret-loading pattern from notion-sync.ts:
 * - OPENCLAW_API_KEY loaded via readEnvFile (never enters process.env)
 * - OPENCLAW_API_URL read from process.env (non-secret)
 * - Config cached after first access
 */

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';

// ── Types ──

export interface OpenClawTaskResponse {
  task_id: string;
  status: string;
  message?: string;
}

export interface OpenClawTaskStatus {
  task_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  result?: string;
  error?: string;
  created_at?: string;
  updated_at?: string;
}

export interface OpenClawHealthResponse {
  status: string;
  version?: string;
}

// ── Config (lazy-loaded, cached) ──

let cachedConfig: { apiUrl: string; apiKey: string } | null = null;

function getConfig(): { apiUrl: string; apiKey: string } | null {
  if (cachedConfig) return cachedConfig;

  const secrets = readEnvFile(['OPENCLAW_API_URL', 'OPENCLAW_API_KEY']);
  const apiUrl = secrets.OPENCLAW_API_URL || '';
  const apiKey = secrets.OPENCLAW_API_KEY || '';

  if (!apiUrl || !apiKey) return null;

  cachedConfig = { apiUrl: apiUrl.replace(/\/$/, ''), apiKey };
  return cachedConfig;
}

/** Check if OpenClaw integration is configured. */
export function isOpenClawConfigured(): boolean {
  return getConfig() !== null;
}

// ── HTTP helper ──

async function openclawFetch<T>(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const config = getConfig();
  if (!config) {
    throw new Error(
      'OpenClaw not configured (OPENCLAW_API_URL or OPENCLAW_API_KEY missing)',
    );
  }

  const url = `${config.apiUrl}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    'Content-Type': 'application/json',
  };

  const options: RequestInit = { method, headers };
  if (body) options.body = JSON.stringify(body);

  logger.debug({ method, url }, 'OpenClaw API request');

  const response = await fetch(url, options);

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const msg = `OpenClaw API error: ${response.status} ${response.statusText}`;
    logger.error(
      { status: response.status, url, body: errorText.slice(0, 200) },
      msg,
    );
    throw new Error(
      `${msg}${errorText ? ` — ${errorText.slice(0, 200)}` : ''}`,
    );
  }

  return response.json() as Promise<T>;
}

// ── Public API ──

/** Submit a task to OpenClaw pipeline. */
export async function submitTask(
  task: string,
  scope: string = 'NON_DESTRUCTIVE',
): Promise<OpenClawTaskResponse> {
  return openclawFetch<OpenClawTaskResponse>('POST', '/task', { task, scope });
}

/** Get status of a specific task. */
export async function getTaskStatus(
  taskId: string,
): Promise<OpenClawTaskStatus> {
  return openclawFetch<OpenClawTaskStatus>(
    'GET',
    `/task/${encodeURIComponent(taskId)}`,
  );
}

/** List all tasks. */
export async function listTasks(): Promise<OpenClawTaskStatus[]> {
  return openclawFetch<OpenClawTaskStatus[]>('GET', '/tasks');
}

/** Health check (no auth required, 3s timeout). */
export async function healthCheck(): Promise<OpenClawHealthResponse> {
  const config = getConfig();
  if (!config) throw new Error('No OpenClaw API URL configured');

  const response = await fetch(`${config.apiUrl}/health`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    throw new Error(`Health check failed: ${response.status}`);
  }
  return response.json() as Promise<OpenClawHealthResponse>;
}
