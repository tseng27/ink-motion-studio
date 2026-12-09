// INK MOTION STUDIO 主程式：畫面切換、創作室、手勢、音樂生成、匯出
import { $, clamp, hexToRgb, rgba, downloadBlob } from './js/util.js';
import { ArtBoard, ART_SIZE } from './js/artboard.js';
import { History } from './js/history.js';
import { BrushEngine, TOOLS } from './js/brushes.js';
import { attachPointer } from './js/pointer-input.js';
import { HandTracker } from './js/hand-tracker.js';
import { GestureController } from './js/gestures.js';
import { AudioAnalyzer } from './js/audio-analyzer.js';
import { MusicPainter, PALETTES, STYLES } from './js/music-painter.js';
import { ArtPlayer } from './js/art-player.js';

const COLORS = [
  ['濃墨', '#1c1a18'], ['淡墨', '#77716a'], ['朱紅', '#c0392b'], ['赭石', '#8c4a24'], ['藤黃', '#e0a526'], ['花青', '#1f5f8b'],
  ['石綠', '#3f8f6a'], ['胭脂', '#a3245a'], ['群青', '#2b3a9e'], ['橘', '#ee7b2f'], ['天藍', '#4fb3e8'], ['白', '#f7f3ea'],
];
const MODES = {
  draw: { name: '身體繪畫｜Gesture to Art' },
  music: { name: '聲音繪畫｜Music to Art' },
  mix: { name: '混合創作｜Music + Gesture' },
};
const PAPER = '#f3ecdf';
const store = {
  get(k, d) { try { const v = localStorage.getItem('ims-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ims-' + k, JSON.stringify(v)); } catch {} },
};

/* ---------- 狀態 ---------- */
const S = {
  mode: 'draw', tool: 'ink', color: '#1c1a18', size: 30, density: 85, wetness: 45, opacity: 100,
  hand: store.get('hand', null), penMode: store.get('penMode', 'fist'), oneHand: store.get('oneHand', false),
  maxCanvas: false,
};
let audioCtx = null;
const getAudio = () => (audioCtx ??= new (window.AudioContext || window.webkitAudioContext)());

/* ---------- 小工具 ---------- */
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 2600); }
function confirmBox(text) {
  return new Promise(ok => {
    const d = $('dlgConfirm'); $('confirmText').textContent = text;
    $('confirmYes').onclick = () => { d.close(); ok(true); };
    $('confirmNo').onclick = () => { d.close(); ok(false); };
    d.onclose = () => ok(false);
    d.showModal();
  });
}
document.addEventListener('click', e => {
  const open = e.target.closest('[data-open]'); if (open) $(open.dataset.open).showModal();
  const close = e.target.closest('[data-close]'); if (close) close.closest('dialog').close();
});

/* ---------- 畫布與筆刷 ---------- */
const board = new ArtBoard($('art'));
const history = new History(board.paintCtx, ART_SIZE, { onChange: updateButtons });
const brush = new BrushEngine(board.paintCtx, history);
const canDraw = () => S.mode === 'draw' || S.mode === 'mix';
let seedCounter = 1;
const brushOptions = () => ({
  tool: S.tool, rgb: hexToRgb(S.color), size: 2 + S.size * .9, density: S.density / 100, wetness: S.wetness / 100,
  opacity: S.opacity / 100, seed: (Date.now() ^ (seedCounter++ * 2654435761)) >>> 0,
});
let penOwner = null, touchUsed = false;   // 學生開始用手指畫，就收起「開啟攝影機」提示卡                // 'touch' 或 'hand'：同一時間只有一個來源在畫
const pen = {
  down(pt, who) { if (penOwner) return; penOwner = who; brush.begin(pt, brushOptions()); brush.move(pt); },
  move(pt, who) { if (penOwner === who) brush.move(pt); },
  up(who) { if (penOwner !== who) return; penOwner = null; brush.end(); },
};
const pointer = attachPointer(board, board.overlay, {
  canDraw: () => canDraw() && $('gpal').hidden,
  down: pt => { touchUsed = true; updateCamStart(); pen.down(pt, 'touch'); }, move: pt => pen.move(pt, 'touch'), up: () => pen.up('touch'),
});

