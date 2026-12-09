// 筆刷引擎（專業繪圖軟體的做法）
//  1. 筆尖印章：每種筆刷有自己的筆尖紋理（水墨＝一根根筆毛），沿著筆畫密集地「蓋章」，筆尖會跟著行筆方向轉。
//  2. 筆畫緩衝層：一筆畫在獨立圖層上，放開後才合併，所以同一筆自己重疊不會變深（像 Procreate、Krita 的「不透明度」）。
//  3. 動態：壓力（觸控筆／手指捏合距離／速度模擬）控制粗細，速度與墨量控制乾濕，起筆由細變粗。
//  4. 防抖：輸入點先平滑，再用曲線連起來，線條圓順。
//  5. 收筆效果：濕墨會暈開、暈染筆有水彩的深色邊緣。
// 點的格式：{ x, y, t(毫秒), pressure(粗細倍率 0.1–1.2), spread(五指張開＝散鋒) }
import { clamp, rgba, seededRandom, shiftColor } from './util.js';

export const TOOLS = [
  { id: 'ink', name: '水墨毛筆', icon: '🖌️' },
  { id: 'wash', name: '暈染筆', icon: '💧' },
  { id: 'pen', name: '彩色筆', icon: '🖍️' },
  { id: 'abstract', name: '抽象筆刷', icon: '✳️' },
  { id: 'eraser', name: '橡皮擦', icon: '🧽' },
];

const TIP = 128;
const mk = () => { const c = document.createElement('canvas'); c.width = c.height = TIP; return c; };

