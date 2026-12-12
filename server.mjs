// 직장인 자산관리 비서 MCP 서버. Streamable HTTP(JSON 응답, 무상태)로 도구를 내준다.
// 보유 종목은 이용자가 대화에서 알려 준 값을 받아 계산하고, 시세·뉴스·일정·투자자 분위기는 엑셀코스피 공개 데이터를 읽는다.
import http from 'node:http';
import zlib from 'node:zlib';

const PORT = Number(process.env.MCP_PORT || 8000);
const ORIGIN = process.env.EXK_ORIGIN || 'https://excelkospi.ai';
// 한 장 리포트 화면(정적 페이지). 계산한 숫자는 주소의 # 뒤에 담아 넘기므로 어느 서버에도 저장되지 않는다.
const REPORT_BASE = process.env.REPORT_BASE || 'https://excelkospi.github.io/asset-manager-mcp/report/';
const UA = 'asset-manager-mcp/1.0';
const SERVER_INFO = { name: 'asset-manager', version: '1.0.0' };

// ---------- 엑셀코스피 공개 데이터 ----------

async function getJson(path, timeout = 8000) {
  const res = await fetch(`${ORIGIN}${path}`, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// 엑셀코스피 공개 MCP 도구 하나를 불러 글만 돌려준다. 그림 주소 블록은 버린다.
async function exkTool(name, args = {}) {
  const res = await fetch(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await res.text();
  const body = JSON.parse(raw.slice(raw.indexOf('{')));
  const blocks = body?.result?.content || [];
  const text = blocks.filter((b) => b.type === 'text' && !b.text.trim().startsWith('{"image_url"')).map((b) => b.text).join('\n').trim();
  if (!text) throw new Error(body?.error?.message || 'empty');
  return text;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[\s·.,()'"-]/g, '');

const NICKNAMES = {
  삼전: 'KR:005930', 삼성: 'KR:005930', 삼우: 'KR:005935', 하닉: 'KR:000660', 하이닉스: 'KR:000660', 닉스: 'KR:000660',
  엘전: 'KR:066570', 현차: 'KR:005380', 카카오: 'KR:035720', 네이버: 'KR:035420', 셀트: 'KR:068270',
  엔비: 'US:NVDA', 테슬: 'US:TSLA', 애플: 'US:AAPL', 마소: 'US:MSFT', 구글: 'US:GOOGL', 아마존: 'US:AMZN', 메타: 'US:META', 팔란: 'US:PLTR',
  비트: 'COIN:BTC', 비코: 'COIN:BTC', 비트코인: 'COIN:BTC', 이더: 'COIN:ETH', 이더리움: 'COIN:ETH', 리플: 'COIN:XRP', 솔라나: 'COIN:SOL', 솔: 'COIN:SOL', 도지: 'COIN:DOGE', 도지코인: 'COIN:DOGE',
};

let indexPromise = null;
function loadIndex() {
  if (!indexPromise) {
    indexPromise = Promise.all(['kr', 'us', 'coin'].map((m) => getJson(`/data/${m}-stocks.json`, 15000))).then(([kr, us, coin]) => {
      const sectors = kr.sectorNames || {};
      const entries = [];
      for (const r of kr.items || []) {
        const sector = sectors[`${r[2]}:${r[3]}`] || (r[5] ? 'ETF·기타' : '기타');
        entries.push({ market: 'KR', code: String(r[0]), name: String(r[1]), board: r[2], sector, rank: Number(r[4]) || 99, aliases: Array.isArray(r[6]) ? r[6] : [] });
      }
      for (const r of us.items || []) entries.push({ market: 'US', code: String(r[0]), name: /[가-힣]/.test(String(r[1])) || String(r[1]).length <= 12 ? String(r[1]) : String(r[0]), ename: r[2] || '', board: r[3], sector: '미국 주식', rank: 50, aliases: Array.isArray(r[5]) ? r[5] : [] });
      for (const r of coin.items || []) entries.push({ market: 'COIN', code: String(r[0]), name: String(r[1]), board: 'COIN', sector: '코인', rank: 60, aliases: [] });
      const bySymbol = new Map(entries.map((e) => [`${e.market}:${e.code}`, e]));
      const byKey = new Map();
      const add = (k, e) => { const n = norm(k); if (n && !byKey.has(n)) byKey.set(n, e); };
      for (const e of entries) add(e.name, e);
      for (const e of entries) {
        add(e.code, e);
        for (const a of e.aliases) add(a, e);
        if (e.ename) add(e.ename.replace(/,?\s*(inc|corp|corporation|ltd|plc|holdings?|company|co)\.?$/i, ''), e);
      }
      return { entries, bySymbol, byKey };
    });
    indexPromise.catch(() => { indexPromise = null; });
  }
  return indexPromise;
}

async function findStock(input) {
  const index = await loadIndex();
  const raw = String(input || '').trim();
  if (!raw) return { entry: null, candidates: [] };
  const upper = raw.toUpperCase();
  if (index.bySymbol.has(upper)) return { entry: index.bySymbol.get(upper), candidates: [] };
  const key = norm(raw);
  const nick = NICKNAMES[key];
  if (nick && index.bySymbol.has(nick)) return { entry: index.bySymbol.get(nick), candidates: [] };
  if (index.byKey.has(key)) return { entry: index.byKey.get(key), candidates: [] };
  if (key.length < 2) return { entry: null, candidates: [] };
  const hits = index.entries
    .filter((e) => norm(e.name).includes(key) || (e.ename && norm(e.ename).startsWith(key)))
    .sort((a, b) => a.rank - b.rank || a.name.length - b.name.length)
    .slice(0, 4);
  return { entry: null, candidates: hits };
}

async function quoteOf(e) {
  const path = e.market === 'COIN'
    ? `/api/quote?code=KRW-${encodeURIComponent(e.code)}&market=COIN&coinSource=upbit`
    : `/api/quote?code=${encodeURIComponent(e.code)}&market=${e.market}`;
  try {
    const q = await getJson(path);
    return q?.ok && Number.isFinite(Number(q.price)) ? { price: Number(q.price), changePct: Number.isFinite(Number(q.changePct)) ? Number(q.changePct) : null } : null;
  } catch { return null; }
}

async function usdKrw() {
  try {
    const q = await getJson('/api/quote?code=USDKRW&market=FX');
    return q?.ok && Number(q.price) > 0 ? Number(q.price) : null;
  } catch { return null; }
}

// ---------- 계산과 글 ----------

const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const man = (n) => (Math.abs(n) >= 1e8 ? `${(n / 1e8).toFixed(2)}억 원` : Math.abs(n) >= 1e4 ? `${Math.round(n / 1e4).toLocaleString('ko-KR')}만 원` : won(n));
const pct = (n, d = 1) => `${n >= 0 ? '+' : ''}${n.toFixed(d)}%`;
const share = (n) => `${(n * 100).toFixed(1)}%`;
const MARKET_LABEL = { KR: '국내 주식', US: '미국 주식', COIN: '코인', CASH: '현금' };

// 보유 목록을 종목별로 찾아 시세를 붙인다. 같은 종목은 합친다.
async function valueHoldings(holdings) {
  const unresolved = [];
  const merged = new Map();
  for (const h of holdings) {
    const qty = Number(h?.qty);
    if (!(qty > 0)) { unresolved.push({ input: String(h?.stock || ''), reason: '수량이 없어요' }); continue; }
    const { entry, candidates } = await findStock(h.stock);
    if (!entry) { unresolved.push({ input: String(h.stock), reason: candidates.length ? `혹시 ${candidates.map((c) => c.name).join(', ')} 중 하나인가요?` : '종목을 찾지 못했어요' }); continue; }
    const key = `${entry.market}:${entry.code}`;
    const cur = merged.get(key) || { entry, qty: 0, cost: 0, costQty: 0 };
    cur.qty += qty;
    const avg = Number(h.avg_price);
    if (avg > 0) { cur.cost += avg * qty; cur.costQty += qty; }
    merged.set(key, cur);
  }
  const list = [...merged.values()];
  const needFx = list.some((h) => h.entry.market === 'US');
  const [fx, quotes] = await Promise.all([needFx ? usdKrw() : null, Promise.all(list.map((h) => quoteOf(h.entry)))]);
  const rows = [];
  list.forEach((h, i) => {
    const q = quotes[i];
    if (!q) { unresolved.push({ input: h.entry.name, reason: '지금 시세를 받지 못했어요' }); return; }
    const rate = h.entry.market === 'US' ? fx : 1;
    if (!rate) { unresolved.push({ input: h.entry.name, reason: '환율을 받지 못해 원화로 바꾸지 못했어요' }); return; }
    const avg = h.costQty ? h.cost / h.costQty : null;
    rows.push({
      ...h.entry, qty: h.qty, avg, price: q.price, changePct: q.changePct,
      valueKrw: q.price * h.qty * rate,
      dayPnlKrw: q.changePct == null ? null : q.price * h.qty * rate * (q.changePct / (100 + q.changePct)),
      returnPct: avg ? (q.price / avg - 1) * 100 : null,
    });
  });
  rows.sort((a, b) => b.valueKrw - a.valueKrw);
  return { rows, unresolved, fx };
}

function groupShare(rows, total, keyOf) {
  const m = new Map();
  for (const r of rows) m.set(keyOf(r), (m.get(keyOf(r)) || 0) + r.valueKrw);
  return [...m.entries()].map(([k, v]) => ({ key: k, value: v, w: v / total })).sort((a, b) => b.value - a.value);
}

const MAX_SINGLE = 0.3;
const MAX_TOP3 = 0.7;
const MAX_SECTOR = 0.5;

const BAR = 20;
const bar = (w) => { const n = Math.max(0, Math.min(BAR, Math.round(w * BAR))); return '█'.repeat(n) + '░'.repeat(BAR - n); };
const pad = (s, n) => { const t = String(s); const w = [...t].reduce((a, c) => a + (/[ᄀ-￿]/.test(c) ? 2 : 1), 0); return t + ' '.repeat(Math.max(0, n - w)); };
const cut = (s, n) => { let out = ''; let w = 0; for (const c of String(s)) { const cw = /[ᄀ-￿]/.test(c) ? 2 : 1; if (w + cw > n) return `${out}…`; out += c; w += cw; } return out; };
const chartLines = (items) => items.map((g) => `${pad(cut(g.label, 14), 15)}${bar(g.w)} ${share(g.w)}`);

// 모델이 목록을 글로 넘기거나 "300주"처럼 단위를 붙여도 받는다.
const toNum = (v) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.]/g, '')));
function asList(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } }
  return Array.isArray(v) ? v.map((h) => ({ stock: h?.stock ?? h?.name, qty: toNum(h?.qty), avg_price: h?.avg_price == null || h?.avg_price === '' ? undefined : toNum(h.avg_price) })) : [];
}

