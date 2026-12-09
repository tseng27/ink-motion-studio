// 筆刷引擎：水墨毛筆、暈染筆、彩色筆、抽象筆刷、橡皮擦
// 觸控、滑鼠、手勢都把點交給這裡：begin(點, 設定) → move(點)… → end()
// 點的格式：{ x, y, t(毫秒), pressure(粗細倍率 0.1–1.2), spread(五指張開＝散鋒) }
import { clamp, rgba, seededRandom, shiftColor, softSprite } from './util.js';

export const TOOLS = [
  { id: 'ink', name: '水墨毛筆', icon: '🖌️' },
  { id: 'wash', name: '暈染筆', icon: '💧' },
  { id: 'pen', name: '彩色筆', icon: '🖍️' },
  { id: 'abstract', name: '抽象筆刷', icon: '✳️' },
  { id: 'eraser', name: '橡皮擦', icon: '🧽' },
];

export class BrushEngine {
  constructor(ctx, history) { this.ctx = ctx; this.history = history; this.active = false; }

  begin(pt, o) {
    // o: { tool, rgb, size(半徑，畫布像素), density 濃淡 0–1, wetness 乾濕 0–1, opacity 0–1, seed }
    this.o = o; this.rng = seededRandom(o.seed || 1); this.active = true;
    this.last = { ...pt, w: this.widthAt(pt) }; this.prev = null;
    this.speed = 0; this.travel = 0; this.travel2 = 0; this.sinceStamp = 0; this.carry = 0; this.lastN = null; this.anchor = null;
    if (o.tool === 'ink') {
      const K = clamp(Math.round(o.size / 2.2), 8, 28);
      this.bristles = Array.from({ length: K }, (_, i) => ({
        o: -1 + (2 * (i + .5)) / K + (this.rng() - .5) * (.5 / K),
        load: .75 + this.rng() * .25, wob: 0, on: true,
      }));
    }
    this.history.begin();
  }

  widthAt(pt) { return Math.max(.6, this.o.size * (pt.pressure ?? 1)); }

  move(pt) {
    if (!this.active) return;
    const a = this.last, dt = Math.max(1, pt.t - a.t), len = Math.hypot(pt.x - a.x, pt.y - a.y);
    if (len < .4) return;
    this.speed = this.speed * .7 + (len / dt) * 1000 * .3;         // 畫布像素／秒
    const b = { ...pt, w: a.w * .6 + this.widthAt(pt) * .4 };       // 粗細也平滑，避免忽粗忽細
    this.travel += len;
    const ctx = this.ctx;
    ctx.save();
    switch (this.o.tool) {
      case 'ink': this.ink(a, b, len); break;
      case 'wash': this.wash(a, b, len); break;
      case 'pen': this.pen(a, b); break;
      case 'abstract': this.abstract(a, b, len); break;
      case 'eraser': this.eraser(a, b); break;
    }
    ctx.restore();
    this.prev = a; this.last = b;
  }

  end() {
    if (!this.active) return;
    if (this.travel < 2) this.dot(this.last);                       // 點一下也有痕跡
    this.active = false;
    this.history.commit();
  }

  /* ---------- 水墨毛筆：一根根筆毛分開畫，墨量會用完，速度快就飛白 ---------- */
  ink(a, b, len) {
    // 手勢一幀可能移動很遠：切成小段再畫，線條才圓順、不會一格一格
    const seg = Math.max(2, Math.min(a.w, b.w) * .45), n = Math.max(1, Math.ceil(len / seg));
    let p = a;
    for (let i = 1; i <= n; i++) {
      const u = i / n, q = { ...b, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, w: a.w + (b.w - a.w) * u };
      this.inkSeg(p, q, len / n);
      p = q;
    }
  }