function buildBrushPanel() {
  $('tools').innerHTML = TOOLS.map(t => `<button data-tool="${t.id}"><span>${t.icon}</span>${t.name}</button>`).join('');
  $('tools').onclick = e => { const b = e.target.closest('[data-tool]'); if (b) setTool(b.dataset.tool); };
  $('swatches').innerHTML = COLORS.map(([n, c]) => `<button class="sw" data-color="${c}" title="${n}" aria-label="${n}" style="background:${c}"></button>`).join('');
  $('swatches').onclick = e => { const b = e.target.closest('[data-color]'); if (b) setColor(b.dataset.color); };
  $('customColor').oninput = e => setColor(e.target.value);
  for (const k of ['size', 'density', 'wetness', 'opacity']) {
    const el = $(k); el.value = S[k];
    el.oninput = () => { S[k] = +el.value; showSliders(); };
  }
  showSliders();
}
function showSliders() {
  for (const k of ['size', 'density', 'wetness', 'opacity']) { const el = $(k); el.value = S[k]; el.nextElementSibling.textContent = S[k]; }
}
function setTool(t) {
  S.tool = t;
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
  refreshPalette(); updateHint();
}
function setColor(c) {
  S.color = c; $('customColor').value = c;
  if (S.tool === 'eraser') setTool('ink');
  for (const b of document.querySelectorAll('[data-color]')) b.classList.toggle('on', b.dataset.color === c);
  refreshPalette();
}

/* ---------- 手勢調色盤（握拳叫出；也可以用手指點） ---------- */
function buildPalette() {
  const g = $('gpalGrid'), step = (k, d, min, max) => () => { S[k] = clamp(S[k] + d, min, max); showSliders(); refreshPalette(); };
  g.innerHTML = '';
  const add = (html, cls, fn, attrs = {}) => { const b = document.createElement('button'); b.innerHTML = html; if (cls) b.className = cls; b.onclick = fn; Object.assign(b.dataset, attrs); g.append(b); return b; };
  const sep = t => { const d = document.createElement('div'); d.className = 'gsep'; d.textContent = t; g.append(d); };
  sep('筆刷種類');
  for (const t of TOOLS) add(`${t.icon}<br>${t.name}`, '', () => setTool(t.id), { gtool: t.id });
  sep('顏色');
  for (const [n, c] of COLORS.slice(0, 10)) { const b = add(n, 'gsw', () => setColor(c), { gcolor: c }); b.style.background = c; }
  sep('墨色濃淡・透明度・粗細');
  add('濃淡 －', '', step('density', -15, 5, 100)); add('濃淡 ＋', '', step('density', 15, 5, 100));
  add('透明 －', '', step('opacity', -15, 10, 100)); add('透明 ＋', '', step('opacity', 15, 10, 100));
  add('', '', () => {}, { gvalue: '1' });
  add('粗細 －', '', step('size', -10, 2, 100)); add('粗細 ＋', '', step('size', 10, 2, 100));
  add('乾一點', '', step('wetness', -20, 0, 100)); add('濕一點', '', step('wetness', 20, 0, 100));
  add('', '', () => {}, { gvalue: '2' });
  add('✕ 關閉調色盤，回到畫圖', 'gclose', closePalette);
  refreshPalette();
}
function buildDock() {
  $('dockTop').innerHTML = TOOLS.map(t => `<button data-dtool="${t.id}" title="${t.name}"><span>${t.icon}</span>${t.name}</button>`).join('')
    + '<button data-dsize="-10" title="筆變細"><span>－</span>細</button><button data-dsize="10" title="筆變粗"><span>＋</span>粗</button>';
  $('dockLeft').innerHTML = COLORS.slice(0, 10).map(([n, c]) => `<button data-dcolor="${c}" title="${n}" aria-label="${n}" style="background:${c}"></button>`).join('');
  for (const d of [$('dockTop'), $('dockLeft')]) d.onclick = e => { const b = e.target.closest('button'); if (b) dockAct(b); };
}
function dockAct(b) {
  if (b.dataset.dtool) setTool(b.dataset.dtool);
  else if (b.dataset.dcolor) setColor(b.dataset.dcolor);
  else if (b.dataset.dsize) { S.size = clamp(S.size + +b.dataset.dsize, 2, 100); showSliders(); refreshPalette(); }
  b.animate?.([{ transform: 'scale(.85)' }, { transform: 'none' }], 200);
  const name = b.dataset.dtool ? TOOLS.find(t => t.id === b.dataset.dtool).name : b.dataset.dcolor ? COLORS.find(c => c[1] === b.dataset.dcolor)[0] : `粗細 ${S.size}`;
  toast('已選：' + name);
}
const DWELL_MS = 700;
const dockButtonAt = (x, y) => $('art').classList.contains('handDock') ? document.elementFromPoint(x, y)?.closest('.dock button') || null : null;
// 手停在快選按鈕上：計時 0.7 秒後選取；離開再回來才會再選一次
function dockDwell(t, x, y, now) {
  const b = dockButtonAt(x, y);
  if (b !== t.dockEl) { t.dockEl?.classList.remove('dwell'); t.dockEl = b; t.dockSince = now; t.dockDone = false; b?.classList.add('dwell'); }
  t.dockProg = 0;
  if (!b || t.dockDone) return;
  t.dockProg = Math.min(1, (now - t.dockSince) / DWELL_MS);
  if (t.dockProg >= 1) { t.dockDone = true; t.dockProg = 0; dockAct(b); }
}
function refreshPalette() {
  for (const b of document.querySelectorAll('[data-dtool]')) b.classList.toggle('on', b.dataset.dtool === S.tool);
  for (const b of document.querySelectorAll('[data-dcolor]')) b.classList.toggle('on', b.dataset.dcolor === S.color);
  for (const b of document.querySelectorAll('#gpalGrid [data-gtool]')) b.classList.toggle('on', b.dataset.gtool === S.tool);
  for (const b of document.querySelectorAll('#gpalGrid [data-gcolor]')) b.classList.toggle('on', b.dataset.gcolor === S.color);
  const v1 = document.querySelector('[data-gvalue="1"]'), v2 = document.querySelector('[data-gvalue="2"]');
  if (v1) { v1.textContent = `濃淡 ${S.density}・透明 ${S.opacity}`; v1.disabled = true; }
  if (v2) { v2.textContent = `粗細 ${S.size}・乾濕 ${S.wetness}`; v2.disabled = true; }
}
let hoverEl = null;
function openPalette() { if (!canDraw()) return; pen.up('hand'); pen.up('touch'); $('gpal').hidden = false; updateHint(); }
function closePalette() { $('gpal').hidden = true; setHover(null); updateHint(); }
function setHover(el) { if (hoverEl === el) return; hoverEl?.classList.remove('ghover'); el?.classList.add('ghover'); hoverEl = el; }

