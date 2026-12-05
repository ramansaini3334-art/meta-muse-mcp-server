/**
 * Minimal client for the Meta Model API (OpenAI-compatible Chat Completions).
 *
 * Documented against https://dev.meta.ai/docs/protocols/chat-completions
 * (verified 4 Dec 2026):
 *   POST {baseUrl}/chat/completions
 *   Authorization: Bearer $MODEL_API_KEY
 *   Body: { model, messages: [{ role, content }], max_completion_tokens?, temperature? }
 *   Response: { choices: [{ message: { content } }], usage: { prompt_tokens, completion_tokens, total_tokens } }
 *
 * Notes from the docs, applied here:
 * - `temperature` is left unset unless explicitly requested: Muse Spark is
 *   tuned to run at the default of 1.0 and Meta recommends clearer
 *   instructions over lowering temperature.
 * - `max_tokens` is a deprecated alias; `max_completion_tokens` is the
 *   correct parameter. `max_output_tokens` belongs to the Responses API and
 *   is rejected on Chat Completions, so it is never sent.
 * - Tool system prompts are sent as `developer` messages: Meta's docs say
 *   developer messages set standing rules and take precedence over `system`.
 *
 * SECURITY: the API key is sent only in the Authorization header. It is
 * never included in error messages, logs, or responses. From upstream
 * error bodies only the standard `error.code` / `error.message` fields
 * are surfaced (truncated); the raw body is never forwarded, since it
 * could contain request echoes.
 */

import type { ServerConfig } from "./config.js";

export type ChatRole = "developer" | "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatCompletionResult {
  /** Generated text (trimmed). */
  text: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/** Error surfaced to MCP tool callers. `status` is the upstream HTTP status when known. */
export class MuseApiError extends Error {
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(message: string, status: number | null, retryable = false) {
    super(message);
    this.name = "MuseApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

const MAX_RETRIES = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headers: Headers, attempt: number): number {
  const raw = headers.get("retry-after");
  if (raw !== null) {
    const seconds = Number.parseFloat(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 30000);
    }
  }
  // Exponential backoff: 1s, 2s.
  return 1000 * 2 ** attempt;
}

export class MuseClient {
  private readonly config: ServerConfig;

  constructor(config: ServerConfig) {
    this.config = config;
  }

  /**
   * Send one chat completion. Retries only on 429 and 5xx (never on 4xx
   * such as 400/401/403, which will not succeed on retry).
   */
  async chatCompletion(
    messages: ChatMessage[],
    opts: { maxCompletionTokens?: number; temperature?: number } = {},
  ): Promise<ChatCompletionResult> {
    const url = `${this.config.baseUrl}/chat/completions`;
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      max_completion_tokens: opts.maxCompletionTokens ?? this.config.maxCompletionTokens,
    };
    if (opts.temperature !== undefined) {
      body["temperature"] = opts.temperature;
    }

    let lastError: MuseApiError | null = null;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.modelApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (res.ok) {
          const data = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          const content = data.choices?.[0]?.message?.content;
          if (typeof content !== "string" || content.trim() === "") {
            throw new MuseApiError(
              "Meta API returned an empty or malformed completion.",
              res.status,
              false,
            );
          }
          return {
            text: content.trim(),
            usage: {
              promptTokens: data.usage?.prompt_tokens ?? 0,
              completionTokens: data.usage?.completion_tokens ?? 0,
              totalTokens: data.usage?.total_tokens ?? 0,
            },
          };
        }

        // Error path: read the upstream error object once and surface only
        // its standard code/message fields (never the raw body, never the key).
        const status = res.status;
        let upstreamCode: string | null = null;
        let upstreamMessage: string | null = null;
        try {
          const errText = await res.text();
          const parsed = JSON.parse(errText) as {
            error?: { code?: unknown; message?: unknown };
          };
          if (parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object") {
            if (typeof parsed.error.code === "string") upstreamCode = parsed.error.code;
            if (typeof parsed.error.message === "string") {
              upstreamMessage = parsed.error.message.slice(0, 300);
            }
          }
        } catch {
          // Unparseable error body; fall back to status-only messages below.
        }
        const detail =
          `${upstreamCode ? `, ${upstreamCode}` : ""}` +
          `${upstreamMessage ? `: ${upstreamMessage}` : ""}`;
        // Server-side log for Railway logs (no key, no raw body).
        console.error(`[muse-api] upstream error HTTP ${status}${detail}`);
        if (status === 401 || status === 403) {
          throw new MuseApiError(
            "Meta API authentication failed. Check that MODEL_API_KEY is a valid key " +
              "created at https://dev.meta.ai (Model API dashboard -> API keys).",
            status,
            false,
          );
        }
        if (status === 400) {
          throw new MuseApiError(
            `Meta API rejected the request (HTTP 400${detail}). The request was invalid; this is a server-side issue, not your input.`,
            status,
            false,
          );
        }
        if (status === 429) {
          lastError = new MuseApiError(
            "Meta API rate limit reached (HTTP 429). Please wait a moment and try again.",
            status,
            true,
          );
        } else if (status >= 500) {
          lastError = new MuseApiError(
            `Meta API is temporarily unavailable (HTTP ${status}). Please try again shortly.`,
            status,
            true,
          );
        } else {
          throw new MuseApiError(
            `Meta API request failed (HTTP ${status}${detail}).`,
            status,
            false,
          );
        }

        if (attempt < MAX_RETRIES) {
          await sleep(parseRetryAfterMs(res.headers, attempt));
          continue;
        }
        throw lastError;
      } catch (err) {
        if (err instanceof MuseApiError && !err.retryable) throw err;
        if (err instanceof MuseApiError && err.retryable) {
          if (attempt >= MAX_RETRIES) throw err;
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        if (err instanceof Error && err.name === "AbortError") {
          throw new MuseApiError(
            `Meta API request timed out after ${this.config.requestTimeoutMs} ms.`,
            null,
            true,
          );
        }
        // Network-level failure (DNS, connection refused, TLS, ...).
        if (attempt < MAX_RETRIES) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new MuseApiError(
          "Could not reach the Meta API. Check network connectivity and that https://api.meta.ai is reachable.",
          null,
          true,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    // Unreachable in practice; kept for type safety.
    throw lastError ?? new MuseApiError("Meta API request failed.", null, false);
  }
}