  inkSeg(a, b, len) {
    const o = this.o, ctx = this.ctx, r = this.rng;
    const dx = (b.x - a.x) / len, dy = (b.y - a.y) / len, n = { x: -dy, y: dx };
    const n0 = this.lastN || n; this.lastN = n;
    const dry = 1 - o.wetness, sp = clamp(this.speed / 5000, 0, 1);
    this.travel2 = (this.travel2 || 0) + len;
    const ramp = clamp(this.travel2 / (o.size * 1.2), .35, 1);          // 起筆較細
    const spread = b.spread ? 1.8 : 1;
    const base = o.opacity * (.16 + .84 * o.density);
    const K = this.bristles.length, lw = Math.max(.8, (b.w * 2 / K) * (b.spread ? .9 : 1.6));
    const wa = a.w * ramp * spread, wb = b.w * ramp * spread;
    ctx.lineCap = 'butt';
    ctx.lineWidth = lw;
    for (const br of this.bristles) {
      br.load = Math.max(0, br.load - len * dry * .00035 * (.5 + r()));
      // 飛白：筆毛「斷」或「接」都會持續一段距離，形成乾擦的長條，而不是虛線
      const skip = clamp(dry * (sp * .85 + (1 - br.load) * .9) - .12, 0, .95), k = len / Math.max(4, b.w);
      if (br.on ? r() < skip * .35 * k : r() < (1 - skip) * .6 * k) br.on = !br.on;
      if (!br.on) continue;
      br.wob = clamp(br.wob + (r() - .5) * .03, -.08, .08);
      const wob = br.wob;
      ctx.strokeStyle = rgba(o.rgb, base * (.4 + .6 * br.load) * .8);
      ctx.beginPath();
      ctx.moveTo(a.x + n0.x * (br.o + wob) * wa, a.y + n0.y * (br.o + wob) * wa);
      ctx.lineTo(b.x + n.x * (br.o + wob) * wb, b.y + n.y * (br.o + wob) * wb);
      ctx.stroke();
    }
    // 濕筆：筆畫下方有一層淡淡的墨暈
    this.sinceStamp += len;
    if (o.wetness > .2 && this.sinceStamp > b.w * .5) {
      this.sinceStamp = 0;
      const s = b.w * (2.2 + o.wetness * 1.6) * spread;
      ctx.globalAlpha = .06 * o.wetness * base;
      ctx.drawImage(softSprite(o.rgb), b.x - s / 2, b.y - s / 2, s, s);
      ctx.globalAlpha = 1;
    }
    // 快速又濕：潑墨飛濺
    if (sp > .7 && o.wetness > .35 && r() < (sp - .7) * 1.6 * (len / Math.max(4, b.w))) this.splash(b, dx, dy, base);
    this.history.extend(b.x, b.y, b.w * spread * 3 + 4);
  }