/* ---------- 攝影機＋手勢 ---------- */
const gestures = new GestureController({
  canDraw,
  mapPen(nx, ny) {                         // 攝影機畫面中間的正方形區域對應整張畫布（和畫布上的鏡像畫面對齊）
    const R = camRegion(), u = (nx - R.x0) / R.w, v = (ny - R.y0) / R.h, r = board.rect();
    const overDock = !!dockButtonAt(r.left + u * r.width, r.top + v * r.height);   // 停在快選按鈕上時不畫
    return { x: u * ART_SIZE, y: v * ART_SIZE, inside: !overDock && u >= -.02 && u <= 1.02 && v >= -.02 && v <= 1.02 };
  },
  mapScreen(nx, ny) { const r = board.rect(), R = camRegion(); return { x: r.left + (nx - R.x0) / R.w * r.width, y: r.top + (ny - R.y0) / R.h * r.height }; },
  penDown: pt => pen.down(pt, 'hand'), penMove: pt => pen.move(pt, 'hand'), penUp: () => pen.up('hand'),
  paletteOpen: openPalette, paletteClose: closePalette, paletteIsOpen: () => !$('gpal').hidden,
  paletteHover(x, y) {
    const el = document.elementFromPoint(x, y)?.closest('#gpalGrid button:not(:disabled)') || null;
    setHover(el); return el;
  },
  paletteClick(el) { el.click(); el.animate?.([{ transform: 'scale(.92)' }, { transform: 'none' }], 180); },
});
// 攝影機畫面中取一塊「正方形」對應畫布：高 86%，寬依攝影機長寬比換算，畫面才不會被拉扁
function camRegion() { const h = .86, w = Math.min(.92, h / (gestures.aspect || 4 / 3)); return { x0: (1 - w) / 2, y0: (1 - h) / 2, w, h }; }
const tracker = new HandTracker($('cam'), {
  onHands: (hands, now) => {
    const v = $('cam'); if (v.videoWidth) gestures.aspect = v.videoWidth / v.videoHeight;
    gestures.update(hands, now); lastHands = hands;
  },
  onStatus: setCamStatus,
});
let lastHands = [];
function setCamStatus(state, text) {
  const el = $('camStatus'); el.className = 'status ' + state; el.querySelector('span').textContent = text;
  const on = state === 'on' || state === 'starting';
  $('btnCam').hidden = on; $('btnCamStop').hidden = !on;
  $('btnCam2').disabled = state === 'starting';
  $('btnCam2').textContent = state === 'starting' ? '⏳ ' + text : '📷 開啟攝影機：畫布就是你的鏡子';
  $('camStartMsg').textContent = state === 'error' ? text : '也可以不開，直接用手指或滑鼠在畫布上畫';
  updateCamStart();
  $('camChip').hidden = !(state === 'on' && (S.maxCanvas || $('topbar').hidden));
  if (state !== 'on') { gestures.reset(); lastHands = []; }
  updateHint();
}
function startCamera() { gestures.oneHand = S.oneHand; tracker.start(S.oneHand ? 1 : 2); }
function stopCamera() { tracker.stop(); pen.up('hand'); }