async function priced(holdingsIn, cashIn) {
  const holdings = asList(holdingsIn);
  if (!Array.isArray(holdings) || !holdings.length) return { error: '등록된 자산이 없어요. 증권사 앱 잔고 화면을 캡처해 올려 주시거나, 엑셀코스피 회원이면 「엑셀코스피 자산 불러와 줘」라고 말해 주세요.' };
  const { rows, unresolved, fx } = await valueHoldings(holdings.slice(0, 40));
  const cash = Math.max(0, toNum(cashIn) || 0);
  if (!rows.length) return { error: ['계산할 수 있는 종목이 없어요.', ...unresolved.map((u) => `- ${u.input}: ${u.reason}`)].join('\n') };
  const stockTotal = rows.reduce((s, r) => s + r.valueKrw, 0);
  return { rows, unresolved, fx, cash, stockTotal, total: stockTotal + cash };
}

function unresolvedLines(unresolved) {
  return unresolved.length ? ['', '[계산에서 뺀 종목]', ...unresolved.map((u) => `- ${u.input}: ${u.reason}`)] : [];
}

async function checkPortfolio({ holdings, cash_krw: cashIn, max_single_pct: maxIn }) {
  const p = await priced(holdings, cashIn);
  if (p.error) return p.error;
  const { rows, unresolved, fx, cash, stockTotal, total } = p;
  const maxSingle = Number(maxIn) > 0 && Number(maxIn) < 100 ? Number(maxIn) / 100 : MAX_SINGLE;
  const out = [];
  const dayPnl = rows.reduce((s, r) => s + (r.dayPnlKrw || 0), 0);
  const costed = rows.filter((r) => r.avg);
  const costKrw = costed.reduce((s, r) => s + r.valueKrw / (1 + r.returnPct / 100), 0);
  const gain = costed.reduce((s, r) => s + r.valueKrw, 0) - costKrw;
  out.push(`[총자산] ${man(total)} (주식·코인 ${man(stockTotal)}${cash ? `, 현금 ${man(cash)}` : ''})`);
  out.push(`[오늘 손익] ${dayPnl >= 0 ? '+' : '-'}${man(Math.abs(dayPnl))} (${pct(stockTotal - dayPnl > 0 ? (dayPnl / (stockTotal - dayPnl)) * 100 : 0, 2)})`);
  if (costed.length) out.push(`[누적 손익] ${gain >= 0 ? '+' : '-'}${man(Math.abs(gain))} (${pct(costKrw ? (gain / costKrw) * 100 : 0)}, 평단을 알려 준 ${costed.length}종목 기준)`);
  if (fx && rows.some((r) => r.market === 'US')) out.push(`[적용 환율] 1달러 ${fx.toLocaleString('ko-KR')}원`);

  const bench = (await Promise.all([['코스피', 'KOSPI', 'KR'], ['나스닥', '^IXIC', 'US'], ['S&P500', '^GSPC', 'US']].map(async ([label, code, market]) => {
    try { const q = await getJson(`/api/quote?code=${encodeURIComponent(code)}&market=${market}`); return Number.isFinite(Number(q?.changePct)) ? [label, Number(q.changePct)] : null; } catch { return null; }
  }))).filter(Boolean);
  const mine = stockTotal - dayPnl > 0 ? (dayPnl / (stockTotal - dayPnl)) * 100 : 0;
  if (bench.length) out.push(`[오늘 벤치마크] 내 주식·코인 ${pct(mine, 2)} · ${bench.map(([label, c]) => `${label} ${pct(c, 2)}`).join(' · ')}`);
  const reportAt = out.length;
  const markets = groupShare([...rows, ...(cash ? [{ market: 'CASH', valueKrw: cash }] : [])], total, (r) => MARKET_LABEL[r.market]);
  const sectors = groupShare(rows, total, (r) => r.sector);
  out.push('', '[자산 비중]', ...chartLines(rows.slice(0, 10).map((r) => ({ label: r.name, w: r.valueKrw / total }))));
  if (rows.length > 10) out.push(`${pad('외 ' + (rows.length - 10) + '종목', 15)}${bar(rows.slice(10).reduce((s, r) => s + r.valueKrw, 0) / total)} ${share(rows.slice(10).reduce((s, r) => s + r.valueKrw, 0) / total)}`);
  if (cash) out.push(`${pad('현금', 15)}${bar(cash / total)} ${share(cash / total)}`);
  out.push('', '[자산 배분]', ...chartLines(markets.map((g) => ({ label: g.key, w: g.w }))));
  out.push('', '[업종]', ...chartLines(sectors.slice(0, 8).map((g) => ({ label: g.key, w: g.w }))));

  out.push('', '[보유 종목] 평가금액 큰 순');
  rows.forEach((r, i) => {
    const unit = r.market === 'US' ? `$${r.price.toLocaleString('en-US')}` : won(r.price);
    const qty = `${r.qty.toLocaleString('ko-KR', { maximumFractionDigits: 6 })}${r.market === 'COIN' ? '개' : '주'}`;
    const parts = [`${i + 1}. ${r.name}`, qty, man(r.valueKrw), `현재가 ${unit}`];
    if (r.changePct != null) parts.push(`오늘 ${pct(r.changePct, 2)}`);
    if (r.returnPct != null) parts.push(`수익률 ${pct(r.returnPct)}`);
    out.push(parts.join(' · '));
  });

  const movers = rows.filter((r) => r.changePct != null).sort((a, b) => b.changePct - a.changePct);
  if (movers.length) out.push('', '[오늘 히트맵] 등락률 순', movers.map((r) => `${r.changePct > 0 ? '▲' : r.changePct < 0 ? '▼' : '-'}${r.name} ${pct(r.changePct, 2)}`).join('  '));
  if (costed.length) {
    const rank = [...costed].sort((a, b) => b.returnPct - a.returnPct);
    out.push('', '[손익 랭킹] 수익률 순');
    rank.forEach((r, i) => {
      const g = r.valueKrw - r.valueKrw / (1 + r.returnPct / 100);
      out.push(`${i + 1}. ${r.name} ${pct(r.returnPct)} (${g >= 0 ? '+' : '-'}${man(Math.abs(g))})`);
    });
  }

  const flags = [];
  const heavy = rows.filter((r) => r.valueKrw / total > maxSingle);
  heavy.forEach((r) => flags.push({ kind: 'single', text: `한 종목 쏠림: ${r.name} ${share(r.valueKrw / total)} (기준 ${share(maxSingle)})` }));
  const top3 = rows.slice(0, 3).reduce((s, r) => s + r.valueKrw, 0) / total;
  if (rows.length > 3 && top3 > MAX_TOP3) flags.push({ kind: 'top3', text: `상위 3종목 합계 ${share(top3)} (기준 ${share(MAX_TOP3)})` });
  if (sectors[0] && sectors[0].w > MAX_SECTOR && sectors[0].key !== '미국 주식') flags.push({ kind: 'sector', text: `업종 쏠림: ${sectors[0].key} ${share(sectors[0].w)} (기준 ${share(MAX_SECTOR)})` });
  const coin = markets.find((g) => g.key === '코인');
  if (coin && coin.w > 0.2) flags.push({ kind: 'coin', text: `코인 비중 ${share(coin.w)} (기준 20.0%)` });
  const hhi = rows.reduce((s, r) => s + (r.valueKrw / total) ** 2, 0);
  out.push('', `[분산 정도] 실질 종목 수 ${(1 / hhi).toFixed(1)}개 (보유 ${rows.length}종목. 비중이 고를수록 보유 수에 가까워요)`);
  out.push(flags.length ? `[쏠림 진단] ${flags.length}건` : '[쏠림 진단] 기준을 넘는 쏠림이 없어요');
  flags.forEach((f) => out.push(`- ${f.text}`));
  const fixAt = out.length;
  if (flags.length) {
    out.push('', '[비중을 맞추는 방법] 매수·매도 권유가 아니라 기준에 맞출 때 필요한 금액이에요');
    heavy.forEach((r) => {
      const over = r.valueKrw - maxSingle * total;
      const unitKrw = r.valueKrw / r.qty;
      out.push(`- 줄이기: ${r.name} 약 ${man(over)}어치(${r.market === 'COIN' ? `${(over / unitKrw).toFixed(4)}개` : `${Math.ceil(over / unitKrw).toLocaleString('ko-KR')}주`})를 줄이면 ${share(maxSingle)}가 돼요`);
    });
    if (heavy.length) {
      const top = heavy[0];
      out.push(`- 채우기: 팔지 않고 다른 자산을 ${man(top.valueKrw / maxSingle - total)} 더 담으면 ${top.name} 비중이 ${share(maxSingle)}로 내려가요`);
      out.push(`- 나눠 넣기: 앞으로 넣는 돈을 ${heavy.map((r) => r.name).join('·')} 밖의 업종·자산에 넣어 천천히 맞출 수 있어요`);
    }
    if (flags.some((f) => f.kind === 'sector')) out.push(`- 업종 나누기: ${sectors[0].key} 밖의 업종이나 지수 ETF로 나누면 업종 쏠림이 줄어요`);
    if (flags.some((f) => f.kind === 'coin')) out.push('- 코인: 가격 변동이 커서 비중 상한을 따로 정해 두는 경우가 많아요');
  }
  const report = reportUrl({ at: Date.now(), cash, fx: rows.some((r) => r.market === 'US') ? fx : null, day: dayPnl, bench, maxSingle, rows });
  out.splice(reportAt, 0, `[한 장 리포트] ${report} (그래프로 정리한 자산 점검 리포트. 답에 이 주소를 그대로 붙인다)`);
  out.push(...unresolvedLines(unresolved), '', '출처: 시세 엑셀코스피 excelkospi.ai');
  return out.join('\n');
}

