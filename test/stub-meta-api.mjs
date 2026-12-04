/**
 * Local stub of the Meta Model API, used ONLY to verify this server's
 * upstream error mapping, retry behaviour, and happy-path handling WITHOUT
 * a real MODEL_API_KEY (api.meta.ai is not reachable from this VM).
 *
 * Modes (env STUB_MODE): ok | 401 | 429 | 500
 *  - ok:  always returns a canned OpenAI-shape chat completion.
 *  - 401: always returns 401 (invalid key) -> server must map to the clean
 *          "authentication failed" message.
 *  - 429: first 2 calls return 429 (Retry-After: 1), then 200 -> proves retry.
 *  - 500: first 2 calls return 500, then 200 -> proves retry on 5xx.
 *
 * The stub records ONLY booleans about the Authorization header (present?
 * equals the expected dummy key?) in stub-status.json — never the key value.
 *
 * Run:  STUB_MODE=ok EXPECTED_KEY=DUMMY_KEY_FOR_LOCAL_TEST_12345 node test/stub-meta-api.mjs
 */
import http from "node:http";
import fs from "node:fs";

const PORT = 3999;
const MODE = process.env.STUB_MODE ?? "ok";
const EXPECTED_KEY = process.env.EXPECTED_KEY ?? "";
const STATUS_FILE = new URL("./stub-status.json", import.meta.url).pathname;

let calls = 0;
let authPresent = 0;
let authCorrect = 0;

function writeStatus() {
  fs.writeFileSync(
    STATUS_FILE,
    JSON.stringify({ mode: MODE, calls, authPresent, authCorrect }, null, 2),
  );
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    calls++;
    const auth = req.headers.authorization ?? "";
    if (auth.startsWith("Bearer ")) authPresent++;
    if (auth === `Bearer ${EXPECTED_KEY}`) authCorrect++;
    writeStatus();

    const okPayload = {
      id: "chatcmpl-stub",
      object: "chat.completion",
      created: 1730000000,
      model: "muse-spark-1.3",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content:
              "Jai Shri Krishna! Yeh stub jawab hai — Meta API se asli uttar abhi test nahi hua, kyunki asli key nahi hai.",
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    };

    const send = (status, payload, extraHeaders = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
      res.end(JSON.stringify(payload));
    };

    if (MODE === "401") {
      send(401, { error: { message: "Incorrect API key provided.", type: "invalid_request_error" } });
    } else if (MODE === "429") {
      if (calls <= 2) send(429, { error: { message: "Rate limit exceeded." } }, { "Retry-After": "1" });
      else send(200, okPayload);
    } else if (MODE === "500") {
      if (calls <= 2) send(500, { error: { message: "Internal server error." } });
      else send(200, okPayload);
    } else {
      send(200, okPayload);
    }
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[stub] Meta API stub listening on 127.0.0.1:${PORT} mode=${MODE}`);
  writeStatus();
});