function setHand(h) {
  S.hand = h; store.set('hand', h);
  gestures.dominant = h; gestures.penLabel = store.get('penLabel-' + h, null);
  for (const b of document.querySelectorAll('[data-hand]')) b.classList.toggle('on', b.dataset.hand === h);
  updateHint();
}
function askHand() {
  return new Promise(ok => {
    const d = $('dlgHand');
    d.onclick = e => { const b = e.target.closest('[data-pick]'); if (b) { setHand(b.dataset.pick); d.close(); ok(); } };
    d.oncancel = e => e.preventDefault();
    d.showModal();
  });
}
function calibrate() {
  if (!tracker.running) { toast('請先開啟攝影機。'); return; }
  $('calibHand').textContent = S.hand === 'left' ? '左手（畫筆手）' : '右手（畫筆手）';
  $('calib').hidden = false; pen.up('hand');
  gestures.calibrate((ok, msg) => {
    $('calib').hidden = true;
    if (ok) { store.set('penLabel-' + S.hand, gestures.penLabel); toast('校準完成：系統認得你的畫筆手了。'); }
    else toast(msg);
  });
}

/* ---------- 音樂生成 ---------- */
const analyzer = new AudioAnalyzer(getAudio);
const painter = new MusicPainter(board.musicCtx, ART_SIZE);
function painterConfig() {
  painter.configure({ style: $('vStyle').value, palette: $('vPalette').value, density: +$('vDensity').value / 100, seed: +$('vSeed').value || 1 });
  $('vDensity').nextElementSibling.textContent = $('vDensity').value + '%';
  applyBackground();
}
function applyBackground() {
  board.setBackground(S.mode === 'draw' ? PAPER : PALETTES.find(p => p.id === $('vPalette').value).bg);
}
function buildMusicPanel() {
  $('vStyle').innerHTML = STYLES.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
  $('vPalette').innerHTML = PALETTES.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
  for (const id of ['vStyle', 'vPalette', 'vDensity', 'vSeed']) $(id).addEventListener(id === 'vDensity' ? 'input' : 'change', painterConfig);
  $('btnSeed').onclick = () => { $('vSeed').value = 1 + Math.floor(Math.random() * 99999); painterConfig(); };
  $('songFile').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      await analyzer.load(f);
      $('songName').textContent = '♪ ' + f.name;
      for (const id of ['btnSongPlay', 'btnSongRestart', 'btnFreeze']) $(id).disabled = false;
      analyzer.audio.onended = updateSongButtons; analyzer.audio.onpause = updateSongButtons; analyzer.audio.onplay = updateSongButtons;
      toast('歌曲已匯入，按「▶ 播放」開始生成畫面。');
    } catch (err) { toast(err.message); }
    updateSongButtons();
  };
  $('btnSongPlay').onclick = () => analyzer.playing ? analyzer.pause() : analyzer.play();
  $('btnSongRestart').onclick = async () => {
    if (S.mode === 'mix' && !await confirmBox('從頭重畫會清除目前的音樂底圖（手繪圖層保留）。確定嗎？')) return;
    if (S.mode === 'music' && !board.isBlank() && !await confirmBox('從頭重畫會清除目前的畫面。確定嗎？')) return;
    painter.configure({ style: $('vStyle').value, palette: $('vPalette').value, density: +$('vDensity').value / 100, seed: +$('vSeed').value || 1 });
    painter.clear(); setFrozen(false); analyzer.restart();
  };
  $('btnFreeze').onclick = () => setFrozen(!painter.frozen);
  painterConfig();
}
function setFrozen(f) {
  painter.frozen = f;
  $('btnFreeze').textContent = f ? '▶ 解除凍結' : '❄ 凍結畫面';
  $('btnFreeze').classList.toggle('on', f);
  updateHint();
}
function updateSongButtons() { $('btnSongPlay').textContent = analyzer.playing ? '⏸ 暫停' : '▶ 播放'; updateHint(); }
function drawMeter(f) {
  const c = $('meter'), g = c.getContext('2d'), W = c.width, H = c.height;
  g.clearRect(0, 0, W, H);
  if (!f) return;
  const sp = f.spectrum, n = 64;
  for (let i = 0; i < n; i++) {
    const k = Math.floor(Math.pow(i / n, 2) * sp.length * .5), v = sp[k] / 255;
    g.fillStyle = `hsl(${20 + i * 3},80%,${40 + v * 25}%)`;
    g.fillRect(i * (W * .62 / n), H - v * H, W * .62 / n - 1, v * H);
  }
  const bars = [['低', f.low, '#e2553a'], ['中', f.mid, '#f0b84a'], ['高', f.high, '#4fb3e8'], ['量', f.rms, '#f1ece2']];
  bars.forEach(([t, v, col], i) => {
    const x = W * .66 + i * W * .085;
    g.fillStyle = '#333'; g.fillRect(x, 10, W * .06, H - 34);
    g.fillStyle = col; g.fillRect(x, 10 + (H - 34) * (1 - v), W * .06, (H - 34) * v);
    g.fillStyle = '#aaa'; g.font = '20px sans-serif'; g.fillText(t, x + 6, H - 4);
  });
  if (f.onset) { g.fillStyle = '#fff'; g.beginPath(); g.arc(W - 22, 22, 14, 0, 7); g.fill(); }
}

