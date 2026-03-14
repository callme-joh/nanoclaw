/**
 * LLM client for integration modules.
 * Routes through the credential proxy so no additional API key is needed —
 * uses the same authentication (subscription/OAuth/API key) as the rest of NanoClaw.
 */
import Anthropic from '@anthropic-ai/sdk';

import { CREDENTIAL_PROXY_PORT } from '../config.js';
import { detectAuthMode } from '../credential-proxy.js';
import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';

let clientInstance: Anthropic | null = null;

function createClient(): Anthropic {
  const authMode = detectAuthMode();

  if (authMode === 'api-key') {
    // API key mode: proxy injects x-api-key on every request.
    // We send a placeholder that the proxy replaces.
    return new Anthropic({
      baseURL: `http://127.0.0.1:${CREDENTIAL_PROXY_PORT}`,
      apiKey: 'proxy-injected',
    });
  }

  // OAuth mode: read the real API key or OAuth token from .env
  // and use it directly (host process is trusted, unlike containers).
  const secrets = readEnvFile([
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_AUTH_TOKEN',
  ]);

  if (secrets.ANTHROPIC_API_KEY) {
    return new Anthropic({ apiKey: secrets.ANTHROPIC_API_KEY });
  }

  // OAuth mode with token — route through proxy which handles the exchange
  return new Anthropic({
    baseURL: `http://127.0.0.1:${CREDENTIAL_PROXY_PORT}`,
    apiKey: 'proxy-injected',
  });
}

function getClient(): Anthropic {
  if (!clientInstance) {
    clientInstance = createClient();
  }
  return clientInstance;
}

/**
 * Call Claude with a system prompt and user content.
 * Uses the existing NanoClaw credential proxy — no extra API key needed.
 */
export async function summarize(
  systemPrompt: string,
  content: string,
  maxTokens = 2048,
): Promise<string> {
  const client = getClient();

  try {
    const response = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: 'user', content }],
    });

    const textBlock = response.content.find((b) => b.type === 'text');
    return textBlock ? textBlock.text : '';
  } catch (err) {
    logger.error({ err }, 'LLM summarize call failed');
    throw err;
  }
}

/** Reset the cached client (for testing). */
export function _resetClient(): void {
  clientInstance = null;
}