  splash(p, dx, dy, alpha) {
    const ctx = this.ctx, r = this.rng, w = p.w;
    ctx.fillStyle = rgba(this.o.rgb, alpha * .85);
    for (let i = 0; i < 6; i++) {
      const d = w * (1 + r() * 4), side = (r() - .5) * w * 2.2, rad = w * (.04 + r() * r() * .25);
      const x = p.x + dx * d - dy * side, y = p.y + dy * d + dx * side;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, 7); ctx.fill();
    }
    this.history.extend(p.x, p.y, w * 6);
  }

  /* ---------- 暈染筆：很淡的柔邊墨點一層層疊，邊緣稍深 ---------- */
  wash(a, b, len) {
    const o = this.o, ctx = this.ctx, r = this.rng;
    const step = Math.max(2, b.w * .28);
    let d = this.carry || 0;
    for (; d < len; d += step) {
      const u = d / len, x = a.x + (b.x - a.x) * u, y = a.y + (b.y - a.y) * u;
      const s = b.w * 2 * (1 + o.wetness * .7) * (.85 + r() * .3) * (b.spread ? 1.5 : 1);
      const j = b.w * .18 * o.wetness;
      ctx.globalAlpha = o.opacity * .07 * (.35 + o.density);
      ctx.drawImage(softSprite(o.rgb, true), x - s / 2 + (r() - .5) * j, y - s / 2 + (r() - .5) * j, s, s);
      this.history.extend(x, y, s);
    }
    this.carry = d - len;                 // 下一個墨點還差多遠
  }

  /* ---------- 彩色筆：穩定、清楚的線，用中點平滑 ---------- */
  pen(a, b) {
    const ctx = this.ctx, o = this.o;
    const p0 = this.prev || a;
    const m0 = { x: (p0.x + a.x) / 2, y: (p0.y + a.y) / 2 }, m1 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ctx.strokeStyle = rgba(o.rgb, o.opacity * (.35 + .65 * o.density));
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, b.w * 1.2);
    ctx.beginPath(); ctx.moveTo(m0.x, m0.y); ctx.quadraticCurveTo(a.x, a.y, m1.x, m1.y); ctx.stroke();
    this.history.extend(b.x, b.y, b.w * 1.2 + 4);
    this.history.extend(a.x, a.y, b.w * 1.2 + 4);
  }

  /* ---------- 抽象筆刷：慢＝點、中速＝線、快＝色塊與飛濺 ---------- */
  abstract(a, b, len) {
    const ctx = this.ctx, o = this.o, r = this.rng;
    this.sinceStamp += len;
    const step = Math.max(6, o.size * .9);
    if (this.sinceStamp < step) return;
    this.sinceStamp = 0;
    const colors = [o.rgb, shiftColor(o.rgb, 35), shiftColor(o.rgb, -35), shiftColor(o.rgb, 180, -.15), [28, 26, 24]];
    const pick = () => colors[Math.floor(r() * colors.length)];
    const sp = this.speed, w = b.w, al = o.opacity * (.35 + .65 * o.density);
    const from = this.anchor || a; this.anchor = b;
    if (sp < 450) {                       // 點
      for (let i = 0, n = 1 + (r() * 3 | 0); i < n; i++) {
        ctx.fillStyle = rgba(pick(), al);
        const rad = w * (.2 + r() * .55);
        ctx.beginPath(); ctx.arc(b.x + (r() - .5) * w * 1.6, b.y + (r() - .5) * w * 1.6, rad, 0, 7); ctx.fill();
      }
    } else if (sp < 1600) {               // 線：幾條平行的線
      const dx = b.x - from.x, dy = b.y - from.y, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
      for (let i = 0, n = 2 + (r() * 2 | 0); i < n; i++) {
        const off = (i - (n - 1) / 2) * w * .55;
        ctx.strokeStyle = rgba(pick(), al); ctx.lineWidth = Math.max(1, w * (.12 + r() * .25)); ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(from.x + nx * off, from.y + ny * off); ctx.lineTo(b.x + nx * off, b.y + ny * off); ctx.stroke();
      }
    } else {                              // 色塊＋飛濺
      ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(Math.atan2(b.y - from.y, b.x - from.x) + (r() - .5) * .6);
      ctx.fillStyle = rgba(pick(), al * .85);
      if (r() < .5) ctx.fillRect(-w * 1.4, -w * .35, w * 2.8 * (.6 + r()), w * .7 * (.6 + r()));
      else { ctx.beginPath(); ctx.moveTo(0, -w * 1.2); ctx.lineTo(w * 1.1, w * .8); ctx.lineTo(-w * 1.1, w * .8); ctx.closePath(); ctx.fill(); }
      ctx.restore();
      ctx.fillStyle = rgba(pick(), al);
      for (let i = 0; i < 7; i++) { ctx.beginPath(); ctx.arc(b.x + (r() - .5) * w * 5, b.y + (r() - .5) * w * 5, w * (.03 + r() * .14), 0, 7); ctx.fill(); }
    }
    this.history.extend(b.x, b.y, w * 3.2);
    this.history.extend(from.x, from.y, w * 1.5);
  }

  eraser(a, b) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round'; ctx.lineWidth = b.w * 2.2; ctx.strokeStyle = '#000';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    this.history.extend(b.x, b.y, b.w * 1.2 + 2); this.history.extend(a.x, a.y, b.w * 1.2 + 2);
  }

  dot(p) {
    const ctx = this.ctx, o = this.o, w = p.w;
    ctx.save();
    if (o.tool === 'eraser') { ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(p.x, p.y, w * 1.1, 0, 7); ctx.fill(); }
    else if (o.tool === 'wash') { const s = w * 2.6; ctx.globalAlpha = o.opacity * .25; ctx.drawImage(softSprite(o.rgb, true), p.x - s / 2, p.y - s / 2, s, s); }
    else { ctx.fillStyle = rgba(o.rgb, o.opacity * (.3 + .7 * o.density)); ctx.beginPath(); ctx.arc(p.x, p.y, w * (o.tool === 'ink' ? .9 : .6), 0, 7); ctx.fill(); }
    ctx.restore();
    this.history.extend(p.x, p.y, w * 1.6);
  }
}
