// Nav Cam: finding the painted lines of the car's own lane in the camera picture, several times a second.
//
// What it gives (in `lane`): how far the camera is tilted, which way the road runs in the picture, and how
// far to the left and right of the camera the two lines of the lane are. nav.js uses that to lay the blue
// band and its arrows exactly between the lines. When no lines can be seen (no paint, night, a jam), `lane.conf`
// falls to 0 and the band goes back to being placed from GPS and the map.
//
// How: the picture is shrunk and turned grey. Paint is a thin bright stripe with darker road on both sides,
// so each row is searched for such stripes. Lines painted along the road all aim at one spot in the picture
// (where the road meets the horizon). That spot is found by trying spots and keeping the one where the
// stripes fall onto the fewest, sharpest lines; the first clear line on each side of the car is its lane.

const LANE_LONG = 256;        // the picture is shrunk to this many points on its long side
const LANE_M = 2.6;           // lines further to the side than this (sideways distance / camera height) are other lanes
const LANE_MIN_M = 0.22;      // nearer than this is under the car: arrows and words painted in the lane
const LANE_BINS = 104;        // slopes from -LANE_M to +LANE_M in steps of 0.05

// Bright stripes: for every row, the middle of each stripe that is brighter than the road on both sides.
// Returns x, y, x, y, ... The stripe width looked for grows down the picture, as paint looks wider close by.
function lanePoints(g, W, H, vy0, x0, x1, yTop, yBot) {
  const pts = [];
  for (let y = Math.max(1, Math.round(yTop)); y <= yBot; y++) {
    const t = Math.max(2, Math.min(14, Math.round(0.14 * (y - vy0)))), row = y * W, xe = Math.min(x1, W - t);
    let run = 0, bx = 0, n = 0;
    for (let x = Math.max(x0, t); x <= xe; x++) {
      const c = g[row + x], l = g[row + x - t], r = g[row + x + t];
      const v = x < xe ? 2 * c - l - r - Math.abs(l - r) : 0;
      if (v > 34) { if (!run) bx = x; run++; }
      else if (run) { if (run <= t * 2 + 3 && n < 14) { pts.push(bx + (run - 1) / 2, y); n++; } run = 0; }   // the middle of the stripe
    }
  }
  return pts;
}

