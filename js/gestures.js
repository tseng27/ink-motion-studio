// 手勢狀態機：把每一幀的手部節點變成「畫筆手」與「調色手」的動作。
// 追蹤結構沿用 ink-strings：手腕位置配對同一隻手、自適應平滑、捏合 .28 開始／.48 放開、0.3 秒遺失寬限。
//
// 畫筆手（慣用手）               調色手（非慣用手）
//   提筆 ──張開手指──▶ 落筆          待命（手掌張開，不顯示面板）
//    ▲                  │             │ 握拳 0.5 秒
//    └────握拳──────────┘             ▼
//   （新出現的手一律從提筆開始，      調色盤開啟：食指移動＝選擇、捏合＝確認
//     要先握拳一次才會落筆）          再握拳 0.5 秒或選「關閉」＝收起
import { clamp } from './util.js';

const PINCH_ON = .28, PINCH_OFF = .48, LOST_MS = 300, HOLD_MS = 500;
const TIPS = [[8, 6], [12, 10], [16, 14], [20, 18]];   // 指尖、第二關節

export class GestureController {
  constructor(h) {
    this.h = h;                       // 由 app.js 提供的動作與座標換算
    this.tracks = []; this.nextId = 1; this.aspect = 4 / 3;
    this.dominant = 'right';          // 慣用手
    this.penMode = 'fist';            // 'fist'＝握拳提筆、張開落筆；'pinch'＝捏合才畫
    this.oneHand = false;
    this.penLabel = null;             // 校準後：MediaPipe 給慣用手的標籤
    this.calib = null;
  }
  // 沒校準時的預設：前鏡頭原始影像未翻轉，MediaPipe 的左右標籤剛好相反
  get penLabelNow() { return this.penLabel || (this.dominant === 'right' ? 'Left' : 'Right'); }

  d(a, b) { return Math.hypot((a.x - b.x) * this.aspect, a.y - b.y); }

  shape(p) {
    const palm = this.d(p[0], p[9]) || 1e-3;
    let curled = 0, extended = 0;
    for (const [tip, pip] of TIPS) {
      const t = this.d(p[0], p[tip]), j = this.d(p[0], p[pip]);
      if (t < j) curled++;
      else if (t > j * 1.15) extended++;
    }
    return { palm, curled, extended, fist: curled === 4, gap: this.d(p[4], p[8]) / palm };
  }

  update(hands, now) {
    // 1. 配對：用手腕位置找回上一幀的同一隻手
    const free = new Set(this.tracks);
    for (const hand of hands) {
      let t = null, best = .25;
      for (const o of free) { const dd = this.d(o.pts[0], hand.pts[0]); if (dd < best) { best = dd; t = o; } }
      if (t) {
        free.delete(t);
        t.pts = hand.pts.map((p, i) => {             // 自適應平滑：動得慢就多平滑（防抖），動得快就跟緊
          const q = t.pts[i], a = Math.min(1, .3 + this.d(p, q) / .06);
          return { x: q.x + (p.x - q.x) * a, y: q.y + (p.y - q.y) * a };
        });
      } else {
        t = { id: this.nextId++, pts: hand.pts, votes: [], age: 0, role: null, fistN: 0, openN: 0, state: 'lift', sawFist: false, pinch: false };
        this.tracks.push(t);
      }
      t.seen = now; t.age++;
      t.votes.push(hand.label); if (t.votes.length > 12) t.votes.shift();
      t.fresh = true;
    }
    for (const t of [...this.tracks]) {
      if (now - t.seen > LOST_MS) { this.drop(t); continue; }
    }
    if (this.calib) this.calibrateStep(hands, now);
    this.assignRoles();
    for (const t of this.tracks) {
      if (!t.fresh) continue;                           // 這一幀沒看到：維持原狀（寬限期）
      t.fresh = false;
      const s = this.shape(t.pts);
      t.shapeInfo = s;
      t.fistN = s.fist ? t.fistN + 1 : 0;
      t.openN = !s.fist && s.extended >= 2 ? t.openN + 1 : 0;
      if (t.role === 'pen') this.pen(t, s, now); else this.aux(t, s, now);
    }
  }

  drop(t) {
    if (t.state === 'down') this.h.penUp();
    this.tracks.splice(this.tracks.indexOf(t), 1);
  }

  majority(t) {
    let l = 0; for (const v of t.votes) if (v === 'Left') l++; else if (v === 'Right') l--;
    return l > 0 ? 'Left' : l < 0 ? 'Right' : t.votes.at(-1);
  }

