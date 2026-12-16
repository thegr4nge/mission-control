// All sound is made here, from oscillators and noise: no files, and silent until asked for.
let ctx = null, master = null, on = false;

function boot() {
  ctx = new AudioContext();
  master = ctx.createGain(); master.gain.value = 0;
  master.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
  const filter = ctx.createBiquadFilter(), g = ctx.createGain();
  filter.type = "lowpass"; filter.frequency.value = 420; g.gain.value = 0.11;
  filter.connect(g).connect(master);
  for (const [f, d] of [[55, -4], [55, 5], [82.4, 3], [110, -6], [164.8, 4]]) {
    const o = ctx.createOscillator(), v = ctx.createGain();
    o.type = "sawtooth"; o.frequency.value = f; o.detune.value = d; v.gain.value = 0.2;
    o.connect(v).connect(filter); o.start();
  }
  const lfo = ctx.createOscillator(), depth = ctx.createGain();
  lfo.frequency.value = 0.045; depth.gain.value = 190; lfo.connect(depth).connect(filter.frequency); lfo.start();
}

function noise(secs, type, shape) {
  const t = ctx.currentTime, b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = b; s.loop = true; f.type = type; g.gain.setValueAtTime(0.0001, t);
  shape(t, f, g.gain); s.connect(f).connect(g).connect(master); s.start(t); s.stop(t + secs);
}

export const sound = {
  get on() { return on; },
  set(v) {
    on = v;
    if (v && !ctx) boot();
    if (ctx) { ctx.resume(); master.gain.setTargetAtTime(v ? 0.75 : 0, ctx.currentTime, 0.5); }
  },
  /** A soft click; costly routes sound lower. */
  tick(pitch = 0.5) {
    if (!on) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 1500 - 1050 * Math.min(pitch, 1);
    g.gain.setValueAtTime(0.045, t); g.gain.exponentialRampToValueAtTime(0.0004, t + 0.09);
    o.connect(g).connect(master); o.start(t); o.stop(t + 0.1);
  },
  sweep(secs = 3, up = true) {
    if (!on) return;
    noise(secs, "bandpass", (t, f, g) => {
      f.Q.value = 0.8; f.frequency.setValueAtTime(up ? 140 : 900, t); f.frequency.exponentialRampToValueAtTime(up ? 900 : 120, t + secs);
      g.linearRampToValueAtTime(0.16, t + secs * 0.45); g.linearRampToValueAtTime(0.0001, t + secs);
    });
  },
  burn(secs = 4) {
    if (!on) return;
    noise(secs, "lowpass", (t, f, g) => {
      f.frequency.value = 170; g.linearRampToValueAtTime(0.9, t + 0.3); g.setValueAtTime(0.9, t + secs * 0.6); g.linearRampToValueAtTime(0.0001, t + secs);
    });
  },
  chord(good) {
    if (!on) return;
    (good ? [220, 277.2, 329.6, 440] : [196, 233.1, 293.7]).forEach((h, i) => {
      const t = ctx.currentTime + i * 0.13, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "triangle"; o.frequency.value = h;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.09, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0003, t + 3.2);
      o.connect(g).connect(master); o.start(t); o.stop(t + 3.3);
    });
  },
};