// o: x0, x1, y1 = the part of the picture to look at; vx0, vy0 = where the road is expected to meet the
// horizon; rx, ry, sx, sy = how far around that to try and in what steps; pL, pR = the slopes found last time.
// Returns null, or { vx, vy, L, R, n } where L and R are null or { m: slope, c: stripes on it, span: rows }.
function laneFind(g, W, H, o) {
  const pts = lanePoints(g, W, H, o.vy0, o.x0, o.x1, o.vy0 - o.ry + 8, o.y1), n = pts.length / 2;
  if (n < 12) return null;
  const h = new Int32Array(LANE_BINS + 2);
  let best = -1, bvx = 0, bvy = 0;
  for (let vy = o.vy0 - o.ry; vy <= o.vy0 + o.ry + 0.01; vy += o.sy) for (let vx = o.vx0 - o.rx; vx <= o.vx0 + o.rx + 0.01; vx += o.sx) {
    h.fill(0);
    for (let i = 0; i < pts.length; i += 2) {
      const dy = pts[i + 1] - vy; if (dy < 8) continue;
      const m = (pts[i] - vx) / dy; if (m <= -LANE_M || m >= LANE_M || (m > -LANE_MIN_M && m < LANE_MIN_M)) continue;
      h[((m + LANE_M) * 20) | 0]++;
    }
    let s = 0; for (let b = 0; b < LANE_BINS; b++) { const c = h[b] + h[b + 1]; s += c * c; }
    if (s > best) { best = s; bvx = vx; bvy = vy; }
  }
  // once more at the best spot, remembering how many rows each slope was seen on
  const cnt = new Int32Array(LANE_BINS + 2), sum = new Float64Array(LANE_BINS + 2), lo = new Int32Array(LANE_BINS + 2).fill(1e9), hi = new Int32Array(LANE_BINS + 2).fill(-1);
  for (let i = 0; i < pts.length; i += 2) {
    const y = pts[i + 1], dy = y - bvy; if (dy < 8) continue;
    const m = (pts[i] - bvx) / dy; if (m <= -LANE_M || m >= LANE_M) continue;
    const b = ((m + LANE_M) * 20) | 0; cnt[b]++; sum[b] += m; if (y < lo[b]) lo[b] = y; if (y > hi[b]) hi[b] = y;
  }
  const win = b => { let c = 0, s = 0, a = 1e9, z = -1; for (let k = b - 1; k <= b + 1; k++) { if (k < 0 || k > LANE_BINS) continue; c += cnt[k]; s += sum[k]; if (lo[k] < a) a = lo[k]; if (hi[k] > z) z = hi[k]; } return { c, m: c ? s / c : 0, span: z - a }; };
  const spanMin = Math.max(10, 0.2 * (o.y1 - bvy));
  // dir -1: left of the car, +1: right. Walking outwards from the car, the first clear line is the edge of
  // the car's own lane (a line found last time is kept if it is still there).
  const pick = (dir, prev) => {
    const list = []; let top = 0;
    for (let a = LANE_MIN_M + 0.05; a < LANE_M - 0.05; a += 0.05) { const w = win(((dir * a + LANE_M) * 20) | 0); if (w.c >= 8 && w.span >= spanMin) { list.push(w); if (w.c > top) top = w.c; } }
    if (!list.length) return null;
    const near = at => { let q = null; for (const w of list) if (Math.abs(w.m - at) < 0.13 && (!q || w.c > q.c)) q = w; return q; };
    if (prev != null) { let q = null; for (const w of list) if (Math.abs(w.m - prev) < 0.3 && w.c >= top * 0.2 && (!q || w.c > q.c)) q = w; if (q) return q; }
    for (const w of list) if (w.c >= top * 0.22) return near(w.m);
    return null;
  };
  const L = pick(-1, o.pL), R = pick(1, o.pR);
  // Sharpen: draw the best straight line through the stripes of each of the two lines; where the two cross is
  // where the road meets the horizon, finer than the spots that were tried.
  const fit = s => {
    if (!s) return null;
    let k = 0, sy = 0, sx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < pts.length; i += 2) { const x = pts[i], y = pts[i + 1], dy = y - bvy; if (dy < 8 || Math.abs((x - bvx) / dy - s.m) > 0.09) continue; k++; sy += y; sx += x; syy += y * y; sxy += x * y; }
    const den = k * syy - sy * sy; if (k < 6 || Math.abs(den) < 1e-6) return null;
    const b = (k * sxy - sx * sy) / den; return { a: (sx - b * sy) / k, b };
  };
  const fL = fit(L), fR = fit(R);
  if (fL && fR && fR.b - fL.b > 0.5) {
    const vy = (fR.a - fL.a) / (fL.b - fR.b), vx = fL.a + fL.b * vy;
    if (Math.abs(vy - bvy) <= 4 && Math.abs(vx - bvx) <= 5) { bvx = vx; bvy = vy; L.m = fL.b; R.m = fR.b; }
  }
  return { vx: bvx, vy: bvy, L, R, n };
}

