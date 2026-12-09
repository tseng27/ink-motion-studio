// 圖像演奏（Art to Music）：把圖片轉成樂譜。完全依像素計算、不用亂數，
// 所以同一張圖＋同樣設定，一定得到同樣的演奏。
//
// 演算法（每一步都可以在畫面上看到）：
// 1. 區塊取樣：圖片縮成 192×192，沿掃描方向切成 48 步，每步再切成 16 個音高格。
// 2. 每格算出：墨量（和紙張底色不同的比例）、明暗對比、色相、飽和度、邊緣強度。
// 3. 顯著度 = 0.5×墨量 + 0.3×邊緣 + 0.2×墨量×飽和度；超過門檻、且是局部最高的格子才發聲（事件門檻）。
// 4. 位置：上高下低，依所選音階量化（音符量化）；時間對齊每一步（節拍量化）。
// 5. 同一高度持續有墨（橫線、色塊）＝延長音；新出現的線或邊緣＝新的音。
// 6. 高度 3 格以上的色塊＝和弦（順階三和弦）；每一步同時發聲數有上限。
// 7. 每 8 步一小節，依該小節墨色的重心配一個低音（I、IV、V、vi）。
import { clamp, rgbToHsl } from './util.js';

export const N = 192, STEPS = 48, ROWS = 16;
export const SCALES = {
  major: { name: '大調', steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { name: '小調', steps: [0, 2, 3, 5, 7, 8, 10] },
  penta: { name: '五聲音階', steps: [0, 2, 4, 7, 9] },
  chromatic: { name: '十二平均律半音階', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};
export const SPEEDS = { slow: { name: '慢', sec: .3 }, mid: { name: '中', sec: .2 }, fast: { name: '快', sec: .13 } };
export const REGISTERS = { low: { name: '低', base: 36 }, mid: { name: '中', base: 48 }, high: { name: '高', base: 60 } };
export const DENSITIES = {
  simple: { name: '簡約', thr: .3, voices: 2 },
  standard: { name: '標準', thr: .2, voices: 3 },
  rich: { name: '豐富', thr: .12, voices: 5 },
};
export const DIRECTIONS = { lr: '左至右', rl: '右至左', tb: '上至下' };
export const DEFAULT_SETTINGS = { direction: 'lr', speed: 'mid', scale: 'major', timbre: 'piano', register: 'mid', density: 'standard', loop: false };

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = m => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);

// 第一步：像素特徵（每張圖只算一次）
export function analyzePixels(source) {
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, N, N);                  // 透明背景當白紙
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N).data;
  const L = new Float32Array(N * N), H = new Float32Array(N * N), S = new Float32Array(N * N), E = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) {
    const [h, s, l] = rgbToHsl(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    L[i] = l; H[i] = h; S[i] = s * (1 - Math.abs(2 * l - 1));     // 太亮或太暗時飽和度不可靠
  }
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {  // Sobel 邊緣
    const k = y * N + x, a = i => L[i];
    const gx = a(k - N + 1) + 2 * a(k + 1) + a(k + N + 1) - a(k - N - 1) - 2 * a(k - 1) - a(k + N - 1);
    const gy = a(k + N - 1) + 2 * a(k + N) + a(k + N + 1) - a(k - N - 1) - 2 * a(k - N) - a(k - N + 1);
    E[k] = Math.hypot(gx, gy);
  }
  const sorted = Float32Array.from(L).sort(), bg = sorted[Math.floor(sorted.length / 2)];   // 中位數＝紙張底色
  return { L, H, S, E, bg };
}

// 第二步：依掃描方向切成「步 × 音高格」
export function buildGrid(px, direction) {
  const cells = [];
  for (let s = 0; s < STEPS; s++) {
    const col = [];
    for (let r = 0; r < ROWS; r++) {
      let x0, x1, y0, y1;
      const sw = N / STEPS, rh = N / ROWS;
      if (direction === 'tb') { y0 = s * sw; y1 = y0 + sw; x0 = (ROWS - 1 - r) * rh; x1 = x0 + rh; }  // 由上往下掃：左低右高
      else { const ss = direction === 'rl' ? STEPS - 1 - s : s; x0 = ss * sw; x1 = x0 + sw; y0 = r * rh; y1 = y0 + rh; }
      let n = 0, ink = 0, con = 0, edge = 0, sat = 0, hx = 0, hy = 0;
      for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) {
        const k = y * N + x, dl = Math.abs(px.L[k] - px.bg);
        n++; con += dl; edge += px.E[k];
        if (dl > .18 || (px.S[k] > .3 && dl > .06)) {
          ink++; sat += px.S[k];
          const w = px.S[k], a = px.H[k] * Math.PI / 180; hx += Math.cos(a) * w; hy += Math.sin(a) * w;
        }
      }
      const cov = ink / n, satM = ink ? sat / ink : 0, edgeN = clamp(edge / n / .6, 0, 1);
      col.push({
        cov, con: con / n, edge: edgeN, sat: satM, hue: ((Math.atan2(hy, hx) * 180 / Math.PI) + 360) % 360,
        sal: .5 * cov + .3 * edgeN + .2 * cov * clamp(satM * 2, 0, 1), rect: { x0, x1, y0, y1 },
      });
    }
    cells.push(col);
  }
  return cells;
}

const voiceOf = cell => cell.sat < .18 ? 'neutral' : (cell.hue < 50 || cell.hue >= 300) ? 'warm' : cell.hue < 170 ? 'green' : 'cool';

