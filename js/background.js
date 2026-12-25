// Live background. One fixed <canvas>, three scenes, tuned to stay cheap:
// - low internal resolution for the soft scenes (gradients hide it)
// - ~30 fps cap, paused when the tab is hidden
// - static single frame for "reduce motion" and "data saver"
// - "mood" quietly warms the glow when the money plan is under pressure

export const PALETTES = {
  emerald: { label: "Emerald", colors: [[16, 185, 129], [20, 160, 190], [56, 140, 248]] },
  sapphire: { label: "Sapphire", colors: [[59, 130, 246], [6, 182, 212], [129, 140, 248]] },
  violet: { label: "Violet", colors: [[139, 92, 246], [217, 70, 239], [59, 130, 246]] },
  gold: { label: "Gold", colors: [[245, 158, 11], [244, 63, 94], [250, 204, 21]] },
};
export const SCENES = {
  aurora: "Aurora",
  constellation: "Constellation",
  horizon: "Horizon",
  off: "Off",
};

const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const WARM = [245, 120, 60];

export function createBackground(canvas) {
  const ctx = canvas.getContext?.("2d", { alpha: false });
  if (!ctx) return { setScene() {}, setPalette() {}, setMood() {} };
  const reduceQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let scene = "aurora";
  let palette = PALETTES.emerald.colors;
  let mood = 0; // 0 calm .. 1 pressured
  let moodTarget = 0;
  let w = 0;
  let h = 0;
  let scale = 0.5;
  let raf = 0;
  let lastFrame = 0;
  let time = 0;
  let dots = [];
  const pointer = { x: -999, y: -999 };

  const isStatic = () => Boolean(reduceQuery?.matches || navigator.connection?.saveData);

  function seedDots() {
    const count = Math.max(22, Math.min(64, Math.round((w * h) / 21000)));
    dots = Array.from({ length: count }, (_, i) => ({
      x: ((i * 97) % 100) / 100 * w, y: ((i * 53) % 100) / 100 * h,
      vx: (((i * 31) % 17) - 8) / 40, vy: (((i * 19) % 13) - 6) / 40,
      r: 0.8 + ((i * 7) % 5) / 4,
    }));
  }

  function resize() {
    w = window.innerWidth;
    h = window.innerHeight;
    scale = scene === "constellation" ? Math.min(window.devicePixelRatio || 1, 1.5) : 0.5;
    canvas.width = Math.max(2, Math.round(w * scale));
    canvas.height = Math.max(2, Math.round(h * scale));
    if (scene === "constellation") seedDots();
    frame(performance.now(), true);
  }

  function base() {
    const c = palette[0];
    ctx.fillStyle = `rgb(${5 + (c[0] * 0.04) | 0},${8 + (c[1] * 0.04) | 0},${12 + (c[2] * 0.05) | 0})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function glow(x, y, radius, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function drawAurora(t) {
    base();
    const W = canvas.width;
    const H = canvas.height;
    const R = Math.max(W, H) * 0.62;
    ctx.globalCompositeOperation = "lighter";
    const blobs = [
      [0.2, 0.15, 0.00, palette[0], 0.34], [0.8, 0.25, 1.7, palette[1], 0.28],
      [0.5, 0.85, 3.1, palette[2], 0.26], [0.1, 0.75, 4.4, palette[1], 0.16],
      [0.9, 0.8, 5.3, palette[0], 0.16],
    ];
    for (const [bx, by, phase, color, alpha] of blobs) {
      const x = (bx + Math.sin(t * 0.00011 + phase) * 0.16) * W;
      const y = (by + Math.cos(t * 0.00009 + phase * 1.3) * 0.12) * H;
      glow(x, y, R * (0.8 + 0.15 * Math.sin(t * 0.00007 + phase)), mix(color, WARM, mood * 0.5), alpha * (1 - mood * 0.25));
    }
    if (mood > 0.02) glow(W * 0.85, H * 0.95, R * 0.7, WARM, 0.22 * mood);
    ctx.globalCompositeOperation = "source-over";
    const v = ctx.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, "rgba(4,7,10,0.15)");
    v.addColorStop(1, "rgba(4,7,10,0.55)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }

  function drawConstellation(t, dt) {
    base();
    glow(w * scale * 0.5, -h * scale * 0.05, Math.max(w, h) * scale * 0.7, mix(palette[0], WARM, mood * 0.5), 0.3);
    glow(w * scale * 0.9, h * scale * 0.9, Math.max(w, h) * scale * 0.5, palette[2], 0.12);
    ctx.save();
    ctx.scale(scale, scale);
    const link = Math.min(150, Math.max(90, w / 9));
    const c = mix(palette[1], [255, 255, 255], 0.25);
    for (const d of dots) {
      d.x += d.vx * dt * 0.06;
      d.y += d.vy * dt * 0.06;
      if (d.x < -10) d.x = w + 10; else if (d.x > w + 10) d.x = -10;
      if (d.y < -10) d.y = h + 10; else if (d.y > h + 10) d.y = -10;
      const px = d.x - pointer.x;
      const py = d.y - pointer.y;
      const pd = Math.hypot(px, py);
      if (pd < 120 && pd > 0.1) { d.x += (px / pd) * 0.35; d.y += (py / pd) * 0.35; }
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < dots.length; i += 1) {
      for (let j = i + 1; j < dots.length; j += 1) {
        const dist = Math.hypot(dots[i].x - dots[j].x, dots[i].y - dots[j].y);
        if (dist < link) {
          ctx.strokeStyle = rgba(c, (1 - dist / link) * 0.22);
          ctx.beginPath();
          ctx.moveTo(dots[i].x, dots[i].y);
          ctx.lineTo(dots[j].x, dots[j].y);
          ctx.stroke();
        }
      }
    }
    for (const d of dots) {
      ctx.fillStyle = rgba(c, 0.75);
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawHorizon(t) {
    base();
    const W = canvas.width;
    const H = canvas.height;
    const hy = H * 0.58;
    const sky = ctx.createLinearGradient(0, 0, 0, hy);
    sky.addColorStop(0, rgba(mix(palette[2], [0, 0, 0], 0.8), 0.9));
    sky.addColorStop(1, rgba(mix(palette[0], WARM, mood * 0.6), 0.22));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, hy);
    glow(W * 0.5, hy, Math.max(W, H) * 0.55, mix(palette[0], WARM, mood * 0.6), 0.45);
    const sun = Math.min(W, H) * 0.16;
    const sg = ctx.createLinearGradient(0, hy - sun, 0, hy);
    sg.addColorStop(0, rgba(palette[1], 0.55));
    sg.addColorStop(1, rgba(mix(palette[0], WARM, mood * 0.6), 0.85));
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(W * 0.5, hy, sun, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = "rgba(4,7,10,0.96)";
    ctx.fillRect(0, hy, W, H - hy);
    ctx.strokeStyle = rgba(palette[1], 0.34);
    ctx.lineWidth = 1;
    const speed = (t * 0.00012) % 1;
    for (let i = 0; i < 16; i += 1) {
      const p = ((i + speed) / 16) ** 2.2;
      const y = hy + p * (H - hy);
      ctx.globalAlpha = 0.15 + p * 0.85;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.5;
    for (let i = -10; i <= 10; i += 1) {
      ctx.beginPath();
      ctx.moveTo(W * 0.5 + i * W * 0.012, hy);
      ctx.lineTo(W * 0.5 + i * W * 0.17, H);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const fade = ctx.createLinearGradient(0, 0, 0, H);
    fade.addColorStop(0, "rgba(4,7,10,0.1)");
    fade.addColorStop(1, "rgba(4,7,10,0.5)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, H);
  }

  function frame(now, force = false) {
    if (scene === "off") return;
    const dt = Math.min(64, now - (time || now));
    time = now;
    mood += (moodTarget - mood) * 0.04;
    if (scene === "aurora") drawAurora(now);
    else if (scene === "constellation") drawConstellation(now, dt);
    else drawHorizon(now);
    void force;
  }

  function loop(now) {
    raf = 0;
    if (document.hidden || scene === "off" || isStatic()) return;
    if (now - lastFrame >= 32) { lastFrame = now; frame(now); }
    raf = requestAnimationFrame(loop);
  }
  function start() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (scene === "off") {
      canvas.hidden = true;
      return;
    }
    canvas.hidden = false;
    if (isStatic()) frame(performance.now(), true);
    else raf = requestAnimationFrame(loop);
  }

  window.addEventListener("resize", () => {
    clearTimeout(resize.timer);
    resize.timer = setTimeout(resize, 150);
  }, { passive: true });
  document.addEventListener("visibilitychange", start);
  reduceQuery?.addEventListener?.("change", start);
  window.addEventListener("pointermove", (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });
  window.addEventListener("pointerleave", () => { pointer.x = -999; pointer.y = -999; });

  resize();
  start();

  return {
    setScene(name) {
      scene = Object.hasOwn(SCENES, name) ? name : "aurora";
      resize();
      start();
    },
    setPalette(name) {
      palette = (PALETTES[name] || PALETTES.emerald).colors;
      if (isStatic()) frame(performance.now(), true);
    },
    setMood(value) {
      moodTarget = Math.max(0, Math.min(1, value));
      if (isStatic()) { mood = moodTarget; frame(performance.now(), true); }
    },
  };
}
