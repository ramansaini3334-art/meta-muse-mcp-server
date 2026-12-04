#!/usr/bin/env bash
# MCP protocol test script for meta-muse-mcp-server (local, dummy key).
# Writes all raw responses under ./test-out/ for inspection.
set -u
BASE="http://127.0.0.1:3100"
OUT="./test-out"
mkdir -p "$OUT"

echo "== 1. initialize =="
curl -s -i -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0"}}}' \
  -D "$OUT/init-headers.txt" -o "$OUT/init-body.txt"
cat "$OUT/init-body.txt"; echo
SESSION=$(grep -i "^mcp-session-id:" "$OUT/init-headers.txt" | tr -d '\r' | awk '{print $2}')
echo "SESSION=$SESSION"

echo "== 2. notifications/initialized =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' -o "$OUT/initialized-body.txt" -w "HTTP %{http_code}\n"
cat "$OUT/initialized-body.txt"; echo

echo "== 3. tools/list =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' -o "$OUT/tools-list.txt"
python3 -c "
import json
raw = open('$OUT/tools-list.txt').read()
# The transport answers with SSE framing (event: message / data: {...});
# parse the data: line, not the raw file.
data = [l[5:] for l in raw.splitlines() if l.startswith('data:')]
d = json.loads(data[0])
tools = d['result']['tools']
print('tool count:', len(tools))
for t in tools:
    print(' -', t['name'], '| params:', list(t.get('inputSchema', {}).get('properties', {}).keys()))
"

echo "== 4. tools/call muse_chat (dummy key -> expect clean upstream auth error) =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"muse_chat","arguments":{"prompt":"Say hello in one word."}}}' -o "$OUT/call-chat.txt"
cat "$OUT/call-chat.txt"; echo

echo "== 5. tools/call with INVALID input (missing required prompt) =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"muse_chat","arguments":{}}}' -o "$OUT/call-invalid.txt"
cat "$OUT/call-invalid.txt"; echo

echo "== 6. tools/call unknown tool =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"no_such_tool","arguments":{}}}' -o "$OUT/call-unknown.txt"
cat "$OUT/call-unknown.txt"; echo

echo "== 7. per-tool rate limit: 35 rapid muse_chat calls (limit 30/min) =="
for i in $(seq 1 35); do
  curl -s -X POST "$BASE/mcp" \
    -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
    -H "Mcp-Session-Id: $SESSION" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":100$i,\"method\":\"tools/call\",\"params\":{\"name\":\"muse_chat\",\"arguments\":{\"prompt\":\"ping $i\"}}}" \
    -o "$OUT/ratelimit-$i.txt" &
done
wait
LIMITED=$(grep -l "Rate limit reached" "$OUT"/ratelimit-*.txt | wc -l)
echo "rate-limited tool responses: $LIMITED / 35"
grep -h -o "Rate limit reached[^\"]*" "$OUT"/ratelimit-*.txt | head -2

echo "== 8. session termination (DELETE /mcp) =="
curl -s -X DELETE "$BASE/mcp" -H "Mcp-Session-Id: $SESSION" -o "$OUT/delete.txt" -w "HTTP %{http_code}\n"
cat "$OUT/delete.txt"; echo
echo "== 9. call after session closed (expect 400 bad session) =="
curl -s -X POST "$BASE/mcp" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Mcp-Session-Id: $SESSION" \
  -d '{"jsonrpc":"2.0","id":9,"method":"tools/list","params":{}}' -o "$OUT/after-close.txt" -w "HTTP %{http_code}\n"
cat "$OUT/after-close.txt"; echo
echo "DONE"
