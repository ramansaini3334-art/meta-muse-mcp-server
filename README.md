# Meta Muse AI MCP Server

A remote MCP (Model Context Protocol) server that connects **Meta Muse AI** (Meta Model API) with **ChatGPT**, built for the YouTube channel **Krishna Vani Ek Shlok** — daily Hindi Krishna devotional Shorts.

ChatGPT talks to this server over Streamable HTTP. The server holds your Meta API key server-side and calls Muse on ChatGPT's behalf. Your key never leaves this server.

## What it does — the 5 tools

| Tool | What it does |
| --- | --- |
| `muse_chat` | General AI answers from Muse. Prompt + optional system instructions. |
| `generate_devotional_script` | Hindi Krishna devotional script: hook first, Bhagavad Gita shlok in Devanagari, Hindi meaning, explanation, life lesson, specific end question. ~60–90 s spoken. |
| `generate_youtube_metadata` | SEO Shorts metadata: question-form titles (≤100 chars), description, tags, hashtags. |
| `generate_video_prompt` | Cinematic mythological animation prompt: scene, camera movement, lighting, character consistency, "no glitter, no sparkle, no dust particles". |
| `generate_content_ideas` | Daily devotional Shorts ideas for the channel, each with title, hook, source, and why it works. |

## API verification (checked against the official docs, 4 Dec 2026)

Every claim in the original brief was verified against Meta's official documentation at `dev.meta.ai`:

| Claim | Documented reality | Verdict |
| --- | --- | --- |
| Base URL `https://api.meta.ai/v1` | Same — OpenAI-compatible base URL | ✅ Correct |
| Bearer-token auth, env var `MODEL_API_KEY` | `Authorization: Bearer $MODEL_API_KEY` | ✅ Correct |
| Model `muse-spark-1.3` | Same — context 1,048,576 tokens, max output 131,072 | ✅ Correct |
| Chat Completions `POST /v1/chat/completions` | Same — OpenAI-compatible shape, `choices[0].message.content` | ✅ Correct |
| `max_completion_tokens` | Correct parameter. `max_tokens` is a deprecated alias (still accepted). `max_output_tokens` is Responses-API only and is **rejected** on Chat Completions — never sent here. | ✅ Correct |
| Temperature | Default 1.0; Meta says leave it unset, Muse Spark is tuned for it. This server omits `temperature` unless a tool call asks for it. | ✅ Applied |
| System prompts | Meta's docs say `developer` messages set standing rules and take precedence over `system`. Tool system prompts are sent as `developer` messages. | ✅ Applied |
| Key format | Keys start with `LLM_`, shown only once at creation | ✅ Noted below |

One thing to avoid: `muse-spark-1.3-contributor` is a cheaper variant that **lets Meta train on your prompts**. This server uses the standard `muse-spark-1.3` only.

Pricing (Meta list prices, Oct–Nov 2026): Muse Spark 1.3 — **$1.25 / 1M input tokens, $0.15 / 1M cached input, $4.25 / 1M output**. A typical devotional script (~500 input + ~900 output tokens) costs roughly half a cent. Rate limits (paid tier): ~3,000 requests/min, ~4M tokens/min per team.

## Get your API key (5 minutes, iPhone-friendly)

1. On your phone or computer, open **https://dev.meta.ai** in a browser and sign in with your Meta developer account.
2. Open the **Model API dashboard**, then the **API keys** tab.
3. Tap **Create API key**, give it a name like `krishna-vani-mcp`, tap **Create**.
4. **Copy the key immediately — Meta shows it only once.** It starts with `LLM_`.
5. Add payment in the dashboard if your account asks for it (the API is pay-as-you-go; there is no free tier that generates without a payment method on file).
6. **Never paste the key in any chat, including to an AI.** It goes only into the server's environment variables (below) or a secret store.

## Run locally

Requirements: Node.js 20+ and npm.

```bash
git clone <your-repo> meta-muse-mcp-server
cd meta-muse-mcp-server
npm install
cp .env.example .env
# Edit .env and paste your key: MODEL_API_KEY=LLM_...
npm run build
npm start
```

Check it:

```bash
curl http://localhost:3000/health
# {"status":"ok","service":"meta-muse-mcp-server","version":"1.0.0","model":"muse-spark-1.3",...}
```

Development mode (auto-reload): `npm run dev`.

If the server exits immediately with `FATAL: MODEL_API_KEY is not set`, the `.env` file was not picked up — this project reads `process.env` directly, so for local runs either export the variable (`export MODEL_API_KEY=...`) or use a tool like `dotenv`/`direnv` to load `.env`. On Render/Railway/Docker you set it in the dashboard (see below), which is the intended path.