  assignRoles() {
    const ts = this.tracks;
    if (this.oneHand) { ts.forEach((t, i) => t.role = i === 0 ? 'pen' : 'ignore'); return; }
    const penL = this.penLabelNow;
    if (ts.length === 1) {
      const t = ts[0];
      if (t.state !== 'down') t.role = this.majority(t) === penL ? 'pen' : 'aux';
      return;
    }
    if (ts.length >= 2) {
      const [a, b] = ts, la = this.majority(a), lb = this.majority(b);
      let pen;
      if (a.state === 'down') pen = a;                       // 正在畫的手不要中途換角色
      else if (b.state === 'down') pen = b;
      else if (la !== lb) pen = la === penL ? a : b;
      else pen = (this.dominant === 'right') === (a.pts[0].x > b.pts[0].x) ? a : b;  // 標籤相同時看左右位置
      for (const t of ts) {
        const role = t === pen ? 'pen' : t === a || t === b ? 'aux' : 'ignore';
        if (t.role === 'pen' && role !== 'pen' && t.state === 'down') { this.h.penUp(); t.state = 'lift'; }
        t.role = role;
      }
    }
  }

  palmPoint(p) { return { x: (p[0].x + p[5].x + p[9].x + p[17].x) / 4 * .35 + (p[5].x + p[9].x) / 2 * .65, y: (p[0].y + p[5].y + p[9].y + p[17].y) / 4 * .35 + (p[5].y + p[9].y) / 2 * .65 }; }

  pen(t, s, now) {
    const p = t.pts, h = this.h;
    const blocked = h.paletteIsOpen() || !h.canDraw() || t.age < 3;
    let aim, pressure = 1, spread = false, wantDown;
    if (this.penMode === 'pinch') {
      const was = t.pinch;
      t.pinch = !s.fist && (was ? s.gap < PINCH_OFF : s.gap < PINCH_ON && t.age > 2);
      aim = { x: (p[4].x + p[8].x) / 2, y: (p[4].y + p[8].y) / 2 };
      wantDown = t.pinch;
    } else {
      aim = this.palmPoint(p);
      if (t.fistN >= 2) t.sawFist = true;
      wantDown = t.state === 'down' ? t.fistN < 2 : (t.sawFist && t.openN >= 3);
      const f = clamp((s.gap - .15) / .7, 0, 1);               // 拇指食指越近越細
      t.size = t.size == null ? f : t.size * .7 + f * .3;
      pressure = .12 + t.size * .98;
      spread = s.extended === 4 && s.gap > .85;               // 五指張開＝散鋒
    }
    const c = h.mapPen(aim.x, aim.y);
    t.cursor = c; t.pressure = pressure; t.spread = spread;
    const pt = { x: c.x, y: c.y, t: now, pressure, spread };
    if (t.state === 'down') {
      if (!wantDown || blocked || !c.inside) {
        h.penUp(); t.state = 'lift';
        if (!c.inside || blocked) t.sawFist = false;            // 出界或開面板後，要再握拳一次才能落筆
      } else h.penMove(pt);
    } else if (wantDown && !blocked && c.inside) {
      t.state = 'down'; h.penDown(pt);
    }
  }

  aux(t, s, now) {
    const h = this.h, open = h.paletteIsOpen();
    t.nonFist = s.fist ? 0 : (t.nonFist || 0) + 1;
    if (s.fist) t.fistSince ??= now;
    else if (t.nonFist >= 2) t.fistSince = null;              // 允許 1 幀誤判，握拳計時不會一直重來
    if (t.openN >= 3) t.needRelease = false;
    t.charge = 0;
    if (t.fistSince != null && !t.needRelease) {
      t.charge = clamp((now - t.fistSince) / HOLD_MS, 0, 1);
      if (t.charge >= 1) { t.needRelease = true; t.charge = 0; open ? h.paletteClose() : h.paletteOpen(); }
    }
    t.cursor = h.mapScreen(t.pts[8].x, t.pts[8].y);
    if (open && !s.fist) {
      const was = t.pinch;
      t.pinch = was ? s.gap < PINCH_OFF : s.gap < PINCH_ON && s.curled < 4;
      const aim = t.pinch ? h.mapScreen((t.pts[4].x + t.pts[8].x) / 2, (t.pts[4].y + t.pts[8].y) / 2) : t.cursor;
      t.cursor = aim;
      const el = h.paletteHover(aim.x, aim.y);
      if (t.pinch && !was && el) h.paletteClick(el);
    } else { t.pinch = false; if (open) h.paletteHover(-1, -1); }
  }

  // 校準：只舉起慣用手約 1 秒，記下 MediaPipe 給它的左右標籤
  calibrate(done) { this.calib = { labels: [], since: null, done, start: performance.now() }; }
  calibrateStep(hands, now) {
    const c = this.calib;
    if (now - c.start > 15000) { this.calib = null; c.done(false, '逾時：沒有看清楚一隻手。'); return; }
    if (hands.length !== 1) { c.labels = []; c.since = null; return; }
    c.since ??= now; c.labels.push(hands[0].label);
    c.progress = clamp((now - c.since) / 1200, 0, 1);
    if (c.progress >= 1) {
      const l = c.labels.filter(x => x === 'Left').length, r = c.labels.length - l;
      this.penLabel = l >= r ? 'Left' : 'Right';
      this.calib = null;
      for (const t of this.tracks) t.votes = [];
      c.done(true);
    }
  }
  get calibrating() { return this.calib; }
  reset() { for (const t of [...this.tracks]) this.drop(t); }
}
