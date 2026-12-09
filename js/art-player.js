// 圖像演奏頁：匯入 A／B 兩張圖、掃描線、播放控制、A/B 比較、WAV 匯出、參數存讀
import { $, clamp, downloadBlob, rgba, hslToRgb } from './util.js';
import { analyzePixels, buildGrid, compose, stats, SCALES, SPEEDS, REGISTERS, DENSITIES, DIRECTIONS, DEFAULT_SETTINGS, STEPS, ROWS, N, noteName } from './image-sonifier.js';
import { TIMBRES, createOutput, playNote } from './synth.js';
import { encodeWav } from './wav.js';

const STORE = 'ims-a2m-settings';
const LABELS = { A: 'A 手繪作品', B: 'B AI 作品' };

export class ArtPlayer {
  constructor(getAudio, toast) {
    this.getAudio = getAudio; this.toast = toast;
    this.slots = { A: null, B: null }; this.cur = 'A';
    this.settings = { ...DEFAULT_SETTINGS, ...this.loadLocal() };
    this.playing = false; this.pos = 0; this.session = null; this.flashes = [];
    this.canvas = $('playCanvas'); this.g = this.canvas.getContext('2d');
    this.buildControls();
    this.draw = this.draw.bind(this);
    requestAnimationFrame(this.draw);
  }

