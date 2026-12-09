// 復原／重做：每一筆只記錄「被改到的矩形範圍」改前與改後的像素，
// 比每次存整張畫布省很多記憶體（平板記憶體有限）。
export class History {
  constructor(ctx, size, { maxSteps = 40, maxBytes = 160e6, onChange = () => {} } = {}) {
    this.ctx = ctx; this.size = size; this.maxSteps = maxSteps; this.maxBytes = maxBytes; this.onChange = onChange;
    this.before = document.createElement('canvas');
    this.before.width = this.before.height = size;
    this.bctx = this.before.getContext('2d');
    this.undoStack = []; this.redoStack = []; this.box = null; this.open = false;
  }
  begin() {
    this.bctx.clearRect(0, 0, this.size, this.size);
    this.bctx.drawImage(this.ctx.canvas, 0, 0);
    this.box = null; this.open = true;
  }
  extend(x, y, r = 0) { // 筆刷每畫一下就回報影響範圍
    if (!this.open) return;
    const b = this.box;
    if (!b) this.box = { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
    else { b.x0 = Math.min(b.x0, x - r); b.y0 = Math.min(b.y0, y - r); b.x1 = Math.max(b.x1, x + r); b.y1 = Math.max(b.y1, y + r); }
  }
  commit() {
    if (!this.open) return;
    this.open = false;
    const b = this.box;
    if (!b) return;
    const x = Math.max(0, Math.floor(b.x0) - 2), y = Math.max(0, Math.floor(b.y0) - 2);
    const w = Math.min(this.size, Math.ceil(b.x1) + 2) - x, h = Math.min(this.size, Math.ceil(b.y1) + 2) - y;
    if (w <= 0 || h <= 0) return;
    const step = { x, y, before: this.bctx.getImageData(x, y, w, h), after: this.ctx.getImageData(x, y, w, h) };
    step.bytes = w * h * 8;
    this.undoStack.push(step);
    this.redoStack = [];
    let total = this.undoStack.reduce((s, k) => s + k.bytes, 0);
    while (this.undoStack.length > this.maxSteps || (total > this.maxBytes && this.undoStack.length > 1)) total -= this.undoStack.shift().bytes;
    this.onChange();
  }
  clear() { // 清空也可以復原
    this.begin();
    this.ctx.clearRect(0, 0, this.size, this.size);
    this.extend(0, 0); this.extend(this.size, this.size);
    this.commit();
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.ctx.putImageData(s.before, s.x, s.y);
    this.redoStack.push(s); this.onChange(); return true;
  }
  redo() {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.ctx.putImageData(s.after, s.x, s.y);
    this.undoStack.push(s); this.onChange(); return true;
  }
  reset() { this.undoStack = []; this.redoStack = []; this.onChange(); }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}