// 자산 점검 결과를 리포트 화면 주소로 만든다. 모델이 주소를 그대로 옮겨 적어야 하므로 원재료 숫자만 담아 짧게 하고,
// 비중·업종·쏠림·줄일 금액은 리포트 화면이 같은 기준(30/70/50/20%)으로 다시 계산한다. JSON 을 deflate 해 # 뒤에 넣는다.
function reportUrl(d) {
  const r0 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n));
  const r2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
  const data = {
    v: 1, at: Math.round(d.at / 60000), cash: r0(d.cash), fx: r2(d.fx), day: r0(d.day), max: d.maxSingle,
    bench: d.bench.map(([label, c]) => [label, r2(c)]),
    rows: d.rows.slice(0, 20).map((r) => [r.name, r.market, r.sector, r2(r.qty), r0(r.valueKrw), r2(r.changePct), r2(r.returnPct)]),
    rest: d.rows.length > 20 ? [d.rows.length - 20, r0(d.rows.slice(20).reduce((s, r) => s + r.valueKrw, 0))] : null,
  };
  return `${REPORT_BASE}#${zlib.deflateRawSync(Buffer.from(JSON.stringify(data)), { level: 9 }).toString('base64url')}`;
}

// 목표 비중에 맞추려면 종목마다 얼마를 사고팔아야 하는지. 목표에 없는 종목은 0%로 본다.
async function rebalance({ holdings, targets, cash_krw: cashIn, add_krw: addIn }) {
  const p = await priced(holdings, cashIn);
  if (p.error) return p.error;
  const { rows, unresolved, cash, total } = p;
  const add = Math.max(0, Number(addIn) || 0);
  const pool = total + add;
  const want = new Map();
  const unknown = [];
  let tlist = targets;
  if (typeof tlist === 'string') { try { tlist = JSON.parse(tlist); } catch { tlist = []; } }
  for (const t of Array.isArray(tlist) ? tlist : []) {
    const w = toNum(t?.pct) / 100;
    if (!(w >= 0)) continue;
    const label = String(t?.stock || '').trim();
    if (['현금', '예수금', 'cash'].includes(label.toLowerCase())) { want.set('CASH', w); continue; }
    const { entry } = await findStock(label).catch(() => ({ entry: null }));
    if (entry) want.set(`${entry.market}:${entry.code}`, { entry, w });
    else unknown.push(label);
  }
  if (!want.size) return '목표 비중을 알려 주세요. 예: 삼성전자 25%, 엔비디아 20%, 현금 10%';
  const sumW = [...want.values()].reduce((s, v) => s + (typeof v === 'number' ? v : v.w), 0);
  const out = [`[목표 비중 리밸런싱] 기준 금액 ${man(pool)}${add ? ` (지금 자산 ${man(total)} + 새로 넣을 돈 ${man(add)})` : ''}`];
  if (Math.abs(sumW - 1) > 0.005) out.push(`목표 합계가 ${share(sumW)}예요. 나머지 ${share(1 - sumW)}는 현금으로 계산했어요.`);
  out.push('', `${pad('종목', 15)}${pad('지금', 8)}${pad('목표', 8)}조정`);
  const keys = new Set([...rows.map((r) => `${r.market}:${r.code}`), ...[...want.keys()].filter((k) => k !== 'CASH')]);
  let buy = 0; let sell = 0;
  const quotes = new Map(rows.map((r) => [`${r.market}:${r.code}`, r]));
  for (const k of keys) {
    const r = quotes.get(k);
    const t = want.get(k);
    const name = r?.name || t?.entry?.name || k;
    const now = r ? r.valueKrw : 0;
    const goal = (t?.w || 0) * pool;
    const diff = goal - now;
    if (diff > 0) buy += diff; else sell -= diff;
    let unitText = '';
    if (r && Math.abs(diff) >= r.valueKrw / r.qty) {
      const unitKrw = r.valueKrw / r.qty;
      unitText = r.market === 'COIN' ? ` (${(Math.abs(diff) / unitKrw).toFixed(4)}개)` : ` (약 ${Math.round(Math.abs(diff) / unitKrw).toLocaleString('ko-KR')}주)`;
    }
    const act = Math.abs(diff) < pool * 0.005 ? '그대로' : `${diff > 0 ? '+' : '-'}${man(Math.abs(diff))}${unitText}`;
    out.push(`${pad(cut(name, 14), 15)}${pad(share(now / pool), 8)}${pad(share(t?.w || 0), 8)}${act}`);
  }
  const cashGoal = (typeof want.get('CASH') === 'number' ? want.get('CASH') : 0) + Math.max(0, 1 - sumW);
  out.push(`${pad('현금', 15)}${pad(share((cash + add) / pool), 8)}${pad(share(cashGoal), 8)}${man(cashGoal * pool - cash - add)}`);
  out.push('', `사야 할 금액 합계 ${man(buy)} · 팔아야 할 금액 합계 ${man(sell)}`);
  if (unknown.length) out.push(`찾지 못한 목표 종목: ${unknown.join(', ')}`);
  out.push(...unresolvedLines(unresolved), '', '매수·매도 권유가 아니라 목표 비중까지의 차이를 계산한 값이에요. 출처: 시세 엑셀코스피 excelkospi.ai');
  return out.join('\n');
}

