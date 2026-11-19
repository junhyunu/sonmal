// Draws a signer figure (head, shoulders, arms, 21-point hands) from landmark frames.
// Used for the example animations, the AI's signed reply and the live camera overlay.

export const HAND_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const palette = () => ({
  main: css("--hand-main") || "#E5583F",
  other: css("--hand-other") || "#1E8478",
  body: css("--figure") || "#E9D9C8",
  bodyLine: css("--figure-line") || "#CDB8A2",
  ink: css("--ink") || "#2A1E14",
});

/** Draw one hand skeleton. pts are canvas coords. */
export function drawHand(ctx, pts, color, lw) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const [a, b] of HAND_EDGES) { ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[b][0], pts[b][1]); }
  ctx.stroke();
  ctx.fillStyle = color;
  for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, lw * 0.75, 0, Math.PI * 2); ctx.fill(); }
}

/** Compute a fixed view box for a clip so the figure doesn't jump between frames. */
function clipView(clip) {
  const f = clip.frames.find((fr) => fr.p) || clip.frames[0];
  const a = clip.aspect;
  const p = f.p;
  const cx = ((p[2] + p[4]) / 2) * a, cy = (p[3] + p[5]) / 2;
  const sw = Math.max(Math.abs(p[2] - p[4]) * a, 0.05);
  return { cx, cy, sw };
}

/** Render a frame of a clip into ctx (W x H) with a stable view; mirror flips horizontally. */
export function drawFigure(ctx, W, H, frame, clip, view, { mirror = true, pal = palette() } = {}) {
  ctx.clearRect(0, 0, W, H);
  if (!frame) return;
  const a = clip.aspect;
  const s = Math.min(W / (view.sw * 3.2), H / (view.sw * 2.7)); // units -> px
  const ox = W / 2, oy = H * 0.36;
  const X = (x) => { const v = (x * a - view.cx) * s; return ox + (mirror ? -v : v); };
  const Y = (y) => oy + (y - view.cy) * s;
  const sw = view.sw * s;
  const p = frame.p;

  if (p) {
    const nose = [X(p[0]), Y(p[1])];
    const ls = [X(p[2]), Y(p[3])], rs = [X(p[4]), Y(p[5])];
    // torso
    ctx.fillStyle = pal.body;
    ctx.beginPath();
    const midX = (ls[0] + rs[0]) / 2;
    const l = ls[0] < rs[0] ? ls : rs, r = ls[0] < rs[0] ? rs : ls;
    ctx.moveTo(l[0], l[1]);
    ctx.quadraticCurveTo(midX, l[1] - sw * 0.12, r[0], r[1]);
    ctx.lineTo(r[0] + sw * 0.06, H + 10);
    ctx.lineTo(l[0] - sw * 0.06, H + 10);
    ctx.closePath();
    ctx.fill();
    // head + neck
    const headR = sw * 0.3;
    const headY = Math.min(nose[1], (ls[1] + rs[1]) / 2 - headR * 1.55);
    ctx.fillRect(midX - sw * 0.1, headY, sw * 0.2, (ls[1] + rs[1]) / 2 - headY);
    ctx.beginPath();
    ctx.ellipse(nose[0], headY, headR * 0.86, headR, 0, 0, Math.PI * 2);
    ctx.fill();
    // arms: shoulder -> elbow -> wrist (hand wrist if a hand is near this pose wrist)
    const arms = [[2, 6, 10], [4, 8, 12]];
    ctx.strokeStyle = pal.bodyLine;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = sw * 0.16;
    for (const [si, ei, wi] of arms) {
      let wx = p[wi], wy = p[wi + 1];
      let best = null, bd = 0.08;
      for (const h of frame.h) {
        const d = Math.hypot((h[0][0] - wx) * a, h[0][1] - wy);
        if (d < bd) { bd = d; best = h; }
      }
      if (best) { wx = best[0][0]; wy = best[0][1]; }
      ctx.beginPath();
      ctx.moveTo(X(p[si]), Y(p[si + 1]));
      ctx.lineTo(X(p[ei]), Y(p[ei + 1]));
      ctx.lineTo(X(wx), Y(wy));
      ctx.stroke();
    }
  }
  const lw = Math.max(2, sw * 0.035);
  frame.h.forEach((h, i) => {
    const main = (frame.s?.[i] ?? "R") === "R";
    drawHand(ctx, h.map(([x, y]) => [X(x), Y(y)]), main ? pal.main : pal.other, lw);
  });
}

/**
 * Plays one clip or a sequence of clips on a canvas.
 * onWord(index) fires when a clip in the sequence starts; onEnd fires after the last one.
 */
export class SignPlayer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.raf = 0;
    this.mirror = true;
    this.speed = 1;
  }
  fit() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }
  /** Draw a representative still frame (the frame with the most hand points, middle of the sign). */
  still(clip) {
    this.stop();
    this.fit();
    const withHands = clip.frames.filter((f) => f.h.length);
    const fr = withHands[Math.floor(withHands.length / 2)] || clip.frames[0];
    drawFigure(this.ctx, this.canvas.width, this.canvas.height, fr, clip, clipView(clip), { mirror: this.mirror });
  }
  play(clips, { loop = false, onWord, onEnd } = {}) {
    this.stop();
    this.fit();
    const list = Array.isArray(clips) ? clips : [clips];
    if (!list.length) return;
    let ci = 0, start = performance.now();
    const views = list.map(clipView);
    onWord?.(0);
    const tick = (now) => {
      const clip = list[ci];
      const fi = Math.floor(((now - start) / 1000) * clip.fps * this.speed);
      if (fi >= clip.frames.length) {
        ci++;
        if (ci >= list.length) {
          if (loop) ci = 0;
          else { this.raf = 0; onEnd?.(); return; }
        }
        start = now;
        onWord?.(ci);
        this.raf = requestAnimationFrame(tick);
        return;
      }
      drawFigure(this.ctx, this.canvas.width, this.canvas.height, clip.frames[fi], clip, views[ci], { mirror: this.mirror });
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  get playing() { return !!this.raf; }
}
