// Sign recognizer: landmark sequences -> normalized features -> DTW nearest template.
// Frame format (same as data/signs.json):
//   { p: [noseX,noseY, lShX,lShY, rShX,rShY, lElX,lElY, rElX,rElY, lWrX,lWrY, rWrX,rWrY] | null,
//     h: [[[x,y]*21], ...], s: ['L'|'R', ...] }
// Coordinates are image-normalized (0..1) from an UNMIRRORED frame.

export const DOMINANT_LABEL = "R"; // MediaPipe label of the signer's main hand in the dictionary videos
const N = 24;            // resampled sequence length
const BAND = 6;          // DTW band
const MISS = 1.6;        // cost when a hand is present in one frame and missing in the other
const REST_Y = 1.45;     // wrist this many shoulder-widths below the shoulder line counts as "resting"

/** Convert one raw frame to a feature frame. `ref` carries the last good body reference. */
function featurizeFrame(f, aspect, ref, leftHanded) {
  if (f.p) {
    let lx = f.p[2] * aspect, rx = f.p[4] * aspect;
    const ly = f.p[3], ry = f.p[5];
    const sc = Math.max(Math.abs(lx - rx), 0.05);
    ref = { cx: (lx + rx) / 2, cy: (ly + ry) / 2, sc };
  }
  if (!ref) return { ref, feat: null };
  const slots = [null, null];
  const hands = f.h.map((pts, i) => {
    let label = f.s?.[i] ?? "R";
    let P = pts.map(([x, y]) => [x * aspect, y]);
    if (leftHanded) {
      P = P.map(([x, y]) => [2 * ref.cx - x, y]);
      label = label === "L" ? "R" : "L";
    }
    return { label, P };
  });
  // assign: dominant label -> slot 0. If both share a label, the hand nearer the dominant side wins.
  if (hands.length === 2 && hands[0].label === hands[1].label) {
    hands.sort((a, b) => a.P[0][0] - b.P[0][0]); // smaller x (image-left) = signer's right in unmirrored view
    hands[0].label = DOMINANT_LABEL;
    hands[1].label = DOMINANT_LABEL === "R" ? "L" : "R";
  }
  for (const hd of hands.slice(0, 2)) {
    const slot = hd.label === DOMINANT_LABEL ? 0 : 1;
    const [wx, wy] = hd.P[0];
    const ps = Math.max(Math.hypot(hd.P[9][0] - wx, hd.P[9][1] - wy), 1e-3);
    const shape = [];
    for (let j = 1; j < 21; j++) shape.push((hd.P[j][0] - wx) / ps, (hd.P[j][1] - wy) / ps);
    slots[slot] = { loc: [(wx - ref.cx) / ref.sc, (wy - ref.cy) / ref.sc], shape };
  }
  return { ref, feat: slots };
}

const isActive = (feat) => feat && feat.some((s) => s && s.loc[1] < REST_Y);

/** Longest run of active frames, bridging gaps up to maxGap frames. Returns [a, b] or null. */
export function activeRange(flags, maxGap = 8) {
  let best = null, start = -1, last = -1;
  for (let i = 0; i <= flags.length; i++) {
    const on = i < flags.length && flags[i];
    if (on) {
      if (start < 0 || i - last > maxGap + 1) {
        if (start >= 0 && (!best || last - start > best[1] - best[0])) best = [start, last];
        start = i;
      }
      last = i;
    }
  }
  if (start >= 0 && (!best || last - start > best[1] - best[0])) best = [start, last];
  return best;
}

/** Raw frames -> fixed-length feature sequence (or null if no signing found). */
export function featurize(frames, aspect, { leftHanded = false } = {}) {
  let ref = null;
  const feats = [];
  for (const f of frames) {
    const r = featurizeFrame(f, aspect, ref, leftHanded);
    ref = r.ref;
    feats.push(r.feat);
  }
  const range = activeRange(feats.map(isActive));
  if (!range) return null;
  const seg = feats.slice(range[0], range[1] + 1);
  // fill short tracking gaps per slot (carry forward up to 4 frames)
  for (let s = 0; s < 2; s++) {
    let last = null, gap = 0;
    for (const fr of seg) {
      if (!fr) continue;
      if (fr[s]) { last = fr[s]; gap = 0; }
      else if (last && gap < 4) { fr[s] = last; gap++; }
    }
  }
  const valid = seg.filter(Boolean);
  if (valid.length < 4) return null;
  const out = [];
  for (let i = 0; i < N; i++) out.push(valid[Math.round((i * (valid.length - 1)) / (N - 1))]);
  return out;
}

function slotDist(a, b) {
  if (!a && !b) return 0;
  if (!a || !b) return MISS;
  const dl = Math.hypot(a.loc[0] - b.loc[0], a.loc[1] - b.loc[1]);
  let ds = 0;
  for (let j = 0; j < a.shape.length; j += 2) ds += Math.hypot(a.shape[j] - b.shape[j], a.shape[j + 1] - b.shape[j + 1]);
  ds /= a.shape.length / 2;
  return 1.0 * dl + 0.9 * ds;
}
const frameDist = (x, y) => slotDist(x[0], y[0]) + 0.6 * slotDist(x[1], y[1]);

export function dtw(A, B) {
  const n = A.length, m = B.length, INF = 1e9;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  D[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    const lo = Math.max(1, i - BAND), hi = Math.min(m, i + BAND);
    for (let j = lo; j <= hi; j++) {
      const c = frameDist(A[i - 1], B[j - 1]);
      D[i][j] = c + Math.min(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1]);
    }
  }
  return D[n][m] / (n + m);
}

/** templates: [{key, seq}] ; returns sorted [{key, dist}] best per key, plus a 0..1 confidence on the best. */
export function classify(seq, templates) {
  const best = new Map();
  for (const t of templates) {
    const d = dtw(seq, t.seq);
    if (!best.has(t.key) || d < best.get(t.key)) best.set(t.key, d);
  }
  const ranked = [...best].map(([key, dist]) => ({ key, dist })).sort((a, b) => a.dist - b.dist);
  if (ranked.length) {
    const d0 = ranked[0].dist, d1 = ranked[1]?.dist ?? d0 * 2;
    // confidence: absolute closeness blended with margin over the runner-up
    const abs = Math.max(0, 1 - d0 / 1.6);
    const margin = Math.min(1, (d1 - d0) / (d0 + 1e-6));
    ranked[0].confidence = Math.round((0.6 * abs + 0.4 * margin) * 100) / 100;
  }
  return ranked;
}
