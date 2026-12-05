/**
 * Meta Muse AI MCP server — entry point.
 *
 * - Express HTTP server with the MCP Streamable HTTP transport.
 * - POST /mcp   — JSON-RPC requests (initialize, tools/list, tools/call, ...).
 * - GET  /mcp   — server-to-client notification stream for an existing session.
 * - DELETE /mcp — terminate a session.
 * - GET  /health — liveness check (no auth, no upstream call, no key material).
 * - GET  /models — diagnostic: lists the model IDs this API key can use
 *   (proxies upstream GET /v1/models; returns IDs only, no key material).
 * - GET  /      — service info.
 *
 * SECURITY:
 * - The MODEL_API_KEY lives only in process.env and is sent upstream in the
 *   Authorization header. It is never logged, never returned, and never
 *   echoed in errors. The MCP endpoint itself uses "No authentication" in
 *   ChatGPT: ChatGPT cannot send a typed-in API key, and the Meta key must
 *   never leave this server. If you need per-user auth later, add OAuth —
 *   do not bolt an API-key header onto the MCP endpoint.
 * - Request bodies and headers are never logged.
 * - Per-IP rate limiting on /mcp plus per-tool limits inside the tools.
 */

import express from "express";
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "./config.js";
import { MuseClient } from "./muse-client.js";
import { buildTools } from "./tools.js";
import { RateLimiter } from "./rate-limit.js";

const SERVICE_NAME = "meta-muse-mcp-server";
const SERVICE_VERSION = "1.0.0";

const config = loadConfig();
const museClient = new MuseClient(config);
const ipLimiter = new RateLimiter(config.rateLimitWindowMs, config.rateLimitMaxPerWindow);
const toolLimiter = new RateLimiter(config.rateLimitWindowMs, config.rateLimitToolMaxPerWindow);

function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: SERVICE_NAME, version: SERVICE_VERSION },
    { capabilities: { tools: {} } },
  );
  for (const tool of buildTools({ client: museClient, config, toolLimiter })) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args, extra) => tool.handler(args as Record<string, unknown>, extra),
    );
  }
  return server;
}

const transports: Record<string, StreamableHTTPServerTransport> = {};

const app = express();
app.use(express.json({ limit: "1mb" }));

// Request log: method, path, status, duration. Bodies and headers are never logged.
app.use((req: Request, res: Response, next: NextFunction) => {
  const started = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - started;
    console.log(`[http] ${req.method} ${req.path} ${res.statusCode} ${ms}ms`);
  });
  next();
});

// Malformed JSON bodies -> clean 400, no internals leaked.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError) {
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error: request body is not valid JSON." },
      id: null,
    });
    return;
  }
  next(err as Error);
});

function clientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0]?.trim() ?? "unknown";
  }
  return req.socket.remoteAddress ?? "unknown";
}

app.get("/", (_req: Request, res: Response) => {
  res.json({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    model: config.model,
    mcpEndpoint: "/mcp",
    healthEndpoint: "/health",
    description:
      "Remote MCP server for Meta Muse AI. Connect ChatGPT (Plugins -> Add custom MCP server) to <public-url>/mcp with No authentication.",
  });
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    model: config.model,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Diagnostic: list the model IDs this API key can use. Proxies upstream
// GET /v1/models with the server's key and returns IDs only — no key
// material ever leaves the server. Used to diagnose model_not_found (404).
app.get("/models", async (_req: Request, res: Response) => {
  try {
    const upstream = await fetch(`${config.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${config.modelApiKey}` },
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({
        error: `Upstream GET /models failed (HTTP ${upstream.status}).`,
        configuredModel: config.model,
      });
      return;
    }
    const data = (await upstream.json()) as { data?: Array<{ id?: unknown }> };
    const ids = Array.isArray(data.data)
      ? data.data.map((m) => m?.id).filter((id): id is string => typeof id === "string")
      : [];
    res.json({ configuredModel: config.model, models: ids, count: ids.length });
  } catch {
    res.status(502).json({
      error: "Could not reach the Meta API for GET /models.",
      configuredModel: config.model,
    });
  }
});

function badSession(res: Response): void {
  res.status(400).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Bad Request: No valid session ID provided." },
    id: null,
  });
}

app.post("/mcp", async (req: Request, res: Response) => {
  // Per-IP safety net in front of the paid upstream API.
  const ipLimit = ipLimiter.check(`ip:${clientIp(req)}`);
  if (!ipLimit.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(ipLimit.retryAfterMs / 1000)));
    res.status(429).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Rate limit exceeded. Please retry shortly." },
      id: null,
    });
    return;
  }

  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    let transport: StreamableHTTPServerTransport | undefined;

    if (sessionId !== undefined && transports[sessionId] !== undefined) {
      transport = transports[sessionId];
    } else if (sessionId === undefined && isInitializeRequest(req.body)) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid: string) => {
          transports[sid] = transport as StreamableHTTPServerTransport;
        },
      });
      transport.onclose = () => {
        const sid = transport?.sessionId;
        if (sid !== undefined) delete transports[sid];
      };
      const server = createMcpServer();
      await server.connect(transport);
    } else {
      badSession(res);
      return;
    }

    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] POST /mcp error:", err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal error." },
        id: null,
      });
    }
  }
});

// SSE stream for server-to-client notifications on an existing session.
app.get("/mcp", async (req: Request, res: Response) => {
  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const transport = sessionId !== undefined ? transports[sessionId] : undefined;
    if (transport === undefined) {
      badSession(res);
      return;
    }
    await transport.handleRequest(req, res);
  } catch (err) {
    console.error("[mcp] GET /mcp error:", err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal error." },
        id: null,
      });
    }
  }
});

// Session termination.
app.delete("/mcp", async (req: Request, res: Response) => {
  try {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    const transport = sessionId !== undefined ? transports[sessionId] : undefined;
    if (transport === undefined) {
      badSession(res);
      return;
    }
    await transport.handleRequest(req, res);
  } catch (err) {
    console.error("[mcp] DELETE /mcp error:", err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal error." },
        id: null,
      });
    }
  }
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Not found. MCP endpoint is POST /mcp; health check is GET /health." });
});

// Final error handler — never leaks stack traces or internals.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[http] unhandled error:", err instanceof Error ? err.message : String(err));
  if (!res.headersSent) {
    res.status(500).json({ error: "Internal server error." });
  }
});

const httpServer = app.listen(config.port, config.host, () => {
  console.log(
    `[startup] ${SERVICE_NAME} v${SERVICE_VERSION} listening on http://${config.host}:${config.port} ` +
      `(model: ${config.model}, MODEL_API_KEY: set)`,
  );
  console.log("[startup] MCP endpoint: POST /mcp · Health: GET /health");
});

function shutdown(signal: string): void {
  console.log(`[shutdown] ${signal} received, closing...`);
  httpServer.close(() => {
    void Promise.all(
      Object.values(transports).map(async (t) => {
        try {
          await t.close();
        } catch {
          // Ignore errors during shutdown.
        }
      }),
    ).finally(() => process.exit(0));
  });
  // Force exit if graceful close hangs.
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
