// 正方形作品畫布：三層 Canvas 疊在一起
//   music  音樂生成的底圖（聲音繪畫、混合創作）
//   paint  手繪圖層（觸控、手勢）
//   overlay 游標與提示，只顯示、不會匯出
export const ART_SIZE = 1600;

export class ArtBoard {
  constructor(container) {
    this.el = container;
    this.size = ART_SIZE;
    const make = cls => {
      const c = document.createElement('canvas');
      c.className = 'layer ' + cls;
      container.append(c);
      return c;
    };
    this.cam = make('cam'); this.music = make('music'); this.paint = make('paint'); this.stroke = make('stroke'); this.overlay = make('overlay');
    this.stroke.width = this.stroke.height = ART_SIZE; this.stroke.style.display = 'none';   // 正在畫的這一筆
    this.cam.width = this.cam.height = 800;            // 鏡像攝影機畫面：只顯示、不匯出
    this.camCtx = this.cam.getContext('2d');
    for (const c of [this.music, this.paint]) c.width = c.height = ART_SIZE;
    this.musicCtx = this.music.getContext('2d');
    this.paintCtx = this.paint.getContext('2d');
    this.overlayCtx = this.overlay.getContext('2d');
    this.bg = '#f3ecdf';
    this.show = { music: true, paint: true };
  }
  // 各模式顯示哪些圖層：身體繪畫只有手繪、聲音繪畫只有音樂、混合兩者都有
  setLayers(music, paint) {
    this.show = { music, paint };
    this.el.classList.toggle('hideMusic', !music); this.el.classList.toggle('hidePaint', !paint);
  }
  // 依可用空間把畫布縮放成最大的正方形
  fit(stage) {
    const pad = 16, w = stage.clientWidth - pad * 2, h = stage.clientHeight - pad * 2;
    const side = Math.max(120, Math.floor(Math.min(w, h)));
    this.el.style.width = this.el.style.height = side + 'px';
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.overlay.width = this.overlay.height = Math.round(side * dpr);
    this.overlayScale = this.overlay.width / ART_SIZE;
  }
  setBackground(color) { this.bg = color; this.el.style.background = color; }
  rect() { return this.el.getBoundingClientRect(); }
  toArt(clientX, clientY) {
    const r = this.rect();
    return { x: (clientX - r.left) * ART_SIZE / r.width, y: (clientY - r.top) * ART_SIZE / r.height };
  }
  // 合併圖層：輸出時用，不含攝影機與介面
  composite(outSize = ART_SIZE, withBackground = true) {
    const c = document.createElement('canvas');
    c.width = c.height = outSize;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if (withBackground) { g.fillStyle = this.bg; g.fillRect(0, 0, outSize, outSize); }
    if (this.show.music) g.drawImage(this.music, 0, 0, outSize, outSize);
    if (this.show.paint) g.drawImage(this.paint, 0, 0, outSize, outSize);
    return c;
  }
  isBlank() {
    const s = 64, c = this.composite(s, false), d = c.getContext('2d').getImageData(0, 0, s, s).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) return false;
    return true;
  }
}
