// Web Audio 合成音色（不用下載音源庫）：鋼琴風格、弦樂風格、電子合成器、低音
// 同一份樂譜可以即時播放（AudioContext），也可以離線算成 WAV（OfflineAudioContext），聲音一致。
export const TIMBRES = [
  { id: 'piano', name: '鋼琴風格' },
  { id: 'strings', name: '弦樂風格' },
  { id: 'synth', name: '電子合成器' },
];
// 色相 → 音色變化（同一種樂器裡的不同「顏色」）
const VARIANT = {
  neutral: { cut: 1, wave2: 'sine', mix2: .25, pan: 0 },
  warm: { cut: 1.35, wave2: 'sawtooth', mix2: .18, pan: -.35 },   // 紅橙黃：較亮
  green: { cut: 1.1, wave2: 'triangle', mix2: .35, pan: 0 },      // 綠：中間
  cool: { cut: .7, wave2: 'sine', mix2: .45, pan: .35 },          // 藍紫：較圓潤
};
export const midiToHz = m => 440 * 2 ** ((m - 69) / 12);

export function createOutput(ctx, dest = ctx.destination) {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = .01; comp.release.value = .2;
  const gain = ctx.createGain(); gain.gain.value = .8;
  gain.connect(comp); comp.connect(dest);
  return gain;
}

// note: { midi, vel 0–1, voice: neutral|warm|green|cool|bass, bright 0–1, durSec }
export function playNote(ctx, out, note, when, timbre) {
  const v = VARIANT[note.voice] || VARIANT.neutral, f = midiToHz(note.midi), dur = Math.max(.08, note.durSec);
  const amp = ctx.createGain(), filt = ctx.createBiquadFilter(), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  filt.type = 'lowpass'; filt.Q.value = .7;
  amp.gain.value = 0;
  const peak = .16 * (.25 + .75 * note.vel);
  const oscs = [];
  const osc = (type, freq, gainV, detune = 0) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq; o.detune.value = detune; g.gain.value = gainV;
    o.connect(g); g.connect(filt); oscs.push(o); return o;
  };
  let end;
  if (note.voice === 'bass') {
    osc('sine', f, .8); osc('triangle', f, .35);
    filt.frequency.value = 420;
    amp.gain.setValueAtTime(0, when); amp.gain.linearRampToValueAtTime(peak * 1.1, when + .03);
    amp.gain.setTargetAtTime(peak * .6, when + .05, .3);
    end = when + dur; amp.gain.setTargetAtTime(0, end, .12); end += .6;
  } else if (timbre === 'strings') {
    osc('sawtooth', f, .5, -6); osc('sawtooth', f, .5, 6); osc(v.wave2, f * 2, v.mix2 * .5);
    filt.frequency.value = (600 + note.bright * 3200) * v.cut;
    const lfo = ctx.createOscillator(), lg = ctx.createGain();       // 揉弦
    lfo.frequency.value = 5.2; lg.gain.value = 5; lfo.connect(lg); oscs.forEach(o => lg.connect(o.detune)); oscs.push(lfo);
    amp.gain.setValueAtTime(0, when); amp.gain.linearRampToValueAtTime(peak * .8, when + Math.min(.12, dur * .4));
    end = when + dur; amp.gain.setValueAtTime(peak * .8, end); amp.gain.setTargetAtTime(0, end, .09); end += .5;
  } else if (timbre === 'synth') {
    osc('square', f, .35); osc('sawtooth', f, .35, 7); osc(v.wave2, f / 2, v.mix2 * .6);
    const c = (900 + note.bright * 5000) * v.cut;
    filt.Q.value = 4;
    filt.frequency.setValueAtTime(c, when); filt.frequency.setTargetAtTime(c * .3, when + .02, .12);
    amp.gain.setValueAtTime(0, when); amp.gain.linearRampToValueAtTime(peak * .75, when + .008);
    amp.gain.setTargetAtTime(peak * .5, when + .02, .08);
    end = when + dur; amp.gain.setTargetAtTime(0, end, .05); end += .3;
  } else {                                                            // 鋼琴風格：敲擊後自然衰減
    osc('triangle', f, .7); osc(v.wave2, f * 2, v.mix2); osc('sine', f * 3, .08);
    filt.frequency.setValueAtTime((1200 + note.bright * 4800) * v.cut, when);
    filt.frequency.setTargetAtTime(700 * v.cut, when + .01, .4);
    const decay = Math.min(2.6, .35 + dur * 1.4);
    amp.gain.setValueAtTime(0, when); amp.gain.linearRampToValueAtTime(peak, when + .004);
    amp.gain.setTargetAtTime(0, when + .006, decay / 4);
    end = when + decay + .2;
  }
  filt.connect(amp);
  if (pan) { pan.pan.value = v.pan; amp.connect(pan); pan.connect(out); } else amp.connect(out);
  for (const o of oscs) { o.start(when); o.stop(end); }
  oscs[0].onended = () => { try { amp.disconnect(); } catch {} };
  return end;
}
