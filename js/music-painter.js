// 聲音繪畫：把音訊特徵變成點、線、面
//   音量 → 大小、透明度     低頻 → 厚重的面與色塊     中頻 → 曲線與結構
//   高頻 → 細線與粒子       起音 → 圓、點、飛濺       播放進度 → 「指揮點」走過整張畫面，逐步完成構圖
// 所有隨機選擇都來自固定種子：同一首歌、同樣設定，會得到相近的畫面。
import { clamp, rgba, seededRandom, softSprite, hexToRgb } from './util.js';

export const PALETTES = [
  { id: 'primary', name: '紅黃藍三原色', bg: '#f2ead8', colors: ['#d7262b', '#f2c12e', '#1f4e9c', '#1b1b1b', '#2f8f5b'] },
  { id: 'harbor', name: '海港藍調', bg: '#e8eef0', colors: ['#0b3c5d', '#328cc1', '#7ac4d6', '#d9b310', '#1d2731'] },
  { id: 'field', name: '稻田暖陽', bg: '#f6efdc', colors: ['#c4572b', '#e3a53a', '#7d9a3f', '#4a3b2a', '#f0d47a'] },
  { id: 'night', name: '夜市霓虹', bg: '#15131f', colors: ['#ff4f8b', '#ffd23f', '#3ee6c1', '#7b5cff', '#ffffff'] },
  { id: 'ink', name: '水墨淡彩', bg: '#f3ecdf', colors: ['#1c1a18', '#4b4845', '#8a8580', '#a8261c', '#3e6b5a'] },
];
export const STYLES = [
  { id: 'geo', name: '幾何構成' },
  { id: 'ink', name: '水墨律動' },
  { id: 'flow', name: '線條流動' },
];

export class MusicPainter {
  constructor(ctx, size) { this.ctx = ctx; this.size = size; this.frozen = false; this.configure({}); }
  configure({ style = 'geo', palette = 'primary', density = 1, seed = 2026 } = {}) {
    this.style = style; this.density = density; this.seed = seed | 0;
    this.palette = PALETTES.find(p => p.id === palette) || PALETTES[0];
    this.colors = this.palette.colors.map(hexToRgb);
    this.reset();
  }
  reset() {
    this.rng = seededRandom(this.seed);
    const r = this.rng;
    this.path = Array.from({ length: 7 }, () => ({ x: .15 + r() * .7, y: .15 + r() * .7 }));
    this.acc = { low: 0, mid: 0, high: 0 };
    this.lastCurve = null;
  }
  clear() { this.ctx.clearRect(0, 0, this.size, this.size); this.reset(); }
  color(i) { return this.colors[(i ?? Math.floor(this.rng() * this.colors.length)) % this.colors.length]; }

