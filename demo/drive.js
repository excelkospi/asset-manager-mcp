// 시연 영상 녹화용: chat.html 위에서 시나리오 1~8을 순서대로 입력하고 답을 천천히 스크롤한다.
// 답은 운영 엔드포인트가 실제로 돌려준 그대로다. window.__rec.done 이 true 가 되면 녹화를 멈춘다.
(() => {
  const STEPS = [
    ['자산 등록 전 질문', '내 자산 보여 줘'],
    ['잔고 캡처 2장 등록', '잔고 화면 캡처예요. 보유 종목 정리해 줘', ['balance-1.png', 'balance-2.png']],
    ['자산 점검', '내 자산 점검해 줘'],
    ['목표 비중 리밸런싱', '삼성전자 25%, SK하이닉스 20%, 엔비디아 15%, SCHD 20%, 현대차 10%, 현금 10%로 맞추려면?'],
    ['배당금', '배당금 1년에 얼마야? 세후 월 100만 원 받으려면? 매달 50만 원씩 넣으면 10년 뒤는?'],
    ['보유 종목 뉴스와 일정', '내 종목 뉴스랑 이번 주 일정 알려 줘'],
    ['시장 분위기', '요즘 시장 분위기 어때?'],
    ['엑셀코스피 회원 불러오기', '엑셀코스피 자산 불러와 줘'],
  ];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const st = document.createElement('style');
  st.textContent = `
  #side{position:fixed;left:0;top:0;bottom:0;width:calc((100vw - 800px)/2);padding:28px 26px;font-family:Pretendard,sans-serif;color:#1B1F1D}
  #side .t{font-size:13px;font-weight:700;color:#646D68;margin-bottom:14px}
  #side ol{list-style:none;margin:0;padding:0}
  #side li{display:flex;gap:10px;align-items:center;font-size:14px;line-height:1.35;padding:8px 0;color:#8A938E;border-top:1px solid #DDE3DF}
  #side li b{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;border:1.5px solid #C9D3CD;font-size:12px;flex:none;color:#8A938E}
  #side li.on{color:#1B1F1D;font-weight:700}#side li.on b{background:#1E6B41;border-color:#1E6B41;color:#fff}
  #side li.done{color:#4A524E}#side li.done b{border-color:#1E6B41;color:#1E6B41}
  #rside{position:fixed;right:0;top:0;width:calc((100vw - 800px)/2);padding:28px 26px;font-family:Pretendard,sans-serif;font-size:13px;color:#646D68;line-height:1.6}
  #rside b{display:block;color:#1B1F1D;font-size:13px;margin-bottom:6px}`;
  document.head.appendChild(st);
  const side = document.createElement('div'); side.id = 'side';
  side.innerHTML = '<div class="t">테스트 시나리오</div><ol>' + STEPS.map((s, i) => `<li><b>${i + 1}</b><span>${s[0]}</span></li>`).join('') + '</ol>';
  document.body.appendChild(side);
  const rside = document.createElement('div'); rside.id = 'rside';
  rside.innerHTML = '<b>운영 엔드포인트 v1.2</b>worker-asset-assistant-8b9075<br>.agent.be-myagent.ai<br><br><b>모델</b>claude-opus-5-5<br><br><b>MCP</b>asset-manager v1.2, 도구 11개';
  document.body.appendChild(rside);
  const log = document.getElementById('log');
  const input = document.getElementById('t');
  async function type(text) {
    input.focus();
    for (const ch of text) { input.value += ch; await sleep(text.length > 30 ? 28 : 55); }
    await sleep(500);
  }
  async function scrollTo(target, ms) {
    const from = log.scrollTop, t0 = performance.now();
    while (true) {
      const k = Math.min(1, (performance.now() - t0) / ms);
      log.scrollTop = from + (target - from) * (k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
      if (k >= 1) break; await sleep(16);
    }
  }
  window.__rec = { done: false };
  window.__attach = async () => {
    const list = await Promise.all(['balance-1.png', 'balance-2.png'].map(async (n) => new File([await (await fetch('/samples/' + n)).blob()], n, { type: 'image/png' })));
    await window.attach(list);
  };
  window.__play = async (files) => {
    await sleep(1500);
    for (const [i, [, text, att]] of STEPS.entries()) {
      side.querySelectorAll('li').forEach((li, j) => li.className = j < i ? 'done' : j === i ? 'on' : '');
      if (att) { await window.__attach(); await sleep(1200); }
      await type(text);
      const p = window.send(input.value); input.value = '';
      // 기다리는 동안 경과 시간 표시
      const t0 = Date.now();
      const tick = setInterval(() => { const w = log.querySelector('.wait'); if (w) w.textContent = `답을 만들고 있어요 · ${Math.floor((Date.now() - t0) / 1000)}초`; }, 250);
      await p; clearInterval(tick);
      const ans = [...log.querySelectorAll('.m.a')].pop();
      // 답 머리로 돌아간 뒤 끝까지 천천히 내린다
      const top = ans.offsetTop - log.offsetTop - 70;
      log.scrollTop = Math.max(0, Math.min(top, log.scrollHeight));
      await sleep(1600);
      const end = log.scrollHeight - log.clientHeight;
      if (end > log.scrollTop + 10) await scrollTo(end, Math.min(16000, Math.max(2500, (end - log.scrollTop) * 9)));
      await sleep(2200);
    }
    side.querySelectorAll('li').forEach((li) => li.className = 'done');
    await sleep(2500);
    window.__rec.done = true;
  };
})();