const TAX = 0.154;

// 보유 종목 연 배당금·월별 흐름·배당 목표.
async function dividendPlan({ holdings, target_monthly_krw: targetIn, snowball_years: yearsIn, monthly_invest_krw: investIn }) {
  const p = await priced(holdings);
  if (p.error) return p.error;
  const { rows, unresolved, fx, total } = p;
  const eligible = rows.filter((r) => r.market !== 'COIN');
  const tokens = eligible.map((r) => `${r.code}:${r.market}`);
  let results = {};
  if (tokens.length) {
    try { results = (await getJson(`/api/dividends?symbols=${encodeURIComponent(tokens.slice(0, 30).join(','))}&km=1`, 12000))?.results || {}; } catch { results = {}; }
  }
  const usd = fx || 0;
  const months = Array(12).fill(0);
  let unknownMonths = 0;
  const lines = [];
  let annual = 0;
  const noDiv = [];
  eligible.forEach((r) => {
    const info = results[`${r.code}:${r.market}`];
    if (!info?.ok || !(Number(info.dps) > 0)) { noDiv.push(r.name); return; }
    const rate = info.currency === 'USD' ? usd : 1;
    if (!rate) return;
    const yearKrw = Number(info.dps) * r.qty * rate;
    annual += yearKrw;
    const dy = (yearKrw / r.valueKrw) * 100;
    const yoc = r.avg ? (Number(info.dps) / r.avg) * 100 : null;
    const growth = Number.isFinite(Number(info.growth1yPct)) && Math.abs(Number(info.growth1yPct)) <= 300 ? ` · 1년 성장 ${pct(Number(info.growth1yPct))}` : '';
    lines.push(`- ${r.name}: 연 ${man(yearKrw)} (주당 ${info.currency === 'USD' ? `$${info.dps}` : won(info.dps)}, 시가배당률 ${dy.toFixed(2)}%${yoc != null ? `, 내 평단 기준 ${yoc.toFixed(2)}%` : ''}${growth})`);
    const m = Array.isArray(info.months) && info.months.length === 12 ? info.months.map(Number) : null;
    const mSum = m ? m.reduce((a, b) => a + (b > 0 ? b : 0), 0) : 0;
    if (m && mSum > 0) m.forEach((v, i) => { if (v > 0) months[i] += (v / mSum) * yearKrw; });
    else unknownMonths += yearKrw;
  });
  const out = [];
  if (!lines.length) out.push('보유 종목 가운데 최근 1년 배당을 준 종목이 없어요.');
  else {
    out.push(`[연 배당금] 세전 ${man(annual)} · 세후 ${man(annual * (1 - TAX))} (월평균 세후 ${man((annual * (1 - TAX)) / 12)})`);
    out.push(`[포트폴리오 배당률] ${((annual / total) * 100).toFixed(2)}% (총자산 ${man(total)} 기준)`);
    out.push('', '[종목별 배당] 최근 1년 실제 지급 기준', ...lines);
    const peak = Math.max(...months);
    if (peak > 0) {
      out.push('', '[월별 배당 흐름] 세전, 지급월을 아는 종목만');
      months.forEach((v, i) => out.push(`${pad(`${i + 1}월`, 5)}${'█'.repeat(Math.round((v / peak) * BAR))}${v ? ` ${man(v)}` : ''}`));
    }
    if (unknownMonths > 0) out.push(`지급월 정보가 없는 배당 연 ${man(unknownMonths)}은 월별 흐름에서 뺐어요(국내 종목은 보통 결산·분기 배당).`);
  }
  if (noDiv.length) out.push('', `배당이 없는 종목: ${noDiv.join(', ')}`);
  const target = Number(targetIn);
  if (target > 0 && annual > 0) {
    const yieldNet = (annual * (1 - TAX)) / total;
    const needTotal = (target * 12) / yieldNet;
    out.push('', `[배당 목표] 세후 월 ${man(target)}`);
    out.push(`지금 배당률(세후 ${(yieldNet * 100).toFixed(2)}%)이 그대로면 총 ${man(needTotal)}이 필요해요. 지금보다 ${man(Math.max(0, needTotal - total))} 더 필요해요.`);
    out.push(`지금 달성률 ${share(Math.min(1, (annual * (1 - TAX)) / 12 / target))}`);
  }
  const years = Math.min(30, Math.max(0, Math.round(Number(yearsIn) || 0)));
  if (years > 0 && annual > 0) {
    // 배당 스노우볼: 세후 배당을 다시 넣고 매달 새 돈을 더한다. 주가와 배당률은 지금 그대로라고 본다.
    const invest = Math.max(0, Number(investIn) || 0);
    const yieldNet = (annual * (1 - TAX)) / total;
    let asset = total;
    const marks = new Set([1, 3, 5, 10, 15, 20, 25, 30].filter((y) => y <= years).concat(years));
    out.push('', `[배당 스노우볼] 세후 배당 재투자${invest ? ` + 매달 ${man(invest)} 추가` : ''}, 지금 배당률 그대로 가정`);
    for (let y = 1; y <= years; y += 1) {
      for (let m = 0; m < 12; m += 1) asset += asset * (yieldNet / 12) + invest;
      if (marks.has(y)) out.push(`${pad(`${y}년 뒤`, 8)}자산 ${pad(man(asset), 12)} 세후 월 배당 ${man((asset * yieldNet) / 12)}`);
    }
  }
  out.push(...unresolvedLines(unresolved), '', '세금은 배당소득세 15.4%로 계산했어요. 출처: 배당 엑셀코스피 excelkospi.ai');
  return out.join('\n');
}

