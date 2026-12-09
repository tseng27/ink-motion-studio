// 觸控、觸控筆、滑鼠畫圖。一次只接受一個指頭，觸控筆優先（手掌誤觸會被忽略）。
import { clamp } from './util.js';

export function attachPointer(board, target, { canDraw, down, move, up }) {
  let active = null, last = null, penSeen = false;
  const toPoint = e => {
    const p = board.toArt(e.clientX, e.clientY), t = e.timeStamp || performance.now();
    let pressure;
    if (e.pointerType === 'pen' && e.pressure > 0) pressure = clamp(.25 + e.pressure * 1.1, .25, 1.2);
    else { // 手指與滑鼠沒有壓力：用速度模擬，慢＝重、快＝輕
      const v = last ? Math.hypot(p.x - last.x, p.y - last.y) / Math.max(1, t - last.t) * 1000 : 0;
      pressure = clamp(1.1 - v / 2800, .5, 1.1);
    }
    last = { x: p.x, y: p.y, t };
    return { x: p.x, y: p.y, t, pressure, spread: false };
  };
  target.addEventListener('pointerdown', e => {
    if (!canDraw()) return;
    if (e.pointerType === 'pen') penSeen = true;
    if (active !== null) return;
    if (penSeen && e.pointerType === 'touch') return;  // 用觸控筆時忽略手掌
    if (e.button > 0) return;
    e.preventDefault();
    active = e.pointerId; last = null;
    target.setPointerCapture(e.pointerId);
    down(toPoint(e));
  });
  target.addEventListener('pointermove', e => {
    if (e.pointerId !== active) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (list.length ? list : [e])) move(toPoint(ev));
  });
  const finish = e => {
    if (e.pointerId !== active) return;
    active = null; up();
  };
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', finish);
  target.addEventListener('contextmenu', e => e.preventDefault());
  return { cancel() { if (active !== null) { active = null; up(); } } };
}
