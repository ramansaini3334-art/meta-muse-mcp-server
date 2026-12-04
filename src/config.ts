/**
 * Server configuration, read from environment variables only.
 *
 * SECURITY: The Meta API key is read from `MODEL_API_KEY` and is never
 * hardcoded, never written to logs, and never included in any response.
 * If it is missing the process exits immediately with a clear error.
 */

export interface ServerConfig {
  /** Meta Model API key (env: MODEL_API_KEY). Never log this value. */
  modelApiKey: string;
  /** Meta Model API base URL. Default: https://api.meta.ai/v1 */
  baseUrl: string;
  /** Model id. Default: muse-spark-1.3 */
  model: string;
  /** Port the HTTP server listens on. Default: 3000 */
  port: number;
  /** Host interface. Default: 0.0.0.0 */
  host: string;
  /** Upstream request timeout in ms. Default: 60000 */
  requestTimeoutMs: number;
  /** Default cap on generated tokens per Muse call. Default: 4096 */
  maxCompletionTokens: number;
  /** Rate-limit window in ms. Default: 60000 */
  rateLimitWindowMs: number;
  /** Max MCP requests per IP per window. Default: 60 */
  rateLimitMaxPerWindow: number;
  /** Max calls of a single tool per IP per window. Default: 30 */
  rateLimitToolMaxPerWindow: number;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function envString(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === "" ? fallback : raw.trim();
}

export function loadConfig(): ServerConfig {
  const modelApiKey = process.env["MODEL_API_KEY"];
  if (modelApiKey === undefined || modelApiKey.trim() === "") {
    console.error(
      "[config] FATAL: MODEL_API_KEY is not set. Create a key at " +
        "https://dev.meta.ai (Model API dashboard -> API keys -> Create API key) " +
        "and set it as the MODEL_API_KEY environment variable. The server will not start without it.",
    );
    process.exit(1);
  }

  return {
    modelApiKey: modelApiKey.trim(),
    baseUrl: envString("META_API_BASE_URL", "https://api.meta.ai/v1").replace(/\/+$/, ""),
    model: envString("META_MODEL", "muse-spark-1.3"),
    port: envInt("PORT", 3000),
    host: envString("HOST", "0.0.0.0"),
    requestTimeoutMs: envInt("META_REQUEST_TIMEOUT_MS", 60000),
    maxCompletionTokens: envInt("META_MAX_COMPLETION_TOKENS", 4096),
    rateLimitWindowMs: envInt("RATE_LIMIT_WINDOW_MS", 60000),
    rateLimitMaxPerWindow: envInt("RATE_LIMIT_MAX_PER_WINDOW", 60),
    rateLimitToolMaxPerWindow: envInt("RATE_LIMIT_TOOL_MAX_PER_WINDOW", 30),
  };
}
