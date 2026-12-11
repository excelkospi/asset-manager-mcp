// 시연 영상 배경 음악과 효과음을 수식으로 합성해 WAV로 쓴다. 외부 음원을 쓰지 않는다.
// usage: node audio.mjs <cues.json> <out.wav>
import fs from 'node:fs';

const [cuesPath, outPath] = process.argv.slice(2);
const { total, cues, drumStart = 2.25, drumEnd = total - 6.0 } = JSON.parse(fs.readFileSync(cuesPath, 'utf8'));
const SR = 44100;
const N = Math.ceil((total + 0.5) * SR);
const music = [new Float32Array(N), new Float32Array(N)];
const pluckBus = [new Float32Array(N), new Float32Array(N)];
const sfx = [new Float32Array(N), new Float32Array(N)];

// 난수는 시드를 고정해 매번 같은 소리를 낸다
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const lpA = (fc) => 1 - Math.exp((-2 * Math.PI * fc) / SR);
const saw = (ph) => 2 * (ph - Math.floor(ph + 0.5));
const tri = (ph) => 1 - 4 * Math.abs(ph - Math.floor(ph + 0.5));

function add(bus, i, l, r) { if (i >= 0 && i < N) { bus[0][i] += l; bus[1][i] += r; } }
const panLR = (p) => [Math.cos((p + 1) * Math.PI / 4), Math.sin((p + 1) * Math.PI / 4)];

// ---------------- 음악 ----------------
const BPM = 112, BEAT = 60 / BPM, BAR = BEAT * 4;
const T0 = drumStart;          // 첫 장면이 시작할 때 드럼이 들어온다
const DRUM_END = drumEnd;      // 끝 화면에서는 드럼을 뺀다
const CH = [ // Am, F, C, G
  { bass: 45, notes: [57, 60, 64] },
  { bass: 41, notes: [57, 60, 65] },
  { bass: 48, notes: [55, 60, 64] },
  { bass: 43, notes: [55, 59, 62] },
];
const chordAt = (t) => CH[((Math.floor((t - T0) / BAR) % 4) + 4) % 4];
const kickTimes = [];
for (let t = T0; t < DRUM_END; t += BEAT) kickTimes.push(t);

function pumpAt(t) {
  let last = -1;
  for (let k = kickTimes.length - 1; k >= 0; k--) if (kickTimes[k] <= t) { last = kickTimes[k]; break; }
  return last < 0 ? 1 : 1 - 0.45 * Math.exp(-(t - last) / 0.11);
}

// 패드: 화음마다 톱니파 두 개를 살짝 어긋나게 겹치고 낮은 대역만 남긴다
{
  const start = 0, end = total;
  const firstBar = Math.floor((start - T0) / BAR);
  for (let b = firstBar; T0 + b * BAR < end; b++) {
    const bs = T0 + b * BAR, ch = CH[((b % 4) + 4) % 4];
    const dur = BAR + 0.6;
    ch.notes.forEach((m, ni) => {
      [-0.08, 0.08].forEach((det, di) => {
        const f = mtof(m - 12 + det) ; let ph = (ni * 0.13 + di * 0.37) % 1, y = 0;
        const a = lpA(1100); const [gl, gr] = panLR(di ? 0.45 : -0.45);
        const i0 = Math.max(0, Math.ceil(bs * SR)), i1 = Math.min(N, Math.floor((bs + dur) * SR));
        for (let i = i0; i < i1; i++) {
          const lt = i / SR - bs;
          const env = Math.min(1, lt / 0.35) * Math.min(1, (dur - lt) / 0.6);
          ph += f / SR; y += a * (saw(ph % 1) - y);
          const g = 0.018 * env * (0.55 + 0.45 * pumpAt(i / SR));
          add(music, i, y * g * gl, y * g * gr);
        }
      });
    });
  }
}

// 베이스: 8분음표, 드럼 구간에서만
for (let t = T0; t < DRUM_END; t += BEAT / 2) {
  const ch = chordAt(t), f = mtof(ch.bass + (Math.round((t - T0) / (BEAT / 2)) % 4 === 3 ? 12 : 0));
  let ph = 0, y = 0; const a = lpA(420), dur = BEAT / 2 * 0.92;
  const i0 = Math.ceil(t * SR), i1 = Math.min(N, Math.floor((t + dur) * SR));
  for (let i = i0; i < i1; i++) {
    const lt = i / SR - t;
    const env = Math.min(1, lt / 0.005) * Math.exp(-lt / 0.22) * Math.min(1, (dur - lt) / 0.01);
    ph += f / SR; y += a * (saw(ph % 1) * 0.7 + Math.sin(2 * Math.PI * ph) * 0.6 - y);
    const g = 0.16 * env * pumpAt(i / SR);
    add(music, i, y * g, y * g);
  }
}

