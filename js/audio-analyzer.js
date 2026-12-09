// 匯入歌曲並用 Web Audio API 即時分析：音量、頻譜、低中高頻、起音（節奏事件）
// 歌曲只在這台裝置的瀏覽器裡播放與分析，不會上傳。
export class AudioAnalyzer {
  constructor(getContext) {
    this.getContext = getContext; this.audio = null; this.name = '';
    this.peak = { low: .05, mid: .05, high: .05, rms: .02 };
    this.fluxHist = []; this.lastOnset = -1;
  }
  load(file) {
    const ctx = this.getContext();
    this.unload();
    const a = new Audio();
    a.src = URL.createObjectURL(file); a.preload = 'auto'; a.crossOrigin = 'anonymous';
    this.audio = a; this.name = file.name;
    const src = ctx.createMediaElementSource(a);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048; this.analyser.smoothingTimeConstant = .6;
    this.gain = ctx.createGain();
    src.connect(this.analyser); this.analyser.connect(this.gain); this.gain.connect(ctx.destination);
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
    this.prev = new Float32Array(this.analyser.frequencyBinCount);
    this.wave = new Float32Array(this.analyser.fftSize);
    this.peak = { low: .05, mid: .05, high: .05, rms: .02 }; this.fluxHist = []; this.lastOnset = -1;
    return new Promise((ok, fail) => {
      a.onloadedmetadata = () => ok(a.duration);
      a.onerror = () => fail(new Error('這個檔案無法播放，請改用 MP3、WAV 或 M4A。'));
    });
  }
  unload() {
    if (!this.audio) return;
    this.audio.pause(); URL.revokeObjectURL(this.audio.src);
    try { this.gain.disconnect(); } catch {}
    this.audio = null;
  }
  get playing() { return !!this.audio && !this.audio.paused && !this.audio.ended; }
  async play() { await this.getContext().resume(); await this.audio?.play(); }
  pause() { this.audio?.pause(); }
  restart() { if (this.audio) { this.audio.currentTime = 0; this.fluxHist = []; this.lastOnset = -1; } return this.play(); }

  features() {
    const a = this.audio;
    if (!a) return null;
    const an = this.analyser, sr = this.getContext().sampleRate, hz = sr / an.fftSize;
    an.getByteFrequencyData(this.freq); an.getFloatTimeDomainData(this.wave);
    let sq = 0; for (const v of this.wave) sq += v * v;
    const rmsRaw = Math.sqrt(sq / this.wave.length);
    const band = (lo, hi) => { let s = 0, n = 0; for (let i = Math.max(1, Math.round(lo / hz)); i <= Math.round(hi / hz) && i < this.freq.length; i++) { s += this.freq[i]; n++; } return n ? s / n / 255 : 0; };
    const raw = { low: band(20, 250), mid: band(250, 2000), high: band(2000, 10000), rms: rmsRaw };
    const out = {};
    for (const k in raw) { this.peak[k] = Math.max(this.peak[k] * .9995, raw[k], .02); out[k] = Math.min(1, raw[k] / this.peak[k]); }
    // 頻譜通量：這一幀比上一幀「多出來」的能量，突然變大就是起音
    let flux = 0; const top = Math.min(this.freq.length, Math.round(10000 / hz));
    for (let i = 1; i < top; i++) { const m = this.freq[i] / 255, d = m - this.prev[i]; if (d > 0) flux += d; this.prev[i] = m; }
    flux /= top;
    const h = this.fluxHist; h.push(flux); if (h.length > 43) h.shift();
    const mean = h.reduce((s, v) => s + v, 0) / h.length, sd = Math.sqrt(h.reduce((s, v) => s + (v - mean) ** 2, 0) / h.length);
    let onset = false;
    if (!a.paused && h.length > 8 && flux > mean + 1.6 * sd && flux > .01 && a.currentTime - this.lastOnset > .13) { onset = true; this.lastOnset = a.currentTime; }
    return { ...out, flux, onset, t: a.currentTime, duration: a.duration || 1, progress: a.duration ? a.currentTime / a.duration : 0, spectrum: this.freq };
  }
}