// 엑셀코스피 회원 자산 불러오기. 엑셀코스피 공개 MCP의 회원 연결(로그인 링크 + 연결 코드)을 그대로 쓴다.
async function importExcelkospi({ link_code: code }) {
  const res = await fetch(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_assets', arguments: code ? { link_code: String(code) } : {} } }),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await res.text();
  const blocks = JSON.parse(raw.slice(raw.indexOf('{')))?.result?.content || [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text);
  const meta = text.map((t) => { try { return JSON.parse(t); } catch { return null; } }).find((m) => m?.link_code);
  if (meta?.login_url) {
    return `엑셀코스피 로그인이 한 번 필요해요.\n아래 링크에서 로그인하고 「연결」을 눌러 주세요.\n${meta.login_url}\n연결한 뒤 「연결했어」라고 말해 주세요.\n\nlink_code: ${meta.link_code} (다시 부를 때 이 값을 link_code 에 넣는다)`;
  }
  const body = text.find((t) => !t.trim().startsWith('{')) || '';
  const holdings = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^\d+\.\s+(.+?)\((국내|미국|코인)\)/.exec(lines[i]);
    if (!head) continue;
    const detail = lines[i + 1] || '';
    const qty = /([\d,.]+)(주|개)/.exec(detail);
    const avg = /평단\s*\$?([\d,.]+)/.exec(detail);
    if (!qty) continue;
    holdings.push({ stock: head[1], qty: Number(qty[1].replace(/,/g, '')), ...(avg ? { avg_price: Number(avg[1].replace(/,/g, '')) } : {}) });
  }
  if (!holdings.length) return body || '엑셀코스피 내 자산에 보유 종목이 없어요.';
  const more = /외 (\d+)종목/.exec(body);
  return [`엑셀코스피 내 자산에서 ${holdings.length}종목을 불러왔어요.${more ? ` 평가금액 작은 ${more[1]}종목은 빠졌어요.` : ''}`, '', body, '', `holdings: ${JSON.stringify(holdings)}`].join('\n');
}

