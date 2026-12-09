// 共用小工具：數學、亂數、顏色、檔案下載
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const $ = id => document.getElementById(id);

// 可固定種子的亂數（mulberry32）：同一個種子永遠得到同一串數字
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgba = (rgb, a) => `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${a})`;

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > .5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  const f = t => {
    t = (t + 1) % 1;
    const q = l < .5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < .5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return s === 0 ? [l * 255, l * 255, l * 255] : [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
// 把顏色轉一點色相、調一點亮度，用來做同色系的變化
export function shiftColor(rgb, hueDeg, lightDelta = 0) {
  const [h, s, l] = rgbToHsl(...rgb);
  return hslToRgb(h + hueDeg, s, clamp(l + lightDelta, .05, .95));
}

// 用瀏覽器的下載功能存檔（不上傳任何地方）
export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(a.href); }, 10000);
}

// 柔邊圓形墨點貼圖，依顏色快取（暈染、濕筆共用）
const sprites = new Map();
export function softSprite(rgb, edge = false) {
  const key = rgb.join(',') + (edge ? 'e' : '');
  if (sprites.has(key)) return sprites.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  if (edge) { // 水彩邊緣較深
    gr.addColorStop(0, rgba(rgb, .45)); gr.addColorStop(.7, rgba(rgb, .5));
    gr.addColorStop(.9, rgba(rgb, .75)); gr.addColorStop(1, rgba(rgb, 0));
  } else {
    gr.addColorStop(0, rgba(rgb, 1)); gr.addColorStop(.5, rgba(rgb, .6)); gr.addColorStop(1, rgba(rgb, 0));
  }
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  if (sprites.size > 60) sprites.clear();
  sprites.set(key, c);
  return c;
}