/* ---------- 每一幀：游標、手部骨架、音樂生成 ---------- */
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
let prevT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = (now - prevT) / 1000; prevT = now;
  if ($('studio').hidden) return;
  if (S.mode !== 'draw' && analyzer.audio) {
    const f = analyzer.features();
    if (f && analyzer.playing) painter.step(f, dt);
    drawMeter(analyzer.playing ? f : null);
    $('songProgress').value = f?.progress || 0;
  }
  drawCamOnCanvas();
  drawOverlay(now);
}
function drawCamOnCanvas() {
  const v = $('cam'), on = tracker.running && canDraw() && $('camOnCanvas').checked && v.readyState >= 2 && v.videoWidth;
  $('art').classList.toggle('showCam', !!on);
  $('art').classList.toggle('handDock', tracker.running && canDraw());
  if (!on) return;
  const g = board.camCtx, R = camRegion(), W = board.cam.width;
  g.save(); g.translate(W, 0); g.scale(-1, 1);           // 鏡像：像照鏡子
  g.drawImage(v, (1 - R.x0 - R.w) * v.videoWidth, R.y0 * v.videoHeight, R.w * v.videoWidth, R.h * v.videoHeight, 0, 0, W, W);
  g.restore();
}
function drawOverlay(now) {
  const g = board.overlayCtx, k = board.overlayScale || 1;
  g.clearRect(0, 0, board.overlay.width, board.overlay.height);
  const r = board.rect();
  if ($('art').classList.contains('showCam')) for (const t of gestures.tracks) {   // 畫布上的手部骨架
    g.strokeStyle = t.role === 'pen' ? 'rgba(226,85,58,.75)' : t.role === 'aux' ? 'rgba(240,184,74,.8)' : 'rgba(150,150,150,.5)';
    g.lineWidth = 4; g.lineCap = 'round'; g.beginPath();
    for (const [a, b] of BONES) { const p = gestures.h.mapPen(t.pts[a].x, t.pts[a].y), q = gestures.h.mapPen(t.pts[b].x, t.pts[b].y); g.moveTo(p.x * k, p.y * k); g.lineTo(q.x * k, q.y * k); }
    g.stroke();
  }
  for (const t of gestures.tracks) {                    // 手停在快選按鈕上
    if (!t.cursor || t.role === 'ignore' || !$('gpal').hidden) { t.dockProg = 0; continue; }
    const sx = t.role === 'pen' ? r.left + t.cursor.x / ART_SIZE * r.width : t.cursor.x, sy = t.role === 'pen' ? r.top + t.cursor.y / ART_SIZE * r.height : t.cursor.y;
    if (t.role === 'pen' && t.state === 'down') { t.dockProg = 0; continue; }
    dockDwell(t, sx, sy, now);
    if (t.dockProg > 0) {
      const x = (sx - r.left) / r.width * board.overlay.width, y = (sy - r.top) / r.height * board.overlay.height;
      g.strokeStyle = '#f0b84a'; g.lineWidth = 7; g.beginPath(); g.arc(x, y, 34, -Math.PI / 2, -Math.PI / 2 + t.dockProg * 6.283); g.stroke();
    }
  }
  for (const t of gestures.tracks) {
    if (!t.cursor || t.role === 'ignore') continue;
    if (t.role === 'pen') {
      if (!canDraw()) continue;
      const rad = Math.max(4, (2 + S.size * .9) * (t.pressure ?? 1) * (t.spread ? 1.8 : 1)) * k;
      const x = t.cursor.x * k, y = t.cursor.y * k;
      g.lineWidth = 3;
      if (t.state === 'down') { g.fillStyle = rgba(hexToRgb(S.color), .35); g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill(); g.strokeStyle = '#e2553a'; }
      else { g.setLineDash([6, 6]); g.strokeStyle = '#2b6cb0'; }
      g.beginPath(); g.arc(x, y, rad, 0, 7); g.stroke(); g.setLineDash([]);
      g.font = `${Math.round(14 * Math.max(1, k * 1.2))}px sans-serif`; g.fillStyle = '#222';
      const label = t.state === 'down' ? '落筆' : gestures.penMode === 'pinch' ? '提筆（捏合落筆）' : t.sawFist ? '提筆（張開落筆）' : '先握拳一次';
      g.fillText(label, x + rad + 6, y + 5);
    } else if (t.role === 'aux') {
      const x = (t.cursor.x - r.left) / r.width * board.overlay.width, y = (t.cursor.y - r.top) / r.height * board.overlay.height;
      g.fillStyle = '#f0b84a'; g.strokeStyle = '#222'; g.lineWidth = 2;
      g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill(); g.stroke();
      if (t.charge > 0) { g.strokeStyle = '#f0b84a'; g.lineWidth = 6; g.beginPath(); g.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + t.charge * 6.283); g.stroke(); }
    }
  }
  // 狀態文字
  const parts = [];
  for (const t of gestures.tracks) {
    if (t.role === 'pen') parts.push(`畫筆手：<b>${t.state === 'down' ? '落筆' : '提筆'}</b>`);
    if (t.role === 'aux') parts.push(`調色手：<b>${$('gpal').hidden ? (t.charge > 0 ? '握拳中…' : '待命') : '選擇中'}</b>`);
  }
  const fps = tracker.running ? `　追蹤 ${tracker.fps.toFixed(0)} fps` : '';
  const html = (tracker.running ? (parts.join('　') || '看不到手') : '') + fps;
  if ($('handStatus').innerHTML !== html) $('handStatus').innerHTML = html;
  if (gestures.calibrating) $('calibProg').value = gestures.calibrating.progress || 0;
}
/* ---------- 提示 ---------- */
function updateCamStart() { $('camStart').hidden = touchUsed || tracker.running || !!tracker.stream || !canDraw() || $('studio').hidden; }
function updateHint() {
  let h = '';
  if (S.mode === 'music') h = !analyzer.audio ? '① 匯入你的歌曲 ② 選風格與色彩 ③ 按播放，畫面會隨音樂長出來。' : painter.frozen ? '畫面已凍結。滿意就按「💾 儲存 PNG」。' : '播放中會持續生成；按「❄ 凍結畫面」可停在喜歡的時刻。';
  else if (!$('gpal').hidden) h = '調色盤開著：用調色手的食指指著選項，捏合確認（或直接用手指點）。';
  else if (S.mode === 'mix' && !painter.frozen && analyzer.playing) h = '音樂正在畫底圖。按「❄ 凍結畫面」後，再用手勢或手指加上你的筆觸。';
  else if (tracker.running) h = S.penMode === 'pinch' ? '換筆刷、換顏色：把手移到畫布上方的筆刷或左邊的色票，停 0.7 秒。畫畫：拇指食指捏住就畫，放開抬筆。' : '換筆刷、換顏色：把手移到畫布上方的筆刷或左邊的色票，停 0.7 秒。畫畫：握拳＝提筆，張開＝落筆，拇指食指越近越細。';
  else h = S.mode === 'mix' ? '先匯入歌曲生成底圖，再用手指或手勢加筆觸。' : '用手指或觸控筆直接在畫布上畫；按「📷 開啟攝影機」改用手勢。';
  $('hint').textContent = h;
}