// 종목 브리핑 글에서 가격 줄과 사건·뉴스 두 줄만 남긴다.
function shortBrief(text) {
  const lines = text.split('\n');
  const head = lines[0] || '';
  const price = lines.find((l) => l.startsWith('가격')) || '';
  const items = [];
  let on = false;
  for (const l of lines) {
    if (/^(주요 사건|관련 뉴스):/.test(l)) { on = true; continue; }
    if (on && l.startsWith('- ')) items.push(l);
    else if (on && !l.startsWith('- ')) on = false;
    if (items.length >= 2) break;
  }
  return [head, price, ...items].filter(Boolean).join('\n');
}

async function holdingsNews({ stocks }) {
  const names = (Array.isArray(stocks) ? stocks : []).map(String).filter(Boolean).slice(0, 6);
  if (!names.length) return '뉴스를 볼 종목을 알려 주세요.';
  const res = await Promise.all(names.map((s) => exkTool('get_stock_brief', { stock: s }).then(shortBrief).catch(() => `${s}: 지금 뉴스를 받지 못했어요`)));
  return `${res.join('\n\n')}\n\n출처: 엑셀코스피 excelkospi.ai`;
}

async function holdingsSchedule({ stocks, days }) {
  const names = (Array.isArray(stocks) ? stocks : []).map(String).filter(Boolean).slice(0, 8);
  if (!names.length) return '일정을 볼 종목을 알려 주세요.';
  const d = Math.min(14, Math.max(1, Number(days) || 14));
  const found = [];
  const none = [];
  const order = (x) => names.indexOf(x);
  await Promise.all(names.map(async (s) => {
    const { entry } = await findStock(s).catch(() => ({ entry: null }));
    const name = entry?.name || s;
    if (entry?.market === 'COIN') { none.push([s, name]); return; }
    const parts = await Promise.all(['earnings', 'dividend'].map((kind) => exkTool('get_econ_schedule', { kind, query: name, days: d }).catch(() => '')));
    // 검색어가 다른 종목(레버리지 ETF 등)에도 걸리므로 종목 코드가 들어간 줄만 남기고 겹치는 줄은 하나로 합친다.
    const code = entry?.code || '';
    const items = [...new Set(parts.join('\n').split('\n').filter((l) => l.startsWith('- ') && (code ? l.includes(`(${code})`) || l.includes(` ${name} `) : true)))];
    if (items.length) found.push([s, `[${name}]\n${items.join('\n')}`]);
    else none.push([s, name]);
  }));
  const out = [`앞으로 ${d}일 안의 실적 발표·배당 일정`];
  const sorted = (list) => list.sort((a, b) => order(a[0]) - order(b[0])).map((x) => x[1]);
  if (found.length) out.push('', ...sorted(found));
  if (none.length) out.push('', `일정이 잡히지 않은 종목: ${sorted(none).join(', ')}`);
  out.push('', '출처: 엑셀코스피 excelkospi.ai');
  return out.join('\n');
}

// ---------- 도구 정의 ----------

const HOLDINGS_ARG = {
          type: 'array',
          description: '등록된 보유 종목 목록 전체',
          items: {
            type: 'object',
            properties: {
              stock: { type: 'string', description: '종목 이름, 줄임말, 코드 또는 티커. 예: 삼성전자, 하닉, NVDA, 비트코인' },
              qty: { type: 'number', description: '보유 수량(주 또는 개)' },
              avg_price: { type: 'number', description: '평균 매수 단가. 국내·코인은 원, 미국은 달러. 모르면 비운다' },
            },
            required: ['stock', 'qty'],
            additionalProperties: false,
          },
        };