// 플럭 아르페지오: 16분음표, 처음부터 끝 화면 앞까지
{
  const pat = [0, 2, 1, 3, 2, 1, 3, 2];
  const step = BEAT / 4;
  let k = Math.floor((0 - T0) / step);
  for (let t = T0 + k * step; t < total - 3.5; t += step, k++) {
    if (t < 0) continue;
    const ch = chordAt(t), ns = [...ch.notes, ch.notes[0] + 12];
    const m = ns[pat[((k % 8) + 8) % 8]] + 12;
    const f = mtof(m), dur = 0.32, intro = t < T0;
    let ph = 0, y = 0; const a = lpA(intro ? 1800 : 3200);
    const accent = (((k % 4) + 4) % 4) === 0 ? 1 : 0.7;
    const [gl, gr] = panLR(Math.sin(k * 0.9) * 0.35);
    const i0 = Math.ceil(t * SR), i1 = Math.min(N, Math.floor((t + dur) * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t;
      const env = Math.min(1, lt / 0.002) * Math.exp(-lt / 0.07);
      ph += f / SR; y += a * (tri(ph % 1) * 0.6 + saw((ph * 2) % 1) * 0.25 - y);
      const g = 0.05 * env * accent;
      add(pluckBus, i, y * g * gl, y * g * gr);
    }
  }
  // 플럭에 핑퐁 딜레이
  const d = Math.floor(BEAT * 0.75 * SR);
  const L = pluckBus[0], R = pluckBus[1];
  for (let i = 0; i < N; i++) {
    const dl = i >= d ? R[i - d] * 0.32 : 0, dr = i >= d ? L[i - d] * 0.32 : 0;
    L[i] += dl; R[i] += dr;
    music[0][i] += L[i]; music[1][i] += R[i];
  }
}

// 드럼
function kick(t, g) {
  let ph = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.35 * SR));
  for (let i = i0; i < i1; i++) {
    const lt = i / SR - t, f = 45 + 95 * Math.exp(-lt / 0.035);
    ph += f / SR;
    const v = Math.sin(2 * Math.PI * ph) * Math.exp(-lt / 0.16) * g + (lt < 0.004 ? rnd() * 0.15 * g : 0);
    add(music, i, v, v);
  }
}
function clap(t, g) {
  let y = 0, h = 0; const a = lpA(2600), i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.25 * SR));
  for (let i = i0; i < i1; i++) {
    const lt = i / SR - t;
    const burst = [0, 0.011, 0.022].reduce((s, o) => s + (lt >= o ? Math.exp(-(lt - o) / 0.006) : 0), 0) * 0.5 + Math.exp(-lt / 0.09);
    const n = rnd(); y += a * (n - y); h = n - y; // 대역을 걸러 손뼉 소리를 낸다
    const v = (y * 0.6 + h * 0.5) * burst * g;
    add(music, i, v * 0.9, v);
  }
}
function hat(t, g, open) {
  let y = 0; const a = lpA(7000), dec = open ? 0.09 : 0.025, i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(dec * 6 * SR));
  for (let i = i0; i < i1; i++) {
    const lt = i / SR - t, n = rnd(); y += a * (n - y);
    const v = (n - y) * Math.exp(-lt / dec) * g;
    add(music, i, v * 0.8, v);
  }
}
for (let t = T0, b = 0; t < DRUM_END; t += BEAT, b++) {
  kick(t, 0.42);
  if (b % 2 === 1) clap(t, 0.22);
  hat(t + BEAT / 2, 0.07, b % 4 === 3);
  hat(t + BEAT / 4, 0.035, false); hat(t + BEAT * 3 / 4, 0.035, false);
}

// 끝 화면 앞 마무리: 드럼을 빼며 낮게 떨어지는 소리
{
  const t = DRUM_END; kick(t, 0.7);
}