## Deploy (Render — recommended, free)

1. Push this folder to a GitHub repo.
2. In the [Render dashboard](https://dashboard.render.com): **New → Web Service** → connect the repo.
3. Render reads `render.yaml`: build `npm ci && npm run build`, start `npm start`, health check `/health`.
4. In **Environment**, add secret `MODEL_API_KEY` = your key (Render prompts for it because `sync: false`).
5. Deploy. Your MCP endpoint will be:

```
https://<your-service>.onrender.com/mcp
```

Note: Render's free tier sleeps after inactivity, so the first ChatGPT call after a pause can take ~30–60 s to wake the service. That is normal on the free plan.

### Railway (alternative)

1. Create a project at [railway.app](https://railway.app), connect the repo (or deploy the `Dockerfile`).
2. Add variable `MODEL_API_KEY` in **Variables**.
3. Railway assigns a public domain — your endpoint is `https://<your-domain>/mcp`.

### Docker (any VPS)

```bash
docker build -t meta-muse-mcp-server .
docker run -d --name muse-mcp -e MODEL_API_KEY=LLM_... -p 3000:3000 meta-muse-mcp-server
```

### Cloudflare Workers — not suitable for this server

This project is intentionally **not** built for Cloudflare Workers, and there is no `wrangler.toml`:

- The MCP Streamable HTTP transport keeps per-session state in server memory and serves long-lived SSE streams. Workers are stateless isolates with no long-lived connections and strict CPU-time limits — the Express + `StreamableHTTPServerTransport` pattern does not run there.
- Cloudflare does offer Workers-based remote MCP, but it is a different architecture (Durable Objects / their Agents SDK), not a port of this code.
- Use **Render** (free) or **Railway** instead — both run plain Node.js and fit this server exactly.

## Connect it to ChatGPT

Verified against OpenAI's help pages ("Connecting custom MCP servers in ChatGPT", Nov–Dec 2026). Two honest limits first:

- **You must do this in a browser, not the ChatGPT iPhone app.** The option does not exist in the mobile apps. On your iPhone, open **Safari** (or Chrome) → `chatgpt.com` and do the steps there. Once added, you can use the plugin from the app.
- **Plan:** full MCP support is for **Business / Enterprise / Edu** workspaces. **Pro** can connect servers but only with read-only tools (these tools generate text, so they count as write tools — Pro may refuse them). Plus / Go / Free: OpenAI does not document support. If **Add custom MCP server** does not appear in your menu, your plan or workspace policy is the cause, not this server.

Steps (ChatGPT on the web):

1. Open **Plugins** in the left sidebar (`chatgpt.com/plugins`).
2. Tap the **+** button → **Add custom MCP server**.
3. **Name:** `Krishna Vani Muse` (anything recognisable). Description optional.
4. Under **Connection**, leave **Server URL** selected and paste your endpoint, e.g. `https://<your-service>.onrender.com/mcp`.
5. **Authentication:** choose **No authentication**. (ChatGPT cannot send a typed-in API key. Your Meta key already lives safely on the server — nothing to enter here.)
6. Read the risk warning, tick **I understand and want to continue**.
7. Tap **Create as a plugin** — ChatGPT lists the 5 discovered tools. Review them.
8. **Install** the plugin from your personal plugins.
9. In a new chat, type **@** and select the plugin, then ask e.g. *"Generate a devotional script on Gita 2.47"*.

## MCP endpoint

```
POST https://<your-host>/mcp        — JSON-RPC (initialize, tools/list, tools/call)
GET  https://<your-host>/mcp        — SSE stream for an existing session (needs mcp-session-id header)
DELETE https://<your-host>/mcp      — terminate a session
GET  https://<your-host>/health     — liveness check, no auth
```

ChatGPT speaks Streamable HTTP here (the protocol OpenAI recommends, usually at `/mcp`). Full `curl` examples for `initialize`, `tools/list`, and one `tools/call` per tool are in [examples.md](examples.md).

## Example: devotional script

Request (`tools/call` → `generate_devotional_script`):

```json
{"topic": "Bhagavad Gita 2.47 — Karmanye Vadhikaraste", "durationSeconds": 60}
```

Response (abridged — real output comes from Muse):

```
HOOK
बड़ी सेना, फिर भी डर? ... (script in Devanagari Hindi)
SHLOK
कर्मण्येवाधिकारस्ते मा फलेषु कदाचन ॥ (Bhagavad Gita 2.47)
ARTH
...
VYAKHYA
...
SEEKH
...
END QUESTION
...
---
Model: muse-spark-1.3 · Tokens: 412 in / 380 out
```

## Security

- **The API key is never in code, logs, or responses.** It is read from `MODEL_API_KEY` only, sent only as an `Authorization: Bearer` header upstream, and upstream error bodies are never forwarded (only the HTTP status and a short safe message).
- **Input validation:** every tool argument is validated with Zod at the protocol layer; invalid input is rejected before any upstream call.
- **Rate limits:** 60 MCP requests/min per IP and 30 calls/min per tool per session (in-memory; tune with `RATE_LIMIT_*` env vars). Upstream 429/5xx responses are retried (max 2, exponential backoff, honours `Retry-After`); 400/401/403 are never retried.
- **No prompt storage:** user prompts are held only for the duration of one request and never written anywhere.
- **Health check** (`GET /health`) exposes no key material and makes no upstream call.
- If you later need per-user access control, add OAuth in front of `/mcp` — do not bolt an API-key header onto the MCP endpoint (ChatGPT cannot send one).

## Configuration (environment variables)

| Variable | Default | Notes |
| --- | --- | --- |
| `MODEL_API_KEY` | — (required) | Meta Model API key (`LLM_...`). Server exits if missing. |
| `META_API_BASE_URL` | `https://api.meta.ai/v1` | Override only if Meta changes it. |
| `META_MODEL` | `muse-spark-1.3` | Do not use `-contributor` variants. |
| `PORT` | `3000` | Render/Railway inject their own. |
| `HOST` | `0.0.0.0` | |
| `META_REQUEST_TIMEOUT_MS` | `60000` | Upstream timeout per attempt. |
| `META_MAX_COMPLETION_TOKENS` | `4096` | Default cap per call. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | |
| `RATE_LIMIT_MAX_PER_WINDOW` | `60` | Per IP. |
| `RATE_LIMIT_TOOL_MAX_PER_WINDOW` | `30` | Per tool per session. |

## Project structure

```
meta-muse-mcp-server/
├── src/
│   ├── index.ts          Express server + Streamable HTTP transport + /health
│   ├── config.ts         Env config (MODEL_API_KEY from process.env only)
│   ├── muse-client.ts    Meta API client (timeout, 429/5xx retry, safe errors)
│   ├── rate-limit.ts     In-memory sliding-window limiter
│   └── tools.ts          The 5 tools + channel system prompts
├── test/
│   └── stub-meta-api.mjs Local Meta API stub (verifies error mapping without a real key)
├── test-mcp.sh           Local protocol test (initialize / tools/list / tools/call / limits)
├── test-stub.sh          Stub-mode end-to-end test (ok / 401 / 429 / 500)
├── examples.md           curl JSON-RPC examples for every method and tool
├── render.yaml           Render deployment (primary)
├── Dockerfile            Docker deployment (Railway / any VPS)
├── .env.example          Placeholder env (no real key)
├── package.json
└── tsconfig.json         TypeScript strict
```

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Server exits: `FATAL: MODEL_API_KEY is not set` | The variable is not in the environment. On Render/Railway set it in the dashboard; locally `export MODEL_API_KEY=...` before `npm start`. |
| ChatGPT: "Failed to fetch tools" | Wrong URL (must end in `/mcp`), service asleep on Render free tier (wait ~60 s and retry), or the deploy failed — check `GET /health` in a browser first. |
| Tool returns "authentication failed" | The key is wrong, revoked, or has no payment method. Create a fresh key at dev.meta.ai → API keys. |
| Tool returns "Could not reach the Meta API" | This server cannot reach `api.meta.ai` (network/DNS). On Render/Railway this should not happen; locally, check your connection. |
| Tool returns "Rate limit reached" | You hit the server's per-tool limit (30/min) or Meta's limit (HTTP 429). Wait a minute. |
| "Add custom MCP server" is missing in ChatGPT | Plan/workspace restriction (see "Connect it to ChatGPT" above) or you are in the mobile app — use the web app. |

## What was NOT tested (needs your key / accounts)

- **Live Muse calls** — `api.meta.ai` does not resolve from the build VM, and no real key exists yet. All upstream behaviour was verified against a local stub (see `test/stub-meta-api.mjs`): 401 mapping, 429/500 retry, and the happy path for all 5 tools. The first real call must be made after you set `MODEL_API_KEY` — run `tools/call muse_chat` once and check the reply before using it in ChatGPT.
- **Remote deployment** — no cloud account was used; Render/Railway steps are documented, not executed.
- **End-to-end ChatGPT connector** — needs your deployed URL + your ChatGPT plan (Business/Enterprise/Edu for full use).

## License

MIT — see `package.json`. You own the prompts, scripts, and content the tools generate.
