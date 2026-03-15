/**
 * GWS CLI HTTP Proxy for container agents.
 * Containers POST structured operation requests here; the proxy validates,
 * translates to gws CLI args, executes on the host, and returns JSON.
 *
 * Mirrors the credential proxy pattern (src/credential-proxy.ts).
 * Phase 1: read-only commands (calendar_agenda, gmail_triage).
 * Phase 2: write commands gated behind enableWriteOps flag.
 */
import { createServer, Server } from 'http';

import { gwsExec } from './integrations/gws-cli.js';
import { logger } from './logger.js';

// ── Limits ──

/** Maximum request body (64 KB) */
const MAX_REQUEST_SIZE = 65_536;
/** Maximum JSON response (1 MB) */
const MAX_RESPONSE_SIZE = 1_048_576;

// ── Types ──

interface GwsOperation {
  description: string;
  phase: 'read' | 'write';
  validate: (params: Record<string, unknown>) => string | null;
  buildArgs: (params: Record<string, unknown>) => string[];
}

interface GwsRequest {
  operation: string;
  params?: Record<string, unknown>;
}

interface GwsResponse {
  success: boolean;
  data?: unknown;
  error?: string;
}

// ── Security helpers ──

function containsPathTraversal(value: string): boolean {
  return /\.\.[\\/]|[\\/]\.\./.test(value) || /^\//.test(value);
}

function hasSafeStringParams(params: Record<string, unknown>): string | null {
  for (const [key, val] of Object.entries(params)) {
    if (typeof val === 'string' && containsPathTraversal(val)) {
      return `path traversal detected in "${key}"`;
    }
  }
  return null;
}

// ── Operation whitelist ──

const OPERATIONS: Record<string, GwsOperation> = {
  calendar_agenda: {
    description: "Get today's calendar events",
    phase: 'read',
    validate: (params) => {
      if (params.calendar !== undefined && typeof params.calendar !== 'string')
        return 'calendar must be a string';
      if (params.timezone !== undefined && typeof params.timezone !== 'string')
        return 'timezone must be a string';
      return hasSafeStringParams(params);
    },
    buildArgs: (params) => {
      const args = ['calendar', '+agenda', '--today'];
      if (params.calendar) args.push('--calendar', String(params.calendar));
      args.push('--timezone', String(params.timezone || 'Asia/Seoul'));
      return args;
    },
  },

  gmail_triage: {
    description: 'Get unread/important emails',
    phase: 'read',
    validate: (params) => {
      if (params.max !== undefined) {
        const max = Number(params.max);
        if (!Number.isInteger(max) || max < 1 || max > 50)
          return 'max must be an integer between 1 and 50';
      }
      if (params.query !== undefined && typeof params.query !== 'string')
        return 'query must be a string';
      return hasSafeStringParams(params);
    },
    buildArgs: (params) => {
      const args = ['gmail', '+triage'];
      if (params.max) args.push('--max', String(params.max));
      if (params.query) args.push('--query', String(params.query));
      return args;
    },
  },

  // ── Phase 2 (write, gated) ──

  gmail_draft_create: {
    description: 'Create a Gmail draft (non-destructive)',
    phase: 'write',
    validate: (params) => {
      if (!params.to || typeof params.to !== 'string')
        return 'to is required (string)';
      if (!params.subject || typeof params.subject !== 'string')
        return 'subject is required (string)';
      if (!params.body || typeof params.body !== 'string')
        return 'body is required (string)';
      return null;
    },
    buildArgs: (params) => {
      const rawMessage = [
        `To: ${params.to}`,
        `Subject: ${params.subject}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        String(params.body),
      ].join('\r\n');
      const encoded = Buffer.from(rawMessage)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

      return [
        'gmail',
        'users',
        'drafts',
        'create',
        '--params',
        JSON.stringify({ userId: 'me' }),
        '--json',
        JSON.stringify({ message: { raw: encoded } }),
      ];
    },
  },

  gmail_draft_send: {
    description: 'Send a previously created draft (DESTRUCTIVE)',
    phase: 'write',
    validate: (params) => {
      if (!params.draftId || typeof params.draftId !== 'string')
        return 'draftId is required (string)';
      if (!/^[a-zA-Z0-9_-]+$/.test(String(params.draftId)))
        return 'invalid draftId format (alphanumeric, hyphens, underscores only)';
      return null;
    },
    buildArgs: (params) => [
      'gmail',
      'users',
      'drafts',
      'send',
      '--params',
      JSON.stringify({ userId: 'me' }),
      '--json',
      JSON.stringify({ id: params.draftId }),
    ],
  },
};

// ── Request handler ──

async function handleGwsRequest(
  body: GwsRequest,
  enableWriteOps: boolean,
): Promise<GwsResponse> {
  const { operation, params = {} } = body;

  if (!operation || typeof operation !== 'string') {
    return { success: false, error: 'Missing "operation" field' };
  }

  // 1. Whitelist check
  const op = OPERATIONS[operation];
  if (!op) {
    const available = Object.entries(OPERATIONS)
      .filter(([, o]) => o.phase === 'read' || enableWriteOps)
      .map(([k]) => k);
    return {
      success: false,
      error: `Unknown operation "${operation}". Available: ${available.join(', ')}`,
    };
  }

  // 2. Phase gate
  if (op.phase === 'write' && !enableWriteOps) {
    return {
      success: false,
      error: `Write operation "${operation}" is not enabled. Only read operations are available.`,
    };
  }

  // 3. Validate params
  const validationError = op.validate(params);
  if (validationError) {
    return { success: false, error: `Validation failed: ${validationError}` };
  }

  // 4. Build args and execute
  const args = op.buildArgs(params);
  logger.info({ operation, args }, 'GWS proxy executing');

  try {
    const data = await gwsExec(args);
    return { success: true, data };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Sanitize: strip credential-like fragments
    const sanitized = message
      .replace(/token[s]?\s*[:=]\s*\S+/gi, 'token=***')
      .replace(/key[s]?\s*[:=]\s*\S+/gi, 'key=***')
      .slice(0, 500);
    logger.error({ operation, err }, 'GWS proxy command failed');
    return { success: false, error: `GWS command failed: ${sanitized}` };
  }
}

// ── HTTP server ──

export function startGwsProxy(
  port: number,
  host = '127.0.0.1',
  enableWriteOps = false,
): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      // Only accept POST /gws
      if (req.method !== 'POST' || req.url !== '/gws') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Not found' }));
        return;
      }

      const chunks: Buffer[] = [];
      let totalSize = 0;
      let aborted = false;

      req.on('data', (chunk: Buffer) => {
        totalSize += chunk.length;
        if (totalSize > MAX_REQUEST_SIZE) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ success: false, error: 'Request too large' }),
          );
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', async () => {
        if (aborted) return;

        let body: GwsRequest;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ success: false, error: 'Invalid JSON body' }),
          );
          return;
        }

        const result = await handleGwsRequest(body, enableWriteOps);
        const responseStr = JSON.stringify(result);

        if (responseStr.length > MAX_RESPONSE_SIZE) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              error: 'Response too large (exceeded 1MB limit)',
            }),
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(responseStr);
      });
    });

    server.listen(port, host, () => {
      logger.info(
        { port, host, writeOps: enableWriteOps },
        'GWS proxy started',
      );
      resolve(server);
    });

    server.on('error', reject);
  });
}