/* ---------- 畫面切換 ---------- */
let player;
function show(id) { for (const s of ['home', 'studio', 'play']) $(s).hidden = s !== id; }
async function enterMode(m) {
  if (m === 'play') { leaveStudio(); show('play'); player.fit(); return; }
  S.mode = m;
  show('studio');
  $('modeName').textContent = MODES[m].name;
  const draws = m !== 'music';
  $('camPanel').hidden = $('brushPanel').hidden = !draws;
  $('musicPanel').hidden = m === 'draw';
  for (const id of ['btnUndo', 'btnRedo', 'btnPalette', 'btnToPlay']) $(id).hidden = !draws;
  $('btnClear').textContent = m === 'mix' ? '🗑 清空手繪' : '🗑 清空';
  board.setLayers(m !== 'draw', m !== 'music');
  board.overlay.style.cursor = draws ? 'crosshair' : 'default';
  applyBackground(); fitBoard(); updateButtons(); updateHint(); updateCamStart();
  if (draws && !S.hand) await askHand();
}
function leaveStudio() { stopCamera(); analyzer.pause(); pointer.cancel(); closePalette(); }
function fitBoard() { board.fit($('stage')); }
new ResizeObserver(() => { if (!$('studio').hidden) fitBoard(); if (!$('play').hidden) player.fit(); }).observe(document.body);