// 第三步：樂譜
export function compose(cells, st) {
  const scale = SCALES[st.scale].steps, base = REGISTERS[st.register].base, dens = DENSITIES[st.density], stepSec = SPEEDS[st.speed].sec;
  const pitch = idx => base + 12 * Math.floor(idx / scale.length) + scale[idx % scale.length];
  const notes = [], active = new Map();     // 音高格 → 正在延長的音
  let chords = 0;
  for (let s = 0; s < STEPS; s++) {
    const col = cells[s], prev = cells[s - 1];
    // 局部最高點（同一高度的平台只取一個）
    const peaks = [];
    for (let r = 0; r < ROWS; r++) {
      const v = col[r].sal;
      if (v < dens.thr) continue;
      if ((r > 0 && col[r - 1].sal > v) || (r < ROWS - 1 && col[r + 1].sal > v) || (r > 0 && col[r - 1].sal === v)) continue;
      let top = r, bot = r;                                    // 色塊範圍
      while (top > 0 && col[top - 1].sal >= v * .7 && col[top - 1].sal >= dens.thr) top--;
      while (bot < ROWS - 1 && col[bot + 1].sal >= v * .7 && col[bot + 1].sal >= dens.thr) bot++;
      peaks.push({ r, v, span: bot - top + 1, center: Math.round((top + bot) / 2) });
    }
    peaks.sort((a, b) => b.v - a.v || a.r - b.r);
    const chosen = [];
    for (const p of peaks) {
      if (chosen.length >= dens.voices) break;
      if (chosen.some(q => Math.abs(q.center - p.center) < 2)) continue;  // 太近的不要同時響
      chosen.push(p);
    }
    const kept = new Set();
    for (const p of chosen) {
      const cell = col[p.center], row = p.center;
      const before = prev ? prev[row].cov : 0, rise = cell.cov - before;
      let cont = null;
      for (const dr of [0, -1, 1]) { const a = active.get(row + dr); if (a) { cont = a; break; } }
      const retrigger = rise > .25 || cell.edge > .55 && (prev ? prev[row].edge < cell.edge - .2 : true);
      if (cont && !retrigger && cont.dur < 8) { cont.dur++; kept.add(cont); continue; }
      const idx = ROWS - 1 - row;
      const n = {
        step: s, dur: 1, row, idx, midi: pitch(idx), vel: clamp(.3 + clamp(cell.con * 1.8, 0, 1) * .55 + cell.cov * .15, 0, 1),
        voice: voiceOf(cell), bright: clamp(cell.sat * 1.6, 0, 1), chord: false,
      };
      notes.push(n); kept.add(n);
      if (p.span >= 3 && st.scale !== 'chromatic') {           // 色塊＝順階三和弦
        chords++;
        for (const k of [2, 4]) notes.push({ ...n, idx: idx + k, midi: pitch(idx + k), vel: n.vel * .55, chord: true, parent: n });
      }
    }
    active.clear();
    for (const n of kept) active.set(n.row, n);
  }
  for (const n of notes) if (n.parent) n.dur = n.parent.dur, delete n.parent;
  // 低音：每 8 步依墨色重心選 I、IV、V、vi
  const diat = st.scale === 'minor' ? SCALES.minor.steps : SCALES.major.steps;
  for (let bar = 0; bar < STEPS / 8; bar++) {
    let w = 0, cy = 0;
    for (let s = bar * 8; s < bar * 8 + 8; s++) for (let r = 0; r < ROWS; r++) { const v = cells[s][r].cov; w += v; cy += v * r; }
    const mean = w / (8 * ROWS);
    if (mean < .02) continue;
    const deg = [4, 5, 3, 0][clamp(Math.floor(cy / w / ROWS * 4), 0, 3)];
    notes.push({ step: bar * 8, dur: 8, row: -1, midi: base - 12 + diat[deg], vel: clamp(.35 + mean * 1.5, 0, .85), voice: 'bass', bright: 0, chord: false, bass: true });
  }
  notes.sort((a, b) => a.step - b.step || a.midi - b.midi);
  for (const n of notes) { n.time = n.step * stepSec; n.durSec = n.dur * stepSec * .95; }
  return { notes, stepSec, steps: STEPS, total: STEPS * stepSec, chords };
}

const HUE_NAMES = [[15, '紅'], [45, '橙'], [70, '黃'], [170, '綠'], [200, '青'], [260, '藍'], [300, '紫'], [345, '粉紅'], [360, '紅']];
export function stats(px, cells, score) {
  let cov = 0, sat = 0, edge = 0, n = 0, hx = 0, hy = 0, lsum = 0;
  for (const col of cells) for (const c of col) { cov += c.cov; edge += c.edge; sat += c.sat * c.cov; n++; const a = c.hue * Math.PI / 180; hx += Math.cos(a) * c.sat * c.cov; hy += Math.sin(a) * c.sat * c.cov; }
  for (const l of px.L) lsum += l;
  const melodic = score.notes.filter(x => !x.bass && !x.chord), mids = melodic.map(x => x.midi);
  const hue = (Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360, satM = cov ? sat / cov : 0;
  return {
    ink: cov / n, brightness: lsum / px.L.length, saturation: satM, edges: edge / n,
    hueName: satM < .15 ? '無彩（黑白灰）' : HUE_NAMES.find(([d]) => hue < d)[1],
    notes: melodic.length, chords: score.chords, bass: score.notes.filter(x => x.bass).length,
    range: mids.length ? noteName(Math.min(...mids)) + '～' + noteName(Math.max(...mids)) : '—',
    longNotes: melodic.filter(x => x.dur >= 3).length,
  };
}