// 水墨筆尖：沿 x 軸（行筆方向）的一根根筆毛。dry＝乾筆，筆毛之間留白較多
function inkTip(rng, dry) {
  const c = mk(), g = c.getContext('2d'), n = 46;
  for (let i = 0; i < n; i++) {
    const y = 6 + (TIP - 12) * (i + rng() * .8) / n, edge = Math.abs(y - TIP / 2) / (TIP / 2);
    if (dry && rng() < .35 + edge * .45) continue;                       // 乾筆：筆毛分岔、邊緣先斷
    const len = TIP * (.42 + rng() * .25) * Math.sqrt(1 - edge * edge * .85);
    const a = (dry ? .55 : .75) + rng() * .25;
    g.strokeStyle = `rgba(0,0,0,${a})`; g.lineWidth = (dry ? .9 : 1.6) + rng() * 1.6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(TIP / 2 - len / 2, y); g.lineTo(TIP / 2 + len / 2, y + (rng() - .5) * 2); g.stroke();
  }
  if (!dry) {                                                            // 濕筆：筆毛之間有墨
    const gr = g.createRadialGradient(TIP / 2, TIP / 2, 0, TIP / 2, TIP / 2, TIP / 2);
    gr.addColorStop(0, 'rgba(0,0,0,.9)'); gr.addColorStop(.7, 'rgba(0,0,0,.6)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.save(); g.translate(TIP / 2, TIP / 2); g.scale(.55, 1); g.translate(-TIP / 2, -TIP / 2);
    g.beginPath(); g.arc(TIP / 2, TIP / 2, TIP / 2, 0, 7); g.fill(); g.restore();
  }
  return c;
}
// 暈染筆尖：柔邊、邊緣不規則
function washTip(rng) {
  const c = mk(), g = c.getContext('2d');
  for (let i = 0; i < 14; i++) {
    const r = TIP * (.32 + rng() * .14), x = TIP / 2 + (rng() - .5) * TIP * .16, y = TIP / 2 + (rng() - .5) * TIP * .16;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(0,0,0,.16)'); gr.addColorStop(.7, 'rgba(0,0,0,.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, TIP, TIP);
  }
  return c;
}
// 彩色筆筆尖：硬邊圓頭，帶一點紙紋顆粒
function penTip(rng) {
  const c = mk(), g = c.getContext('2d');
  g.fillStyle = '#000'; g.beginPath(); g.arc(TIP / 2, TIP / 2, TIP / 2 - 2, 0, 7); g.fill();
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 220; i++) { g.fillStyle = `rgba(0,0,0,${.15 + rng() * .35})`; g.fillRect(rng() * TIP, rng() * TIP, 1 + rng() * 2, 1 + rng() * 2); }
  return c;
}
function softTip() {
  const c = mk(), g = c.getContext('2d'), gr = g.createRadialGradient(TIP / 2, TIP / 2, 0, TIP / 2, TIP / 2, TIP / 2);
  gr.addColorStop(0, '#000'); gr.addColorStop(.6, 'rgba(0,0,0,.9)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, TIP, TIP); return c;
}
function tint(tip, rgb) {
  const c = mk(), g = c.getContext('2d');
  g.drawImage(tip, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = rgba(rgb, 1); g.fillRect(0, 0, TIP, TIP);
  return c;
}

export class BrushEngine {
  constructor(ctx, history, strokeCanvas) {
    this.ctx = ctx; this.history = history; this.active = false;
    this.buf = strokeCanvas; this.bctx = strokeCanvas.getContext('2d');
    this.soft = softTip();
  }

  begin(pt, o) {
    // o: { tool, rgb, size(半徑，畫布像素), density 濃淡 0–1, wetness 乾濕 0–1, opacity 0–1, seed, smooth }
    this.o = o; this.rng = seededRandom(o.seed || 1); this.active = true;
    const r = this.rng;
    this.tips = {
      ink: o.tool === 'ink' && { wet: tint(inkTip(r, false), o.rgb), dry: tint(inkTip(r, true), o.rgb) },
      wash: o.tool === 'wash' && tint(washTip(r), o.rgb),
      pen: o.tool === 'pen' && tint(penTip(r), o.rgb),
    };
    this.box = null; this.lastMid = null; this.travel = 0; this.carry = 0; this.speed = 0; this.angle = null; this.anchor = null;
    this.raw = { ...pt }; this.sm = { ...pt, w: this.widthAt(pt) }; this.p0 = null; this.p1 = { ...this.sm };
    this.direct = o.tool === 'eraser';
    this.target = this.direct ? this.ctx : this.bctx;
    if (!this.direct) {
      this.bctx.clearRect(0, 0, this.buf.width, this.buf.height);
      // 同一筆的最大濃度：淡墨比較淡；水墨與彩色筆由濃淡決定
      this.buf.style.opacity = this.strokeAlpha();
      this.buf.style.display = 'block';
    }
    this.history.begin();
  }
  strokeAlpha() { const o = this.o; return clamp(o.opacity * (o.tool === 'wash' ? .35 + .65 * o.density : .18 + .82 * o.density), .05, 1); }
  widthAt(pt) { return Math.max(.8, this.o.size * (pt.pressure ?? 1)); }
  extend(x, y, r) {
    const b = this.box;
    if (!b) this.box = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
    else { b.x0 = Math.min(b.x0, x - r); b.y0 = Math.min(b.y0, y - r); b.x1 = Math.max(b.x1, x + r); b.y1 = Math.max(b.y1, y + r); }
    this.history.extend(x, y, r);
  }

  move(pt) {
    if (!this.active) return;
    const dt = Math.max(1, pt.t - this.raw.t), d = Math.hypot(pt.x - this.raw.x, pt.y - this.raw.y);
    if (d < .3) return;
    this.speed = this.speed * .75 + (d / dt) * 1000 * .25;       // 畫布像素／秒
    this.raw = { ...pt };
    // 防抖：指數平滑（手勢比觸控更平滑一點）
    const k = this.o.smooth ?? .6, s = this.sm;
    const n = { ...pt, x: s.x + (pt.x - s.x) * k, y: s.y + (pt.y - s.y) * k, w: s.w + (this.widthAt(pt) - s.w) * .35 };
    this.sm = n;
    // 曲線：從前一段中點到這一段中點，以上一點為控制點
    this.p0 = this.p1; this.p1 = n;
    const a = this.p0, m0 = this.lastMid || a, m1 = { x: (a.x + n.x) / 2, y: (a.y + n.y) / 2, w: (a.w + n.w) / 2, spread: n.spread };
    this.lastMid = m1;
    this.curve(m0, a, m1);
  }

  curve(m0, c, m1) {
    const len = Math.hypot(c.x - m0.x, c.y - m0.y) + Math.hypot(m1.x - c.x, m1.y - c.y);
    if (len < .01) return;
    if (this.o.tool === 'abstract') { this.abstract(m0, m1, len); return; }
    const steps = Math.max(2, Math.ceil(len / 2));
    let prev = m0;
    for (let i = 1; i <= steps; i++) {
      const u = i / steps, v = 1 - u;
      const p = { x: v * v * m0.x + 2 * v * u * c.x + u * u * m1.x, y: v * v * m0.y + 2 * v * u * c.y + u * u * m1.y, w: m0.w + (m1.w - m0.w) * u, spread: m1.spread };
      this.walk(prev, p);
      prev = p;
    }
  }

  // 沿著一小段路，按間距蓋印章
  walk(a, b) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 0) return;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    this.angle = this.angle == null ? ang : this.angle + Math.atan2(Math.sin(ang - this.angle), Math.cos(ang - this.angle)) * .35;
    let d = this.carry;
    while (d <= len) {
      const u = d / len, p = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, w: a.w + (b.w - a.w) * u, spread: b.spread };
      const sp = this.stamp(p);
      d += sp;
    }
    this.carry = d - len;
    this.travel += len;
  }

  stamp(p) {
    const o = this.o, g = this.target, r = this.rng;
    const ramp = o.tool === 'ink' ? .82 + .28 * Math.exp(-this.travel / (o.size * .9))   // 水墨：起筆頓一下，再慢慢收細
      : clamp(.3 + this.travel / (o.size * 2.5), .3, 1);       // 其他：起筆由細變粗
    const w = p.w * ramp * (p.spread ? 1.7 : 1), D = w * 2;
    g.save();
    switch (o.tool) {
      case 'ink': {
        const sp = clamp(this.speed / 4500, 0, 1), dry = 1 - o.wetness;
        // 墨量：越畫越乾；越快越容易飛白
        const load = clamp(1 - this.travel * dry * .00018, 0, 1);
        const dryMix = clamp(dry * .55 + sp * .55 + (1 - load) * .8 - o.wetness * .25 + (p.spread ? .3 : 0), 0, 1);
        g.translate(p.x, p.y); g.rotate(this.angle || 0);
        const L = D * (p.spread ? .75 : .55);                              // 筆尖沿行筆方向較短
        g.globalAlpha = .4 * (1 - dryMix); if (g.globalAlpha > .01) g.drawImage(this.tips.ink.wet, -L / 2, -D / 2, L, D);
        g.globalAlpha = .6 * Math.max(dryMix, .12); g.drawImage(this.tips.ink.dry, -L / 2, -D / 2, L, D);
        g.restore();
        if (sp > .75 && o.wetness > .35 && r() < (sp - .75) * .5) this.splash(p, w);
        this.extend(p.x, p.y, w * 1.2);
        return Math.max(.8, D * .045);
      }
      case 'wash': {
        const j = w * .12 * (.5 + o.wetness);
        const S = D * (1 + o.wetness * .4) * (.9 + r() * .2);
        g.globalAlpha = .18; g.translate(p.x + (r() - .5) * j, p.y + (r() - .5) * j); g.rotate(r() * 6.28);
        g.drawImage(this.tips.wash, -S / 2, -S / 2, S, S);
        g.restore();
        this.extend(p.x, p.y, S * .6);
        return Math.max(1, D * .1);
      }
      case 'pen': {
        g.globalAlpha = .9; g.translate(p.x, p.y); g.rotate(this.angle || 0);
        g.drawImage(this.tips.pen, -w, -w, D, D);
        g.restore();
        this.extend(p.x, p.y, w + 2);
        return Math.max(.6, D * .06);
      }
      default: {                                                          // 橡皮擦：柔邊，直接擦手繪層
        g.globalCompositeOperation = 'destination-out'; g.globalAlpha = .6;
        g.drawImage(this.soft, p.x - w * 1.2, p.y - w * 1.2, w * 2.4, w * 2.4);
        g.restore();
        this.extend(p.x, p.y, w * 1.3);
        return Math.max(1, w * .25);
      }
    }
  }

  splash(p, w) {
    const g = this.target, r = this.rng, a = this.angle || 0, dx = Math.cos(a), dy = Math.sin(a);
    g.fillStyle = rgba(this.o.rgb, .9);
    for (let i = 0; i < 5; i++) {
      const d = w * (1.2 + r() * 3.5), side = (r() - .5) * w * 2, rad = w * (.04 + r() * r() * .22);
      const x = p.x + dx * d - dy * side, y = p.y + dy * d + dx * side;
      g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();
      this.extend(x, y, rad + 2);
    }
  }

  /* ---------- 抽象筆刷：慢＝點、中速＝線、快＝色塊與飛濺 ---------- */
  abstract(a, b, len) {
    const g = this.target, o = this.o, r = this.rng;
    this.carry += len; this.travel += len;
    const step = Math.max(6, o.size * .9);
    if (this.carry < step) return;
    this.carry = 0;
    const colors = [o.rgb, shiftColor(o.rgb, 35), shiftColor(o.rgb, -35), shiftColor(o.rgb, 180, -.15), [28, 26, 24]];
    const pick = () => colors[Math.floor(r() * colors.length)];
    const sp = this.speed, w = b.w, from = this.anchor || a; this.anchor = b;
    g.save();
    if (sp < 450) {
      for (let i = 0, n = 1 + (r() * 3 | 0); i < n; i++) {
        g.fillStyle = rgba(pick(), .85);
        g.beginPath(); g.arc(b.x + (r() - .5) * w * 1.6, b.y + (r() - .5) * w * 1.6, w * (.2 + r() * .55), 0, 7); g.fill();
      }
    } else if (sp < 1600) {
      const dx = b.x - from.x, dy = b.y - from.y, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l;
      for (let i = 0, n = 2 + (r() * 2 | 0); i < n; i++) {
        const off = (i - (n - 1) / 2) * w * .55;
        g.strokeStyle = rgba(pick(), .9); g.lineWidth = Math.max(1, w * (.12 + r() * .25)); g.lineCap = 'round';
        g.beginPath(); g.moveTo(from.x + nx * off, from.y + ny * off); g.lineTo(b.x + nx * off, b.y + ny * off); g.stroke();
      }
    } else {
      g.translate(b.x, b.y); g.rotate(Math.atan2(b.y - from.y, b.x - from.x) + (r() - .5) * .6);
      g.fillStyle = rgba(pick(), .8);
      if (r() < .5) g.fillRect(-w * 1.4, -w * .35, w * 2.8 * (.6 + r()), w * .7 * (.6 + r()));
      else { g.beginPath(); g.moveTo(0, -w * 1.2); g.lineTo(w * 1.1, w * .8); g.lineTo(-w * 1.1, w * .8); g.closePath(); g.fill(); }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = rgba(pick(), .9);
      for (let i = 0; i < 7; i++) { g.beginPath(); g.arc(b.x + (r() - .5) * w * 5, b.y + (r() - .5) * w * 5, w * (.03 + r() * .14), 0, 7); g.fill(); }
    }
    g.restore();
    this.extend(b.x, b.y, w * 3.2); this.extend(from.x, from.y, w * 1.5);
  }

  end() {
    if (!this.active) return;
    if (this.travel >= 1 && this.lastMid && this.o.tool !== 'abstract') this.curve(this.lastMid, this.p1, this.p1);   // 補上最後半段
    if (this.travel < 1) { const p = this.sm; this.travel = this.o.size * 3; if (this.o.tool === 'abstract') this.abstract(p, { ...p }, 1e3); else this.stamp(p); }
    this.active = false;
    if (!this.direct) this.merge();
    this.history.commit();
  }

  // 收筆：把筆畫緩衝層合併到手繪層，加上暈開、水彩邊緣
  merge() {
    const o = this.o, b = this.box, g = this.ctx, S = this.buf.width;
    if (b) {
      const pad = Math.ceil(o.size * .8 + 12);
      const x = clamp(Math.floor(b.x0) - pad, 0, S), y = clamp(Math.floor(b.y0) - pad, 0, S);
      const w = clamp(Math.ceil(b.x1) + pad, 0, S) - x, h = clamp(Math.ceil(b.y1) + pad, 0, S) - y;
      if (w > 0 && h > 0) {
        const A = this.strokeAlpha();
        g.save();
        if ((o.tool === 'ink' && o.wetness > .3) || o.tool === 'wash') {          // 濕墨暈開
          g.filter = `blur(${Math.round(2 + o.size * .12 * o.wetness)}px)`;
          g.globalAlpha = A * (o.tool === 'wash' ? .5 : .35 * o.wetness);
          g.drawImage(this.buf, x, y, w, h, x, y, w, h);
          g.filter = 'none';
        }
        g.globalAlpha = A;
        g.drawImage(this.buf, x, y, w, h, x, y, w, h);
        if (o.tool === 'wash') {                                                  // 水彩：顏料聚在邊緣，邊緣較深
          const t = document.createElement('canvas'); t.width = w; t.height = h;
          const tg = t.getContext('2d');
          tg.drawImage(this.buf, x, y, w, h, 0, 0, w, h);
          tg.globalCompositeOperation = 'destination-out';
          tg.filter = `blur(${Math.round(3 + o.size * .15)}px)`;
          tg.drawImage(this.buf, x, y, w, h, 0, 0, w, h);
          g.globalAlpha = Math.min(1, A * 1.3);
          g.drawImage(t, x, y);
        }
        g.restore();
        this.history.extend(x, y); this.history.extend(x + w, y + h);
      }
    }
    this.bctx.clearRect(0, 0, S, S);
    this.buf.style.display = 'none';
  }
}