  /* ---------- 介面 ---------- */
  buildControls() {
    const fill = (id, obj, key) => {
      const sel = $(id);
      sel.innerHTML = Object.entries(obj).map(([k, v]) => `<option value="${k}">${typeof v === 'string' ? v : v.name}</option>`).join('');
      sel.value = this.settings[key];
      sel.onchange = () => { this.settings[key] = sel.value; this.saveLocal(); this.rebuild(key === 'direction'); };
    };
    fill('aDir', DIRECTIONS, 'direction'); fill('aSpeed', SPEEDS, 'speed'); fill('aScale', SCALES, 'scale');
    fill('aTimbre', Object.fromEntries(TIMBRES.map(t => [t.id, t.name])), 'timbre'); fill('aRegister', REGISTERS, 'register'); fill('aDensity', DENSITIES, 'density');
    $('aLoop').checked = this.settings.loop;
    $('aLoop').onchange = e => { this.settings.loop = e.target.checked; this.saveLocal(); };
    for (const k of ['A', 'B']) {
      $('file' + k).onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await this.importFile(k, f); };
    }
    $('listenA').onclick = () => this.select('A');
    $('listenB').onclick = () => this.select('B');
    $('abSwap').onclick = () => this.select(this.cur === 'A' ? 'B' : 'A');
    $('aPlay').onclick = () => this.play();
    $('aPause').onclick = () => this.pause();
    $('aStop').onclick = () => this.stop();
    $('aReplay').onclick = () => { this.stop(); this.play(); };
    $('aWav').onclick = () => this.exportWav();
    $('aSaveSet').onclick = () => this.saveSettingsFile();
    $('aLoadSet').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) this.loadSettingsFile(f); };
    $('aGrid').onchange = () => {};
    this.updateUI();
  }

  loadLocal() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
  saveLocal() { try { localStorage.setItem(STORE, JSON.stringify(this.settings)); } catch {} }
  applySettings(s) {
    const ok = { direction: DIRECTIONS, speed: SPEEDS, scale: SCALES, register: REGISTERS, density: DENSITIES };
    for (const k in ok) if (s[k] in ok[k]) this.settings[k] = s[k];
    if (TIMBRES.some(t => t.id === s.timbre)) this.settings.timbre = s.timbre;
    if (typeof s.loop === 'boolean') this.settings.loop = s.loop;
    $('aDir').value = this.settings.direction; $('aSpeed').value = this.settings.speed; $('aScale').value = this.settings.scale;
    $('aTimbre').value = this.settings.timbre; $('aRegister').value = this.settings.register; $('aDensity').value = this.settings.density; $('aLoop').checked = this.settings.loop;
    this.saveLocal(); this.rebuild(true);
  }
  saveSettingsFile() {
    const data = { app: 'INK MOTION STUDIO', type: '圖像演奏轉譯參數', version: 1, settings: this.settings };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), '圖像演奏_轉譯參數.json');
    this.toast('轉譯參數已存到下載資料夾。');
  }
  async loadSettingsFile(f) {
    try {
      const data = JSON.parse(await f.text());
      if (!data.settings) throw new Error();
      this.applySettings(data.settings); this.toast('已載入轉譯參數。');
    } catch { this.toast('這不是圖像演奏的參數檔。'); }
  }

  /* ---------- 圖片 ---------- */
  async importFile(k, file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { this.toast('請選 JPG、PNG 或 WebP 圖片。'); return; }
    try {
      const bmp = await createImageBitmap(file);
      this.setImage(k, bmp, file.name);
      bmp.close?.();
    } catch { this.toast('這張圖片無法讀取。'); }
  }
  // 也給「身體繪畫」送圖過來用
  setImage(k, source, name) {
    const max = 1600, sw = source.width, sh = source.height, s = Math.min(1, max / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(source, 0, 0, c.width, c.height);
    const slot = { canvas: c, name, px: analyzePixels(c) };
    this.slots[k] = slot;
    const thumb = $('thumb' + k); thumb.width = 160; thumb.height = 160;
    const tg = thumb.getContext('2d'), ts = Math.min(160 / c.width, 160 / c.height);
    tg.clearRect(0, 0, 160, 160); tg.drawImage(c, (160 - c.width * ts) / 2, (160 - c.height * ts) / 2, c.width * ts, c.height * ts);
    $('name' + k).textContent = name;
    this.analyzeSlot(k, true);
    if (!this.slots[this.cur]) this.cur = k;
    if (this.cur === k && this.playing) this.restartAt(this.pos);
    this.updateUI();
  }
  analyzeSlot(k, grid) {
    const s = this.slots[k];
    if (!s) return;
    if (grid || !s.cells) s.cells = buildGrid(s.px, this.settings.direction);
    s.score = compose(s.cells, this.settings);
    s.stats = stats(s.px, s.cells, s.score);
  }
  rebuild(grid) {
    this.analyzeSlot('A', grid); this.analyzeSlot('B', grid);
    if (this.playing) this.restartAt(this.currentStep()); else this.pos = 0;
    this.updateUI();
  }
  select(k) {
    if (!this.slots[k]) { this.toast(`請先匯入 ${LABELS[k]}。`); return; }
    const step = this.playing ? this.currentStep() : this.pos;
    this.cur = k;
    if (this.playing) this.restartAt(step);             // 在同一個位置切換，方便比較
    this.updateUI();
  }

  /* ---------- 播放（排程器：每 25 毫秒把接下來 0.15 秒的音排進去） ---------- */
  get score() { return this.slots[this.cur]?.score; }
  async play() {
    if (this.playing) return;
    if (!this.score) { this.toast('請先匯入圖片。'); return; }
    const ctx = this.getAudio(); await ctx.resume();
    this.restartAt(this.pos);
  }
  restartAt(step) {
    this.stopSession();
    const ctx = this.getAudio(), sc = this.score;
    if (!sc) return;
    step = clamp(step, 0, STEPS - 1);
    this.session = { out: createOutput(ctx), t0: ctx.currentTime + .08 - step * sc.stepSec, idx: sc.notes.findIndex(n => n.step >= step), sc };
    if (this.session.idx < 0) this.session.idx = sc.notes.length;
    this.playing = true; this.flashes = [];
    this.timer = setInterval(() => this.tick(), 25);
    this.tick(); this.updateUI();
  }
  tick() {
    const ctx = this.getAudio(), s = this.session;
    if (!s) return;
    const sc = s.sc, ahead = ctx.currentTime + .15;
    for (;;) {
      if (s.idx >= sc.notes.length) {
        if (this.settings.loop && s.t0 + sc.total < ahead) { s.t0 += sc.total; s.idx = 0; continue; }
        break;
      }
      const n = sc.notes[s.idx], when = s.t0 + n.time;
      if (when > ahead) break;
      if (when >= ctx.currentTime - .02) {
        playNote(ctx, s.out, n, Math.max(when, ctx.currentTime), this.settings.timbre);
        if (!n.bass) this.flashes.push({ n, at: when, slot: this.cur });
      }
      s.idx++;
    }
    if (!this.settings.loop && ctx.currentTime > s.t0 + sc.total + .3 && s.idx >= sc.notes.length) { this.stop(); }
  }
  currentStep() {
    const s = this.session; if (!s) return this.pos;
    const t = (this.getAudio().currentTime - s.t0) / s.sc.stepSec;
    return clamp(Math.floor(((t % STEPS) + STEPS) % STEPS), 0, STEPS - 1);
  }
  stopSession() {
    clearInterval(this.timer);
    const s = this.session; this.session = null;
    if (s) { const ctx = this.getAudio(); s.out.gain.setTargetAtTime(0, ctx.currentTime, .03); setTimeout(() => { try { s.out.disconnect(); } catch {} }, 400); }
  }
  pause() { if (!this.playing) return; this.pos = this.currentStep(); this.stopSession(); this.playing = false; this.updateUI(); }
  stop() { this.stopSession(); this.playing = false; this.pos = 0; this.flashes = []; this.updateUI(); }
  leave() { this.stop(); }

  /* ---------- WAV 匯出：用同一份樂譜離線合成 ---------- */
  async exportWav() {
    const sc = this.score; if (!sc) { this.toast('請先匯入圖片。'); return; }
    const btn = $('aWav'); btn.disabled = true; btn.textContent = '合成中…';
    try {
      const sr = 44100, off = new OfflineAudioContext(2, Math.ceil((sc.total + 2.8) * sr), sr), out = createOutput(off);
      for (const n of sc.notes) playNote(off, out, n, n.time + .05, this.settings.timbre);
      const buf = await off.startRendering();
      downloadBlob(encodeWav(buf), `我的家鄉的聲音_圖像演奏${this.cur}.wav`);
      this.toast('WAV 已存到下載資料夾。');
    } catch (e) { console.error(e); this.toast('匯出失敗：' + e.message); }
    btn.disabled = false; btn.textContent = '⬇ 匯出 WAV';
  }

  /* ---------- 畫面 ---------- */
  updateUI() {
    for (const k of ['A', 'B']) {
      $('listen' + k).classList.toggle('on', this.cur === k);
      $('listen' + k).disabled = !this.slots[k];
      $('slot' + k).classList.toggle('on', this.cur === k);
    }
    $('abSwap').disabled = !(this.slots.A && this.slots.B);
    const has = !!this.score;
    for (const id of ['aPlay', 'aReplay', 'aWav']) $(id).disabled = !has;
    $('aPlay').hidden = this.playing; $('aPause').hidden = !this.playing;
    $('aStop').disabled = !this.playing && this.pos === 0;
    $('playEmpty').hidden = has;
    this.renderCompare();
  }
  renderCompare() {
    const A = this.slots.A?.stats, B = this.slots.B?.stats, pct = v => v == null ? '—' : Math.round(v * 100) + '%';
    const rows = [
      ['墨色／色塊面積', s => pct(s.ink)], ['平均亮度', s => pct(s.brightness)], ['平均飽和度', s => pct(s.saturation)],
      ['主要色相', s => s.hueName], ['線條與邊緣', s => pct(s.edges)], ['旋律音數', s => s.notes], ['和弦數', s => s.chords],
      ['長音（3 步以上）', s => s.longNotes], ['音域', s => s.range],
    ];
    $('cmp').innerHTML = `<tr><th></th><th>A</th><th>B</th></tr>` + rows.map(([t, f]) => `<tr><td>${t}</td><td>${A ? f(A) : '—'}</td><td>${B ? f(B) : '—'}</td></tr>`).join('');
  }
  fit() {
    const st = $('playStage'), dpr = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = st.clientWidth * dpr; this.canvas.height = st.clientHeight * dpr;
    this.canvas.style.width = st.clientWidth + 'px'; this.canvas.style.height = st.clientHeight + 'px';
    this.dpr = dpr;
  }
  draw() {
    requestAnimationFrame(this.draw);
    if ($('play').hidden) return;
    const g = this.g, W = this.canvas.width, H = this.canvas.height, slot = this.slots[this.cur];
    g.clearRect(0, 0, W, H);
    if (!slot) return;
    const c = slot.canvas, pad = 20 * this.dpr, k = Math.min((W - pad * 2) / c.width, (H - pad * 2) / c.height);
    const w = c.width * k, h = c.height * k, x = (W - w) / 2, y = (H - h) / 2;
    g.drawImage(c, x, y, w, h);
    const sx = w / N, sy = h / N, dens = DENSITIES[this.settings.density];
    if ($('aGrid').checked) {                                  // 分析格：哪些格子超過門檻
      g.save(); g.lineWidth = 1;
      for (const col of slot.cells) for (const cell of col) {
        if (cell.sal < dens.thr) continue;
        const r = cell.rect;
        g.fillStyle = rgba(cell.sat < .18 ? [255, 255, 255] : hslToRgb(cell.hue, .9, .55), .28);
        g.strokeStyle = 'rgba(255,255,255,.55)';
        g.fillRect(x + r.x0 * sx, y + r.y0 * sy, (r.x1 - r.x0) * sx, (r.y1 - r.y0) * sy);
        g.strokeRect(x + r.x0 * sx + .5, y + r.y0 * sy + .5, (r.x1 - r.x0) * sx - 1, (r.y1 - r.y0) * sy - 1);
      }
      g.restore();
    }
    // 掃描線
    const ctx = this.getAudio(), s = this.session;
    let frac = this.pos / STEPS;
    if (s) { const t = (ctx.currentTime - s.t0) / s.sc.total; frac = this.settings.loop ? ((t % 1) + 1) % 1 : clamp(t, 0, 1); }
    const dir = this.settings.direction;
    g.save();
    g.strokeStyle = '#ff5a36'; g.lineWidth = 3 * this.dpr; g.shadowColor = '#ff5a36'; g.shadowBlur = 12 * this.dpr;
    g.beginPath();
    if (dir === 'tb') { const yy = y + frac * h; g.moveTo(x, yy); g.lineTo(x + w, yy); }
    else { const xx = dir === 'rl' ? x + w - frac * w : x + frac * w; g.moveTo(xx, y); g.lineTo(xx, y + h); }
    g.stroke(); g.restore();
    // 正在響的音：在格子位置發光
    const now = ctx.currentTime;
    this.flashes = this.flashes.filter(f => now < f.at + f.n.durSec + .25);
    for (const f of this.flashes) {
      if (now < f.at || f.slot !== this.cur || !slot.cells[f.n.step]) continue;
      const cell = slot.cells[f.n.step][clamp(f.n.row, 0, ROWS - 1)], r = cell.rect, life = 1 - (now - f.at) / (f.n.durSec + .25);
      const cx = x + (r.x0 + r.x1) / 2 * sx, cy = y + (r.y0 + r.y1) / 2 * sy, rad = (8 + f.n.vel * 16) * this.dpr * (f.n.chord ? 1.5 : 1);
      g.strokeStyle = `rgba(255,255,255,${life})`; g.lineWidth = 2 * this.dpr;
      g.fillStyle = rgba(cell.sat < .18 ? [255, 90, 54] : hslToRgb(cell.hue, .95, .55), life * .8);
      g.beginPath(); g.arc(cx, cy, rad * (1.4 - life * .4), 0, 7); g.fill(); g.stroke();
      if (!f.n.chord && life > .6) { g.fillStyle = '#fff'; g.font = `${12 * this.dpr}px sans-serif`; g.fillText(noteName(f.n.midi), cx + rad + 4, cy + 4); }
    }
    $('aPos').textContent = `${this.slots[this.cur] ? LABELS[this.cur] : ''}　第 ${Math.min(STEPS, Math.floor(frac * STEPS) + 1)} / ${STEPS} 步`;
  }
}