// 음악 전체 볼륨 곡선: 처음과 끝을 부드럽게
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const g = Math.min(1, t / 0.6) * Math.min(1, Math.max(0, (total - t) / 3.0));
  music[0][i] *= g; music[1][i] *= g;
}

// ---------------- 효과음 ----------------
const S = {
  whoosh(t, g, dur = 0.42) {
    let y = 0, y2 = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(dur * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, p = lt / dur;
      const fc = 300 + 4200 * Math.sin(Math.PI * Math.min(1, p * 1.1));
      const a = lpA(fc), n = rnd(); y += a * (n - y); y2 += a * (y - y2);
      const env = Math.sin(Math.PI * Math.pow(p, 0.7)) ** 2;
      const pan = -0.6 + 1.2 * p, [gl, gr] = panLR(pan);
      const v = (y - y2 * 0.5) * env * 0.5 * g;
      add(sfx, i, v * gl, v * gr);
    }
  },
  pop(t, g) {
    let ph = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.12 * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, f = 520 + 900 * Math.exp(-lt / 0.018);
      ph += f / SR; const v = Math.sin(2 * Math.PI * ph) * Math.exp(-lt / 0.035) * 0.28 * g;
      add(sfx, i, v, v);
    }
  },
  tick(t, g) {
    let ph = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.03 * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t; ph += 2200 / SR;
      const v = (Math.sin(2 * Math.PI * ph) * 0.6 + rnd() * 0.4) * Math.exp(-lt / 0.006) * 0.16 * g;
      add(sfx, i, v, v);
    }
  },
  tick2(t, g) {
    [0, 0.07].forEach((o, k) => {
      let ph = 0; const f = k ? 1568 : 1175, s = t + o, i0 = Math.ceil(s * SR), i1 = Math.min(N, i0 + Math.floor(0.25 * SR));
      for (let i = i0; i < i1; i++) {
        const lt = i / SR - s; ph += f / SR;
        const v = (Math.sin(2 * Math.PI * ph) + 0.3 * Math.sin(4 * Math.PI * ph)) * Math.exp(-lt / 0.07) * 0.13 * g;
        add(sfx, i, v, v);
      }
    });
  },
  send(t, g) {
    let ph = 0; const dur = 0.14, i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(dur * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, f = 600 + 900 * (lt / dur);
      ph += f / SR; const v = Math.sin(2 * Math.PI * ph) * Math.sin(Math.PI * lt / dur) * 0.22 * g;
      add(sfx, i, v, v);
    }
    S.whoosh(t - 0.05, 0.35 * g);
  },
  impact(t, g) {
    g *= 0.5;
    let ph = 0, y = 0; const a = lpA(900), i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(1.2 * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, f = 38 + 70 * Math.exp(-lt / 0.06);
      ph += f / SR; const n = rnd(); y += a * (n - y);
      const v = (Math.sin(2 * Math.PI * ph) * Math.exp(-lt / 0.45) * 0.6 + y * Math.exp(-lt / 0.12) * 0.5) * g;
      add(sfx, i, v, v);
    }
  },
  rise(t, g) {
    let y = 0, ph = 0; const dur = 1.1, i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(dur * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, p = lt / dur, a = lpA(400 + 5000 * p * p), n = rnd(); y += a * (n - y);
      ph += (300 + 900 * p) / SR;
      const env = p < 0.85 ? p / 0.85 : (1 - p) / 0.15;
      const v = (y * 0.35 + Math.sin(2 * Math.PI * ph) * 0.06) * env * g;
      add(sfx, i, v, v);
    }
  },
  // 자판 누르는 소리: 짧은 잡음에 높이를 조금씩 바꾼 사인파
  key(t, g) {
    let ph = 0, y = 0; const f = 1700 + 900 * (rnd() * 0.5 + 0.5), a = lpA(5200), i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.03 * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, n = rnd(); ph += f / SR; y += a * (n - y);
      const v = (Math.sin(2 * Math.PI * ph) * 0.35 + y * 0.65) * Math.exp(-lt / 0.005) * 0.13 * g;
      add(sfx, i, v * 0.9, v);
    }
  },
  // 생각하는 동안 네모 스피너 소리
  blip(t, g) {
    let ph = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.06 * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t; ph += 1320 / SR;
      const v = Math.sin(2 * Math.PI * ph) * Math.min(1, lt / 0.002) * Math.exp(-lt / 0.018) * 0.07 * g;
      add(sfx, i, v, v);
    }
  },
  // 답이 도착했을 때 올라가는 두 음
  done(t, g) {
    [[0, 988], [0.085, 1480]].forEach(([o, f]) => {
      let ph = 0; const s = t + o, i0 = Math.ceil(s * SR), i1 = Math.min(N, i0 + Math.floor(0.3 * SR));
      for (let i = i0; i < i1; i++) {
        const lt = i / SR - s; ph += f / SR;
        const v = (Math.sin(2 * Math.PI * ph) + 0.2 * Math.sin(4 * Math.PI * ph)) * Math.min(1, lt / 0.003) * Math.exp(-lt / 0.09) * 0.12 * g;
        add(sfx, i, v, v);
      }
    });
  },
  // 형광펜 긋는 소리
  mark(t, g) {
    let y = 0, y2 = 0; const dur = 0.18, a = lpA(3800), i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(dur * SR));
    for (let i = i0; i < i1; i++) {
      const lt = i / SR - t, p = lt / dur, n = rnd(); y += a * (n - y); y2 += lpA(900) * (y - y2);
      const v = (y - y2) * Math.sin(Math.PI * p) * 0.22 * g;
      add(sfx, i, v * (1 - p * 0.4), v * (0.6 + p * 0.4));
    }
  },
  // 화면을 캡처하는 셔터 소리: 짧은 잡음 두 번과 낮은 울림
  shutter(t, g) {
    [[0, 1], [0.055, 0.7]].forEach(([o, k]) => {
      let y = 0, y2 = 0; const s = t + o, a = lpA(6000), i0 = Math.ceil(s * SR), i1 = Math.min(N, i0 + Math.floor(0.05 * SR));
      for (let i = i0; i < i1; i++) {
        const lt = i / SR - s, n = rnd(); y += a * (n - y); y2 += lpA(1200) * (y - y2);
        const v = (y - y2 * 0.6) * Math.exp(-lt / 0.008) * 0.55 * k * g;
        add(sfx, i, v, v);
      }
    });
    let ph = 0; const i0 = Math.ceil(t * SR), i1 = Math.min(N, i0 + Math.floor(0.12 * SR));
    for (let i = i0; i < i1; i++) { const lt = i / SR - t; ph += (140 - 60 * lt / 0.12) / SR; const v = Math.sin(2 * Math.PI * ph) * Math.exp(-lt / 0.03) * 0.25 * g; add(sfx, i, v, v); }
  },
  // 캡처가 날아갈 때 짧은 바람 소리
  fly(t, g) { S.whoosh(t, 0.8 * g, 0.28); },
  chord(t, g) {
    [57, 64, 69, 72, 76].forEach((m, k) => {
      const f = mtof(m); let ph = 0; const s = t + k * 0.05, i0 = Math.ceil(s * SR), i1 = Math.min(N, i0 + Math.floor(4 * SR));
      const [gl, gr] = panLR((k - 2) * 0.25);
      for (let i = i0; i < i1; i++) {
        const lt = i / SR - s; ph += f / SR;
        const v = (Math.sin(2 * Math.PI * ph) + 0.25 * Math.sin(4 * Math.PI * ph) + 0.1 * Math.sin(6 * Math.PI * ph)) * Math.exp(-lt / 1.1) * Math.min(1, lt / 0.004) * 0.07 * g;
        add(sfx, i, v * gl, v * gr);
      }
    });
  },
};
for (const c of cues) S[c.type]?.(c.t, c.g);

// ---------------- 섞기 ----------------
const out = [new Float32Array(N), new Float32Array(N)];
let peak = 0;
for (let ch = 0; ch < 2; ch++) for (let i = 0; i < N; i++) {
  const v = Math.tanh((music[ch][i] * 0.6 + sfx[ch][i] * 1.35) * 1.1);
  out[ch][i] = v; peak = Math.max(peak, Math.abs(v));
}
const norm = 0.89 / peak;
const buf = Buffer.alloc(44 + N * 4);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVE', 8);
buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
buf.write('data', 36); buf.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) for (let ch = 0; ch < 2; ch++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out[ch][i] * norm)) * 32767), 44 + i * 4 + ch * 2);
fs.writeFileSync(outPath, buf);
console.log(JSON.stringify({ seconds: +(N / SR).toFixed(2), cues: cues.length, peak: +peak.toFixed(3) }));