  conductor(p) { // Catmull-Rom 曲線上的位置
    const P = this.path, n = P.length - 1, s = clamp(p, 0, .9999) * n, i = Math.floor(s), u = s - i;
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(n, i + 2)];
    const f = (a, b, c, d) => .5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
    return { x: f(p0.x, p1.x, p2.x, p3.x) * this.size, y: f(p0.y, p1.y, p2.y, p3.y) * this.size };
  }

  step(f, dt) {
    if (this.frozen || !f || dt <= 0) return;
    dt = Math.min(dt, .1);
    const D = this.density, c = this.conductor(f.progress), vol = f.rms;
    this.acc.low += f.low ** 2 * D * 1.6 * dt;
    this.acc.mid += f.mid ** 2 * D * 3.5 * dt;
    this.acc.high += f.high ** 1.5 * D * 9 * dt;
    while (this.acc.low >= 1) { this.acc.low--; this.plane(c, f.low, vol); }
    while (this.acc.mid >= 1) { this.acc.mid--; this.curve(c, f.mid, vol); }
    let n = 0; while (this.acc.high >= 1 && n++ < 6) { this.acc.high--; this.detail(c, f.high, vol); }
    this.acc.high = Math.min(this.acc.high, 1);
    if (f.onset) this.accent(c, vol);
  }

  near(c, spread) { const r = this.rng; return { x: c.x + (r() - .5) * spread * this.size, y: c.y + (r() - .5) * spread * this.size }; }

  plane(c, e, vol) { // 低頻：面
    const g = this.ctx, r = this.rng, p = this.near(c, .55), s = (80 + e * 260) * (.6 + vol * .6);
    g.save(); g.translate(p.x, p.y); g.rotate((r() - .5) * 1.6);
    const col = this.color();
    if (this.style === 'ink') {
      g.globalAlpha = .12 + vol * .2; g.drawImage(softSprite(col, true), -s, -s, s * 2, s * 2);
    } else if (this.style === 'flow') {
      g.strokeStyle = rgba(col, .18 + vol * .2); g.lineWidth = s * .35; g.lineCap = 'round';
      g.beginPath(); g.arc(0, 0, s, r() * 6, r() * 6 + 1.2 + e * 1.5); g.stroke();
    } else {
      g.fillStyle = rgba(col, .25 + vol * .35);
      if (r() < .55) g.fillRect(-s / 2, -s * .3, s * (.8 + r() * .8), s * (.3 + r() * .4));
      else { g.beginPath(); g.moveTo(0, -s * .7); g.lineTo(s * .6, s * .5); g.lineTo(-s * .6, s * .5); g.closePath(); g.fill(); }
    }
    g.restore();
  }
  curve(c, e, vol) { // 中頻：線
    const g = this.ctx, r = this.rng, a = this.lastCurve && r() < .6 ? this.lastCurve : this.near(c, .4), b = this.near(c, .6);
    const k = this.near(c, .9), col = this.color();
    g.save(); g.lineCap = 'round';
    if (this.style === 'ink') {           // 粗細變化的毛筆線
      const steps = 18; let prev = a;
      for (let i = 1; i <= steps; i++) {
        const u = i / steps, x = (1 - u) ** 2 * a.x + 2 * (1 - u) * u * k.x + u * u * b.x, y = (1 - u) ** 2 * a.y + 2 * (1 - u) * u * k.y + u * u * b.y;
        g.strokeStyle = rgba(col, .55 + vol * .4); g.lineWidth = (2 + e * 14) * Math.sin(Math.PI * u) + 1;
        g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x, y); g.stroke(); prev = { x, y };
      }
    } else if (this.style === 'geo' && r() < .5) {
      g.strokeStyle = rgba(col, .7); g.lineWidth = 2 + e * 7;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    } else {
      g.strokeStyle = rgba(col, .45 + vol * .4); g.lineWidth = 1.5 + e * (this.style === 'flow' ? 9 : 5);
      g.beginPath(); g.moveTo(a.x, a.y); g.quadraticCurveTo(k.x, k.y, b.x, b.y); g.stroke();
    }
    g.restore();
    this.lastCurve = b;
  }
  detail(c, e, vol) { // 高頻：細節
    const g = this.ctx, r = this.rng, p = this.near(c, .8), col = this.color();
    if (this.style === 'geo' && r() < .4) {
      g.strokeStyle = rgba(col, .6); g.lineWidth = 1.2; const l = 12 + e * 40, t = r() * 3.14;
      g.beginPath(); g.moveTo(p.x - Math.cos(t) * l, p.y - Math.sin(t) * l); g.lineTo(p.x + Math.cos(t) * l, p.y + Math.sin(t) * l); g.stroke();
    } else {
      g.fillStyle = rgba(col, .4 + vol * .5);
      g.beginPath(); g.arc(p.x, p.y, 1.5 + e * 5 * r(), 0, 7); g.fill();
    }
  }
  accent(c, vol) { // 節奏事件：點與圓
    const g = this.ctx, r = this.rng, p = this.near(c, .35), s = 18 + vol * 90;
    if (this.style === 'ink') {
      g.fillStyle = rgba(this.color(0), .75);
      for (let i = 0; i < 10; i++) { g.beginPath(); g.arc(p.x + (r() - .5) * s * 2.4, p.y + (r() - .5) * s * 2.4, 1 + r() * r() * s * .25, 0, 7); g.fill(); }
      g.beginPath(); g.arc(p.x, p.y, s * .35, 0, 7); g.fill();
    } else if (this.style === 'flow') {
      g.strokeStyle = rgba(this.color(), .7); g.lineWidth = 2 + vol * 4; g.beginPath();
      for (let a = 0; a < 12; a += .2) { const rr = s * .08 * a; const x = p.x + Math.cos(a) * rr, y = p.y + Math.sin(a) * rr; a ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
    } else {                              // 同心圓
      const rings = 2 + (r() * 3 | 0);
      for (let i = rings; i > 0; i--) { g.fillStyle = rgba(this.color(), .85); g.beginPath(); g.arc(p.x, p.y, s * i / rings, 0, 7); g.fill(); }
    }
  }
}