function updateButtons() {
  $('btnUndo').disabled = !history.canUndo; $('btnRedo').disabled = !history.canRedo;
}

/* ---------- 匯出 PNG ---------- */
function openExport() {
  if (board.isBlank()) { toast('畫布還是空白的。'); return; }
  pen.up('touch'); pen.up('hand');
  refreshExportPreview();
  $('dlgExport').showModal();
}
function refreshExportPreview() {
  const c = board.composite(600, $('exportBg').checked);
  $('exportImg').src = c.toDataURL('image/png');
}
$('exportBg').onchange = refreshExportPreview;
$('exportGo').onclick = () => {
  const size = +$('exportSize').value, c = board.composite(size, $('exportBg').checked);
  const name = ($('exportName').value.trim() || '我的家鄉的聲音_作品').replace(/[\\/:*?"<>|]/g, '_') + '.png';
  c.toBlob(b => { downloadBlob(b, name); toast(`已下載 ${name}（${size}×${size}）`); }, 'image/png');
  $('dlgExport').close();
};

/* ---------- 按鈕 ---------- */
document.querySelectorAll('.mode').forEach(b => b.onclick = () => enterMode(b.dataset.mode));
$('btnHome').onclick = () => { leaveStudio(); show('home'); };
$('btnHome2').onclick = () => { player.leave(); show('home'); };
$('btnUndo').onclick = () => { pen.up('touch'); history.undo(); };
$('btnRedo').onclick = () => { pen.up('touch'); history.redo(); };
$('btnClear').onclick = async () => {
  if (S.mode === 'music') {
    if (await confirmBox('確定要清空音樂生成的畫面嗎？')) { painter.clear(); }
    return;
  }
  if (await confirmBox(S.mode === 'mix' ? '確定要清空手繪圖層嗎？（音樂底圖保留，可以按「復原」救回來）' : '確定要清空整張畫嗎？（可以按「復原」救回來）')) history.clear();
};
$('btnPalette').onclick = () => $('gpal').hidden ? openPalette() : closePalette();
$('btnLayout').onclick = () => {
  S.maxCanvas = !S.maxCanvas;
  $('studio').classList.toggle('maxCanvas', S.maxCanvas);
  $('btnLayout').textContent = S.maxCanvas ? '⇔ 攝影機＋畫布' : '⇔ 畫布最大化';
  $('camChip').hidden = !(tracker.running && S.maxCanvas);
  requestAnimationFrame(fitBoard);
};
$('btnToPlay').onclick = () => {
  if (board.isBlank()) { toast('畫布還是空白的。'); return; }
  player.setImage('A', board.composite(ART_SIZE, true), '我的畫（' + MODES[S.mode].name.split('｜')[0] + '）');
  enterMode('play'); toast('已把這張畫放進 A，按「▶ 播放」聽聽看。');
};
$('btnSave').onclick = openExport;
const fullscreen = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => toast('這個瀏覽器不支援全螢幕。'));
$('btnFull').onclick = fullscreen; $('btnFull2').onclick = fullscreen;
$('btnHideBar').onclick = () => { $('topbar').hidden = true; $('showBar').hidden = false; $('camChip').hidden = !tracker.running; requestAnimationFrame(fitBoard); };
$('showBar').onclick = () => { $('topbar').hidden = false; $('showBar').hidden = true; $('camChip').hidden = !(tracker.running && S.maxCanvas); requestAnimationFrame(fitBoard); };
$('btnCam').onclick = startCamera; $('btnCam2').onclick = startCamera;
$('btnCamStop').onclick = stopCamera; $('chipStop').onclick = stopCamera;
document.querySelectorAll('[data-hand]').forEach(b => b.onclick = () => setHand(b.dataset.hand));
$('penMode').value = S.penMode;
$('penMode').onchange = e => { S.penMode = gestures.penMode = e.target.value; store.set('penMode', S.penMode); pen.up('hand'); updateHint(); };
$('oneHand').checked = S.oneHand;
$('oneHand').onchange = e => { S.oneHand = e.target.checked; store.set('oneHand', S.oneHand); if (tracker.running) { stopCamera(); startCamera(); } };
$('btnCalib').onclick = calibrate;
const camAlpha = () => { $('art').style.setProperty('--camAlpha', $('camAlpha').value / 100); $('camAlpha').nextElementSibling.textContent = $('camAlpha').value + '%'; store.set('camAlpha2', +$('camAlpha').value); };
$('camAlpha').value = store.get('camAlpha2', 60); $('camAlpha').oninput = camAlpha; camAlpha();
$('camOnCanvas').checked = store.get('camOnCanvas', true); $('camOnCanvas').onchange = e => store.set('camOnCanvas', e.target.checked);
$('calibCancel').onclick = () => { gestures.calib = null; $('calib').hidden = true; };
addEventListener('keydown', e => {
  if ($('studio').hidden || e.target.matches('input,select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? history.redo() : history.undo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); history.redo(); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) { pen.up('touch'); pen.up('hand'); } });

/* ---------- 啟動 ---------- */
buildBrushPanel(); buildDock(); buildPalette(); buildMusicPanel();
setTool('ink'); setColor('#1c1a18');
gestures.penMode = S.penMode;
if (S.hand) setHand(S.hand);
player = new ArtPlayer(getAudio, toast);
requestAnimationFrame(frame);
show('home');

// 測試用（網址加 ?test）
if (new URLSearchParams(location.search).has('test')) window.__ims = { S, board, history, brush, gestures, painter, analyzer, player, pen, enterMode, setTool, setColor, getAudio, tracker };