const CASH_ARG = { type: 'number', description: '예수금·현금(원). 모르면 비운다' };
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };
const STOCKS_ARG = { type: 'array', items: { type: 'string' }, description: '종목 이름이나 코드·티커 목록. 예: ["삼성전자", "엔비디아", "비트코인"]' };

const TOOLS = [
  {
    name: 'get_asset_overview',
    title: '내 자산 현황',
    description: '등록된 보유 자산으로 총자산, 오늘 손익, 누적 손익, 자산 비중 막대그래프, 자산 배분(국내·미국·코인·현금), 업종 비중, 오늘 등락 히트맵, 손익 랭킹, 쏠림 진단과 비중을 맞추는 방법을 계산할 때 쓴다. "내 자산 보여 줘", "포트폴리오 점검해 줘", "너무 한쪽에 몰렸어?", "삼성전자 비중 얼마야?" 같은 부탁에 쓴다. 등록된 종목을 holdings 에 모두 넣어 한 번만 부른다. 평단은 국내·코인은 원, 미국은 달러다. 결과의 숫자와 막대그래프는 바꾸지 않고 그대로 보여 준다. 결과의 [한 장 리포트] 주소는 한 글자도 바꾸지 말고 답 맨 끝에 그대로 붙인다.',
    inputSchema: {
      type: 'object',
      properties: {
        holdings: HOLDINGS_ARG,
        cash_krw: CASH_ARG,
        max_single_pct: { type: 'number', description: '한 종목 비중 기준(%). 이용자가 정하지 않았으면 비운다(기본 30)' },
      },
      required: ['holdings'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: checkPortfolio,
  },
  {
    name: 'rebalance_to_target',
    title: '목표 비중 리밸런싱',
    description: '이용자가 정한 목표 비중(예: 삼성전자 25%, 엔비디아 20%, 현금 10%)에 맞추려면 종목마다 얼마를, 몇 주를 사고팔아야 하는지 계산할 때 쓴다. "목표 비중 맞추려면 뭘 얼마나 사고팔아?", "새로 500만 원 넣으면 어디에 넣어야 비중이 맞아?" 같은 부탁에 쓴다. 목표에 없는 보유 종목은 0%로 본다. 한 번만 부른다.',
    inputSchema: {
      type: 'object',
      properties: {
        holdings: HOLDINGS_ARG,
        targets: { type: 'array', description: '목표 비중 목록. 현금은 stock 에 "현금"', items: { type: 'object', properties: { stock: { type: 'string' }, pct: { type: 'number', description: '목표 비중(%)' } }, required: ['stock', 'pct'], additionalProperties: false } },
        cash_krw: CASH_ARG,
        add_krw: { type: 'number', description: '새로 넣을 돈(원). 말하지 않았으면 비운다' },
      },
      required: ['holdings', 'targets'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: rebalance,
  },
  {
    name: 'get_dividend_plan',
    title: '배당금',
    description: '보유 종목에서 1년에 배당금이 얼마나 나오는지, 세후로 한 달에 얼마인지, 몇 월에 들어오는지, 종목별 배당률, 월 배당 목표까지 얼마가 더 필요한지, 배당을 다시 넣으면 몇 년 뒤 얼마가 되는지(배당 스노우볼) 물을 때 쓴다. "내 배당금 얼마야?", "배당 언제 들어와?", "월 100만 원 배당 받으려면 얼마 필요해?", "매달 50만 원씩 넣으면 10년 뒤 배당은?" 같은 부탁에 쓴다. 한 번만 부른다.',
    inputSchema: {
      type: 'object',
      properties: {
        holdings: HOLDINGS_ARG,
        target_monthly_krw: { type: 'number', description: '세후 월 배당 목표(원). 말하지 않았으면 비운다' },
        snowball_years: { type: 'number', description: '배당 스노우볼(배당 재투자) 몇 년치를 볼지. 1~30. 묻지 않았으면 비운다' },
        monthly_invest_krw: { type: 'number', description: '스노우볼 계산에서 매달 더 넣을 돈(원). 말하지 않았으면 비운다' },
      },
      required: ['holdings'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: dividendPlan,
  },
  {
    name: 'import_excelkospi_assets',
    title: '엑셀코스피 자산 불러오기',
    description: '엑셀코스피 회원이 "엑셀코스피에 넣어 둔 자산 불러와 줘"라고 할 때 쓴다. 처음이면 로그인 링크와 link_code 를 돌려주니 링크를 그대로 보여 주고, 이용자가 연결했다고 하면 같은 link_code 로 다시 부른다. 연결되면 보유 종목 목록(holdings)을 돌려주니 그 목록을 이 대화의 등록 자산으로 쓴다.',
    inputSchema: { type: 'object', properties: { link_code: { type: 'string', description: '앞선 결과가 알려 준 연결 코드(8자). 처음이면 비운다' } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: importExcelkospi,
  },
  {
    name: 'get_holdings_news',
    title: '보유 종목 뉴스',
    description: '보유 종목들이 오늘 왜 움직였는지, 관련 뉴스가 있는지 물을 때 쓴다. "내 종목 뉴스 있어?", "내가 가진 주식 왜 빠졌어?" 같은 부탁에 쓴다. 비중 큰 순으로 최대 6종목을 stocks 에 넣어 한 번만 부른다. 종목마다 지금 가격·등락률과 사건·뉴스 두 줄을 돌려준다.',
    inputSchema: { type: 'object', properties: { stocks: STOCKS_ARG }, required: ['stocks'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: holdingsNews,
  },
  {
    name: 'get_holdings_schedule',
    title: '보유 종목 실적·배당 일정',
    description: '보유 종목의 실적 발표일이나 배당락·배당 지급 일정이 다가오는지 물을 때 쓴다. "내 종목 실적 언제 나와?", "배당 일정 있어?", "이번 주 챙겨야 할 거 있어?" 같은 부탁에 쓴다. 보유 종목을 stocks 에 넣어 한 번만 부른다(최대 8개).',
    inputSchema: { type: 'object', properties: { stocks: STOCKS_ARG, days: { type: 'number', description: '오늘부터 며칠 안. 1~14, 기본 14' } }, required: ['stocks'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: holdingsSchedule,
  },
  {
    name: 'get_stock_brief',
    title: '종목 브리핑',
    description: '국내 주식, 미국 주식, 코인 한 종목의 지금 가격과 등락률, 오늘 사건과 뉴스, 국내 종목이면 외국인·기관·개인 수급과 52주 범위를 자세히 볼 때 쓴다. "삼전 왜 빠졌어?", "엔비디아 자세히 알려 줘" 같은 부탁에 쓴다. 한 번에 한 종목만 넣는다.',
    inputSchema: { type: 'object', properties: { stock: { type: 'string', description: '종목 이름, 줄임말, 코드 또는 티커' } }, required: ['stock'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: ({ stock }) => exkTool('get_stock_brief', { stock: String(stock || '') }),
  },
  {
    name: 'get_market_briefing',
    title: '오늘 시황',
    description: '"오늘 장 어땠어?", "시황 알려 줘"처럼 시장 전체를 물을 때 한 번만 부른다. 코스피·코스닥·나스닥·S&P500·달러/원·비트코인 등락, 금리, 화제 뉴스, 다가오는 경제 일정을 돌려준다.',
    inputSchema: NO_ARGS,
    annotations: { readOnlyHint: true },
    run: () => exkTool('get_market_briefing'),
  },
  {
    name: 'get_investor_mood',
    title: '투자자 분위기',
    description: '"요즘 장 분위기 어때?", "개미들 뭐 사?", "사람들 겁먹었어?"처럼 투자자 심리를 물을 때 한 번만 부른다. 공포탐욕 지수, 엑셀코스피 이용자들이 오늘 많이 사고판 종목, 실시간 주식 채팅방의 화제와 분위기를 함께 돌려준다.',
    inputSchema: NO_ARGS,
    annotations: { readOnlyHint: true },
    run: async () => {
      const [mood, flow, chat] = await Promise.all([
        exkTool('get_market_mood').catch(() => '공포탐욕 지수를 받지 못했어요'),
        exkTool('get_user_trading_flow').catch(() => '이용자 매매 흐름을 받지 못했어요'),
        exkTool('get_chat_pulse').catch(() => '채팅방 분위기를 받지 못했어요'),
      ]);
      return `[공포탐욕]\n${mood}\n\n[엑셀코스피 이용자 매매]\n${flow}\n\n[실시간 채팅방]\n${chat}`;
    },
  },
  {
    name: 'get_savings_rates',
    title: '예금·적금 금리',
    description: '여윳돈이나 비상금을 넣을 정기예금·적금 금리가 높은 곳을 찾을 때 쓴다. "12개월 예금 금리 제일 높은 데 어디야?", "적금 금리 순위 알려 줘" 같은 부탁에 쓴다. 은행연합회·저축은행중앙회 비교공시 기준 최고 금리 순으로 금융사, 상품명, 기본·최고 금리, 가입 방법을 돌려준다.',
    inputSchema: { type: 'object', properties: { product: { type: 'string', enum: ['deposit', 'savings'], description: 'deposit 정기예금, savings 적금. 기본 deposit' }, months: { type: 'integer', enum: [6, 12, 24, 36], description: '가입 기간(개월). 기본 12' } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: ({ product, months }) => exkTool('get_savings_rates', { ...(product ? { product } : {}), ...(months ? { months } : {}) }),
  },
  {
    name: 'get_apartment_price',
    title: '아파트 실거래가',
    description: '내 집이나 관심 아파트 단지의 최근 매매 실거래가를 물을 때 쓴다. "우리 아파트 요즘 얼마야?", "헬리오시티 최근 실거래가" 같은 부탁에 쓴다. 국토교통부 실거래 신고 자료로 최근 거래 일자·면적·층·가격과 동네 평당가를 돌려준다. 단지 하나씩 부른다.',
    inputSchema: { type: 'object', properties: { apartment: { type: 'string', description: '아파트 단지 이름' }, region: { type: 'string', description: '같은 이름이 여러 곳일 때 지역. 예: 송파구' } }, required: ['apartment'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: ({ apartment, region }) => exkTool('search_apartment_trades', { apartment: String(apartment || ''), ...(region ? { region: String(region) } : {}) }),
  },
];

// ---------- MCP Streamable HTTP ----------

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return null; // 알림
  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: '이용자가 등록한 보유 자산으로 자산 현황·비중·리밸런싱·배당금을 계산하고, 보유 종목 뉴스·일정과 시장·투자자 분위기를 엑셀코스피 데이터로 알려 준다.',
    });
  }
  if (method === 'ping') return ok(id, {});
  if (method === 'tools/list') return ok(id, { tools: TOOLS.map(({ run, ...t }) => t) });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return fail(id, -32602, `unknown tool: ${params?.name}`);
    try {
      const text = await tool.run(params?.arguments || {});
      return ok(id, { content: [{ type: 'text', text }], isError: false });
    } catch (err) {
      return ok(id, { content: [{ type: 'text', text: `지금 데이터를 받지 못했어요. 잠시 뒤 다시 물어봐 주세요. (${String(err?.message || err).slice(0, 80)})` }], isError: true });
    }
  }
  return fail(id, -32601, `method not found: ${method}`);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(body == null ? '' : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'GET' && (path === '/health' || path === '/healthz')) return send(res, 200, { ok: true });
  if (path !== '/' && path !== '/mcp') return send(res, 404, { error: 'not found' });
  if (req.method === 'GET') return send(res, 405, { error: 'use POST' }, { allow: 'POST' });
  if (req.method === 'DELETE') return send(res, 204, null);
  if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) return send(res, 413, fail(null, -32600, 'too large')); }
  let msg;
  try { msg = JSON.parse(raw); } catch { return send(res, 400, fail(null, -32700, 'parse error')); }
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map(handleRpc))).filter(Boolean);
    return out.length ? send(res, 200, out) : send(res, 202, null);
  }
  const out = await handleRpc(msg);
  return out ? send(res, 200, out) : send(res, 202, null);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`asset-manager MCP on :${PORT}`);
  loadIndex().catch(() => {});
});