// ---- keeping track from one look to the next (browser only from here on) ----
const lane = { conf: 0, vx: null, vy: null, mL: null, mR: null, wm: 2.64, miss: 0, at: 0, pitch: 0, yaw: 0, xl: 0, xr: 0, W: 0, H: 0, both: false, looks: 0, cand: null };
let laneTestSrc = null;     // the test puts a drawn road here in place of the camera
let laneCv = null, laneCx = null, laneGray = null;
function laneReset() { lane.conf = 0; lane.vx = lane.vy = lane.mL = lane.mR = null; lane.miss = 0; lane.both = false; lane.cand = null; }
// paneW, paneH: the size of the camera picture on screen. tilt: the phone's own idea of its tilt, or 0.
function laneTick(now, paneW, paneH, tilt) {
  const locked = lane.vx != null;
  if (now - lane.at < (locked ? 80 : 200)) return;     // 12 looks a second while following, 5 while searching
  lane.at = now;
  const src = laneTestSrc || video, sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  if (!sw || !sh || !paneW || !paneH) return;
  const k = LANE_LONG / Math.max(sw, sh), W = Math.round(sw * k), H = Math.round(sh * k), f = CAM_FOCAL * LANE_LONG;
  if (!laneCv) laneCv = document.createElement('canvas');
  if (laneCv.width !== W || laneCv.height !== H) { laneCv.width = W; laneCv.height = H; laneCx = laneCv.getContext('2d', { willReadFrequently: true }); laneReset(); }
  let d; try { laneCx.drawImage(src, 0, 0, W, H); d = laneCx.getImageData(0, 0, W, H).data; } catch { return; }
  if (!laneGray || laneGray.length !== W * H) laneGray = new Uint8Array(W * H);
  const g = laneGray; for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  lane.W = W; lane.H = H; lane.looks++;
  // only the part of the camera picture that is on screen is looked at (below it may be the dashboard)
  const s = Math.max(paneW / sw, paneH / sh), hw = paneW / s * k / 2, hh = paneH / s * k / 2;
  const o = { x0: Math.max(0, Math.floor(W / 2 - hw)), x1: Math.min(W - 1, Math.ceil(W / 2 + hw)), y1: Math.min(H - 2, Math.floor(H / 2 + hh) - 1),
    vx0: locked ? lane.vx : W / 2, vy0: locked ? lane.vy : H / 2 + f * Math.tan(tilt || 0),
    rx: locked ? 6 : Math.round(W * 0.2), ry: locked ? 5 : Math.round(LANE_LONG * 0.12), sx: locked ? 1.5 : 3, sy: locked ? 1.25 : 2, pL: lane.mL, pR: lane.mR };
  const r = laneFind(g, W, H, o);
  let ok = false;
  if (r && (r.L || r.R)) {
    let mL = r.L ? r.L.m : null, mR = r.R ? r.R.m : null, both = mL != null && mR != null;
    if (both) {
      const wm = mR - mL;
      if (wm < 1.5 || wm > 4.4) { both = false; if (r.L.c >= r.R.c) mR = null; else mL = null; }   // not one lane wide: trust the stronger line
      else lane.wm += (wm - lane.wm) * (locked ? 0.2 : 1);
    }
    // a first sighting needs both lines; after that one line is enough to keep following
    if (both || locked) {
      if (mL == null) mL = mR - lane.wm;
      if (mR == null) mR = mL + lane.wm;
      let sure = mL < -0.1 && mR > 0.1;                  // the car is inside its lane
      // A first sighting only counts once the same two lines have been seen three looks running: one
      // chance pattern (a shadow, the car in front, a kerb) must not pull the band off the road.
      if (sure && !locked) {
        const c = lane.cand, same = c && Math.abs(r.vx - c.vx) <= 8 && Math.abs(r.vy - c.vy) <= 6 && Math.abs(mL - c.mL) <= 0.25 && Math.abs(mR - c.mR) <= 0.25;
        lane.cand = { vx: r.vx, vy: r.vy, mL, mR, n: same ? c.n + 1 : 1 };
        if (lane.cand.n < 3) sure = false;
      }
      if (sure) {
        ok = true; lane.both = both; lane.cand = null;
        const a = locked ? 0.3 : 1;
        lane.vx = locked ? lane.vx + (r.vx - lane.vx) * a : r.vx; lane.vy = locked ? lane.vy + (r.vy - lane.vy) * a : r.vy;
        lane.mL = locked ? lane.mL + (mL - lane.mL) * a : mL; lane.mR = locked ? lane.mR + (mR - lane.mR) * a : mR;
      }
    }
  }
  if (!ok && !locked && !(r && r.L && r.R)) lane.cand = null;
  if (ok) { lane.miss = 0; lane.conf = Math.min(1, lane.conf + 0.2); }
  else { lane.miss++; lane.conf = lane.conf > 0.15 ? lane.conf - 0.1 : 0; if (lane.miss >= 15) laneReset(); }
  if (lane.vx != null) {
    lane.pitch = Math.atan((lane.vy - H / 2) / f);
    const cp = Math.cos(lane.pitch);
    lane.yaw = Math.atan((lane.vx - W / 2) * cp / f);    // how far to the right of straight ahead the road runs
    lane.xl = lane.mL * CAM_HEIGHT / cp; lane.xr = lane.mR * CAM_HEIGHT / cp;   // metres to the right of the camera
  }
}
if (typeof module !== 'undefined') module.exports = { laneFind, lanePoints, LANE_LONG };
