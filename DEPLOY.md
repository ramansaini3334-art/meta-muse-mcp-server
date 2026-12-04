# Deploy — Meta Muse MCP Server

Deploy the server to a public HTTPS URL, then connect ChatGPT and/or Claude
to it. Nothing here deploys anything by itself — every step below is done by
you in a dashboard. **Do not paste your Meta API key in any chat.**

## 0. What you need before you start

| Item | Status / where to get it |
| --- | --- |
| This project as a GitHub repo | Push this folder to a repo (private is fine). Render and Railway both deploy from a repo. |
| A Meta API key (`MODEL_API_KEY`) | Create at **https://dev.meta.ai** → Model API dashboard → API keys → Create API key. Keys start with `LLM_` and are shown only once — copy it immediately. **You do not have a key yet.** The server will start and answer `GET /health` without a key, but every tool call will fail until the key is set. |
| A Render or Railway account | Free tier works for both (Render free sleeps after inactivity — see below). |

**Cloudflare Workers is NOT suitable for this server** — it keeps per-session
state in memory and serves long-lived SSE streams. Use Render (primary) or
Railway (alternative) only.

## 1. Deploy on Render (recommended, free)

1. Push this folder to GitHub.
2. Open the [Render dashboard](https://dashboard.render.com) → **New → Web Service** → connect the repo.
3. Render reads `render.yaml` from the repo:
   - Build command: `npm ci && npm run build`
   - Start command: `npm start`
   - Health check path: `/health`
   - Plan: `free`
   - Node version pinned to 22 via `NODE_VERSION`.
4. When Render asks for environment variables, add a **secret** (not plain text):
   - Key: `MODEL_API_KEY`
   - Value: your Meta API key (`LLM_...`).
   - Render prompts for it because `render.yaml` sets `sync: false` for this key.
   - `NODE_ENV=production` is set by `render.yaml` automatically.
5. Click **Deploy** (or **Create Web Service**). The first build takes ~2–3 minutes.
6. When it is live, Render shows a URL like:

   ```
   https://meta-muse-mcp-server.onrender.com
   ```

   Your MCP endpoint is that URL plus `/mcp`:

   ```
   https://meta-muse-mcp-server.onrender.com/mcp
   ```

**Free-tier note:** Render's free plan sleeps after ~15 minutes of inactivity.
The first call after a pause can take ~30–60 seconds while the service wakes
up. That is normal — retry once if a first call times out. If you later want
no sleeping, upgrade to Render's paid plan (from ~$7/month) — nothing in the
code needs to change.

## 2. Deploy on Railway (alternative)

1. Create a project at [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub repo** → connect the repo.
   - Railway detects the `Dockerfile` and builds from it (multi-stage, Node 22).
2. In the service's **Variables** tab, add:
   - Key: `MODEL_API_KEY`
   - Value: your Meta API key (`LLM_...`).
3. In **Settings → Networking**, generate a public domain (Railway assigns one,
   e.g. `https://meta-muse-mcp-server.up.railway.app`).
4. Railway injects `PORT` automatically; the server reads it. No other
   settings are needed.
5. Your MCP endpoint is:

   ```
   https://<your-railway-domain>/mcp
   ```

## 3. Verify after deploy (do this before connecting anything)

```bash
# 1. Health — must return {"status":"ok", ...} (no key needed for this one)
curl https://<your-service>/health

# 2. Service info
curl https://<your-service>/

# 3. MCP tools/list — proves the MCP endpoint answers.
#    Replace <your-service> with your real host.
curl -s -X POST https://<your-service>/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1.0"}}}'
```

The initialize response contains a `mcp-session-id` header. Use it for the
next call:

```bash
curl -s -X POST https://<your-service>/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: <session-id-from-above>" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

You must see all **5 tools**: `muse_chat`, `generate_devotional_script`,
`generate_youtube_metadata`, `generate_video_prompt`, `generate_content_ideas`.

Then test one real call (needs the key set — this is the first true live-Muse
check):

```bash
curl -s -X POST https://<your-service>/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: <session-id>" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"muse_chat","arguments":{"prompt":"Say hello in one word."}}}'
```

If the reply is an error about authentication, the key is wrong, revoked, or
has no payment method — create a fresh key at dev.meta.ai. If it says the
Meta API cannot be reached, the host cannot resolve `api.meta.ai` (should not
happen on Render/Railway).

## 4. Connect it to ChatGPT

Do this in a **browser** (chatgpt.com), not the iPhone app — the option does
not exist in the mobile apps. Once added, you can use it from the app.

1. Open **Plugins** in the left sidebar (`chatgpt.com/plugins`).
2. Tap **+** → **Add custom MCP server**.
3. **Name:** `Krishna Vani Muse` (anything recognisable).
4. **Server URL:** paste your endpoint, e.g.
   `https://<your-service>.onrender.com/mcp`.
5. **Authentication:** choose **No authentication**. (ChatGPT cannot send a
   typed-in API key. Your Meta key already lives safely on the server.)
6. Read the risk warning, tick **I understand and want to continue**.
7. Tap **Create as a plugin** — ChatGPT lists the 5 tools. **Install** it.
8. In a new chat, type **@**, select the plugin, and ask e.g.
   *"Generate a devotional script on Gita 2.47"*.

**Plan limits (OpenAI's help pages, Nov–Dec 2026) — check before you pay:**

| ChatGPT plan | Custom MCP server? |
| --- | --- |
| Free / Go | **No** — the "Add custom MCP server" option does not appear at all. |
| Plus ($20/mo) | Not documented either way — the pricing page lists Developer mode (beta), the help article never names Plus. If the option appears, try it; do not plan on it. |
| Pro (from $100/mo) | Yes, but **read/fetch tools only**. These 5 tools generate text, so they count as write tools — Pro may refuse them. |
| Business ($25/user/mo) / Enterprise / Edu | **Full MCP** — read and write tools. This is the plan these tools need. |

If "Add custom MCP server" is missing from your menu, your plan is the cause,
not this server.

## 5. Connect it to Claude via Composio (so Claude can call Muse's tools)

Your Claude already has the **Composio** connector connected (YouTube +
Instagram go through it). This route puts Muse's 5 tools **inside that same
Composio connection** — you do **not** need a second custom connector in
Claude (Claude Free allows only 1 custom connector, and Composio already
uses it).

How it works (Composio docs, "Custom MCP", Dec 2026): you register your
deployed server as a **Custom MCP** toolkit in Composio. Composio gives it a
`CUSTOM_*` slug and proxies tool calls to your server. Claude then finds the
tools through the Composio connector it already has.

**Requirements:** the server must be live at a **public HTTPS URL** (Step 1 or
2 above) — Composio does not host your server, and local/STDIO servers are
not supported. Use the final endpoint URL with no redirects, and never put a
key in the URL.

Steps (do this after deploy, in the Composio dashboard):

1. Open the **Composio dashboard** → your project → **Toolkits** page →
   add a **custom MCP server**.
2. Give it a recognizable name, e.g. `Muse MCP`.
3. **MCP URL:** paste your endpoint, e.g.
   `https://<your-service>.onrender.com/mcp`.
4. **Authentication:** choose **No auth** — this server takes no credentials
   on `/mcp` (the Meta key stays on the server itself).
5. Leave the toolkit **shared** (available to every user in the project). Do
   **not** scope it to one user: private (user-scoped) toolkits need a
   Composio Pro plan and return `403` on the free plan.
6. Composio reads the server's MCP metadata and creates the toolkit with a
   slug like `CUSTOM_META_MUSE_MCP_SERVER`. **Save that slug** — you need it
   to sync, update, or delete the toolkit later.
7. No-auth servers **sync their tools automatically** at registration. Check
   the toolkit page shows all 5 tools (`muse_chat`,
   `generate_devotional_script`, `generate_youtube_metadata`,
   `generate_video_prompt`, `generate_content_ideas`).
8. In Claude, start a **new chat**, turn the **Composio connector ON** (the
   `+` menu), and ask Claude to use the Muse tools — e.g. *"List the tools
   in the Muse MCP toolkit"* or *"Generate a devotional script on Gita 2.47
   using the Muse tools"*. Claude finds Composio tools with
   `COMPOSIO_SEARCH_TOOLS`; if a tool does not show up in search, ask Claude
   to list the toolkit's tools directly (`COMPOSIO_GET_TOOL_SCHEMAS`).

**Things to know:**

- Custom MCP is **experimental** in Composio — its setup flow and API may
  change. If a step above looks different in the dashboard, follow the
  dashboard; the idea is the same (register public URL → No auth → shared
  toolkit → sync).
- **Re-sync after any tool change:** if you later change the server's tools,
  run **Sync** from the toolkit's page in Composio, or Claude keeps calling
  the old tool list.
- The URL, auth mode, and sharing cannot be changed later — to change them,
  delete the toolkit and register it again.
- At most 500 tools per toolkit (this server has 5).
- The actual Composio connection happens in Composio/Claude after deploy —
  **nothing is connected yet** and this document does not connect anything.

## 6. Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Render build fails on `npm ci` | `package-lock.json` missing from the repo — it is in this folder, make sure it is committed. |
| Server exits: `FATAL: MODEL_API_KEY is not set` | The variable is not set in the dashboard. On Render it is under **Environment**; on Railway under **Variables**. Redeploy after adding it. |
| `GET /health` works but tool calls fail with auth errors | Key wrong / revoked / no payment method on the Meta account. Create a fresh key at dev.meta.ai. |
| Tool returns "Could not reach the Meta API" | The host cannot reach `api.meta.ai`. Should not happen on Render/Railway. |
| ChatGPT: "Failed to fetch tools" | Wrong URL (must end in `/mcp`), Render free tier asleep (wait ~60 s and retry), or the deploy failed — check `GET /health` in a browser first. |
| "Add custom MCP server" missing in ChatGPT | Plan restriction (see Section 4) or you are in the mobile app — use the web app. |
| Claude (Composio) does not see the Muse tools | Toolkit not synced (run **Sync** in Composio), or the toolkit was registered as private on a free plan (re-register as shared). Check the toolkit page lists all 5 tools first. |

## 7. What was NOT tested here

- **Live Muse calls** — `api.meta.ai` does not resolve from the build VM and
  no real key exists yet. Upstream behaviour was verified only against the
  local stub (`test/stub-meta-api.mjs`): 401 mapping, 429/500 retry, and the
  happy path for all 5 tools. Run the `muse_chat` check in Section 3 after
  deploy — it is the first true live call.
- **Remote deployment** — no cloud account was used; the steps above are
  documented, not executed.
- **End-to-end ChatGPT / Composio connections** — need your deployed URL, your
  Meta key, and your ChatGPT/Composio plans.
