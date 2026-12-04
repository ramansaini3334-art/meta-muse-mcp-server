#!/usr/bin/env bash
# Run one stub-mode end-to-end check.
# Usage: ./test-stub.sh <ok|401|429|500> [all-tools]
# Starts the stub + MCP server (base URL pointed at the stub), runs
# initialize + tools/call, prints the tool result text, then stops both.
set -u
MODE="${1:-ok}"
ALL="${2:-}"
cd "$(dirname "$0")"

pkill -f "node dist/index.js" 2>/dev/null
pkill -f "stub-meta-api.mjs" 2>/dev/null
sleep 1

STUB_MODE="$MODE" EXPECTED_KEY=DUMMY_KEY_FOR_LOCAL_TEST_12345 nohup node test/stub-meta-api.mjs > test-stub.log 2>&1 &
sleep 1
MODEL_API_KEY=DUMMY_KEY_FOR_LOCAL_TEST_12345 META_API_BASE_URL=http://127.0.0.1:3999/v1 PORT=3100 nohup node dist/index.js > test-server.log 2>&1 &
sleep 2

BASE="http://127.0.0.1:3100"
HDRS=$(mktemp)
BODY=$(mktemp)
curl -s -X POST "$BASE/mcp" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"stub-test","version":"1.0"}}}' \
  -D "$HDRS" -o "$BODY" >/dev/null
SESSION=$(grep -i "^mcp-session-id:" "$HDRS" | tr -d '\r' | awk '{print $2}')

call_tool() {
  local name="$1" args="$2"
  local out
  out=$(curl -s -X POST "$BASE/mcp" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
    -H "Mcp-Session-Id: $SESSION" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$name\",\"arguments\":$args}}")
  echo "$out" | python3 -c "
import sys, json
raw = sys.stdin.read()
data = [l[5:] for l in raw.splitlines() if l.startswith('data:')]
d = json.loads(data[0]) if data else {}
r = d.get('result', {})
print('isError:', r.get('isError', False))
for c in r.get('content', []):
    print(c.get('text', '')[:600])
"
}

echo "===== MODE=$MODE muse_chat ====="
call_tool muse_chat '{"prompt":"Say hello in one word."}'

if [ "$ALL" = "all-tools" ]; then
  echo "===== generate_devotional_script ====="
  call_tool generate_devotional_script '{"topic":"Bhagavad Gita 2.47 — Karmanye Vadhikaraste","durationSeconds":60}'
  echo "===== generate_youtube_metadata ====="
  call_tool generate_youtube_metadata '{"topic":"Duryodhan ki badi sena phir bhi darr kyun gaya — Gita Adhyay 1 Shlok 10","titleCount":3}'
  echo "===== generate_video_prompt ====="
  call_tool generate_video_prompt '{"scene":"Krishna on the chariot giving the Gita updesh to Arjun at dawn on Kurukshetra","characters":"Krishna — young, blue, gold crown with peacock feather, yellow Pitambar; Arjun — warrior prince with bow"}'
  echo "===== generate_content_ideas ====="
  call_tool generate_content_ideas '{"count":3}'
fi

echo "===== stub status ====="
cat test/stub-status.json; echo
pkill -f "node dist/index.js" 2>/dev/null
pkill -f "stub-meta-api.mjs" 2>/dev/null
rm -f "$HDRS" "$BODY"
echo "STOPPED"
