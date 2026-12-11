// 시연 영상용 로컬 채팅 화면. 배포한 Agent 엔드포인트를 부르고, API 키는 이 프로세스 환경 변수에만 둔다.
import http from 'node:http';
import fs from 'node:fs';
const PORT = Number(process.env.PORT || 8830);
const ENDPOINT = process.env.AGENT_ENDPOINT;
const KEY = process.env.AGENT_API_KEY;
const STATIC = { '/': ['chat.html', 'text/html; charset=utf-8'], '/PretendardVariable.woff2': ['../docs/deck/PretendardVariable.woff2', 'font/woff2'], '/D2Coding.woff2': ['../docs/deck/D2Coding.woff2', 'font/woff2'], '/D2CodingBold.woff2': ['../docs/deck/D2CodingBold.woff2', 'font/woff2'], '/drive.js': ['drive.js', 'text/javascript'], '/samples/balance-1.png': ['../samples/balance-1.png', 'image/png'], '/samples/balance-2.png': ['../samples/balance-2.png', 'image/png'] };
http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    const hit = STATIC[req.url.split('?')[0]];
    if (!hit) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': hit[1] }); return res.end(fs.readFileSync(new URL('./' + hit[0], import.meta.url)));
  }
  if (req.method !== 'POST' || req.url !== '/ask') { res.writeHead(404); return res.end(); }
  let raw = ''; for await (const c of req) raw += c;
  const { text, files, session_id } = JSON.parse(raw);
  const body = { input_value: text, input_type: 'chat', output_type: 'chat', ...(session_id ? { session_id } : {}), ...(files?.length ? { files } : {}) };
  const t0 = Date.now();
  const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  const answer = j?.outputs?.[0]?.outputs?.[0]?.results?.message?.text ?? JSON.stringify(j).slice(0, 500);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ answer, session_id: j.session_id || r.headers.get('x-session-id') || session_id, status: r.status, ms: Date.now() - t0 }));
}).listen(PORT, '0.0.0.0', () => console.log(`demo on :${PORT}`));
