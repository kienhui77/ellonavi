// Nav Cam: finding the painted lines of the car's own lane in the camera picture, several times a second.
//
// What it gives (in `lane`): how far the camera is tilted, which way the road runs in the picture, and how
// far to the left and right of the camera the two lines of the lane are. nav.js uses that to lay the blue
// band and its arrows exactly between the lines. When no lines can be seen (no paint, night, a jam), `lane.conf`
// falls to 0 and the band goes back to being placed from GPS and the map.
//
// How: the picture is shrunk and turned grey. Paint is a thin bright stripe with darker road on both sides,
// so each row is searched for such stripes. Lines painted along the road all aim at one spot in the picture
// (where the road meets the horizon). That spot is found by trying spots and keeping the one that the most
// paint runs toward: a piece of paint only counts for a spot if the piece itself points at it. The first
// clear line on each side of the car is its lane. While the lines are followed, the whole picture is searched
// afresh every second; if that keeps finding the lane somewhere else, the lines are let go and looked
// for again, so a wrong start cannot last.

const LANE_LONG = 256;        // the picture is shrunk to this many points on its long side
const LANE_M = 2.6;           // lines further to the side than this (sideways distance / camera height) are other lanes
const LANE_MIN_M = 0.22;      // nearer than this is under the car: arrows and words painted in the lane
const LANE_BINS = 104;        // slopes from -LANE_M to +LANE_M in steps of 0.05
const LANE_PIECE = 4;          // a piece of paint this many rows long has a direction of its own that can be checked
const LANE_VOTE_M = 5;        // lines out to here (the lanes next door) still help find where the road meets the horizon

// Bright stripes: for every row, the middle of each stripe that is brighter than the road on both sides.
// Returns x, y, x, y, ... with the stripes' widths in .w. The stripe width looked for grows down the picture,
// as paint looks wider close by. A stripe cut off by the edge of the picture is left out (its middle is not known).
function lanePoints(g, W, H, vy0, x0, x1, yTop, yBot) {
  const pts = []; pts.w = [];
  for (let y = Math.max(1, Math.round(yTop)); y <= yBot; y++) {
    const t = Math.max(2, Math.min(14, Math.round(0.14 * (y - vy0)))), row = y * W, xs = Math.max(x0, t), xe = Math.min(x1, W - t);
    let run = 0, bx = 0, n = 0;
    for (let x = xs; x <= xe; x++) {
      const c = g[row + x], l = g[row + x - t], r = g[row + x + t];
      const v = x < xe ? 2 * c - l - r - Math.abs(l - r) : 0;
      if (v > 34) { if (!run) bx = x; run++; }
      else if (run) { if (run <= t * 2 + 3 && n < 14 && bx > xs && x < xe) { pts.push(bx + (run - 1) / 2, y); pts.w.push(run); n++; } run = 0; }   // the middle of the stripe
    }
  }
  return pts;
}

// Joins the stripe middles of neighbouring rows into pieces of paint: one dash, or one stretch of a solid
// line. Each piece gets its own direction (b: how far it moves sideways per row), measured from the piece
// itself; from four rows up that direction can be trusted. That is what tells a real line from a look-alike:
// a dash seen from the wrong spot still runs its own way. wb is how fast the piece gets wider down the
// picture (paint lying on the road looks wider the closer it is; a post or a reflection does not).
// id says for every stripe middle which piece it is in: -1 a stripe on its own, -2 a crooked piece.
function laneChains(pts) {
  const n = pts.length / 2, id = new Int32Array(n).fill(-1), open = [], chains = [];
  const finish = c => {
    if (c.n < 2) return;
    const den = c.n * c.syy - c.sy * c.sy; let ok = Math.abs(den) > 1e-6, a = 0, b = 0;
    if (ok) { b = (c.n * c.sxy - c.sx * c.sy) / den; a = (c.sx - b * c.sy) / c.n; ok = c.n < LANE_PIECE || Math.sqrt(Math.max(0, c.sxx - a * c.sx - b * c.sxy) / c.n) <= 0.8; }
    if (!ok) { for (const i of c.idx) id[i] = -2; return; }
    for (const i of c.idx) id[i] = chains.length;
    chains.push({ n: c.n, b, xc: c.sx / c.n, yc: c.sy / c.n, y0: c.y0, y1: c.ly, w: c.sw / c.n, wb: (c.n * c.swy - c.sw * c.sy) / den });
  };
  for (let i = 0; i < n; i++) {
    const x = pts[2 * i], y = pts[2 * i + 1];
    let best = null, bd = 1e9;
    for (let k = open.length - 1; k >= 0; k--) {
      const c = open[k], dy = y - c.ly;
      if (dy > 2) { finish(c); open.splice(k, 1); continue; }
      if (dy < 1) continue;
      const d = Math.abs(x - (c.n >= 3 ? c.lx + c.sl * dy : c.lx));
      if (d <= (c.n >= 3 ? 2.5 : 5.5 * dy) && d < bd) { best = c; bd = d; }
    }
    if (!best) { best = { n: 0, idx: [], sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, sw: 0, swy: 0, x0: x, y0: y, lx: x, ly: y, sl: 0 }; open.push(best); }
    const c = best; c.n++; c.idx.push(i); c.sx += x; c.sy += y; c.sxx += x * x; c.syy += y * y; c.sxy += x * y; c.sw += pts.w[i]; c.swy += pts.w[i] * y; c.lx = x; c.ly = y;
    if (c.n >= 2) c.sl = (x - c.x0) / (y - c.y0);
  }
  open.forEach(finish);
  return { chains, id };
}

// o: x0, x1, y1 = the part of the picture to look at; vx0, vy0 = where the road is expected to meet the
// horizon; rx, ry, sx, sy = how far around that to try and in what steps; pL, pR = the slopes found last time;
// locked = the lines are being followed already.
// Returns null, or { vx, vy, L, R, n } where L and R are null or { m: slope, c: stripes on it, span: rows, v: checked stripes,
// hs, long, rho: what the line is made of (see made() below) }.
function laneFind(g, W, H, o) {
  const pts = lanePoints(g, W, H, o.vy0, o.x0, o.x1, o.vy0 - o.ry + 8, o.y1), n = pts.length / 2;
  if (n < 12) return null;
  const { chains, id } = laneChains(pts);
  if (!chains.length) return null;
  // Does this piece of paint run toward the spot vx, vy? Gives how well (0 to 1, slope left in am), or -1 if
  // it runs another way, starts above the spot, is not as wide as paint on the road would look at that
  // height, or is as wide far away as close by (so it is not lying on the road).
  let am = 0;
  const aim = (c, vx, vy) => {
    const dy = c.yc - vy; if (c.y0 < vy - 1 || dy < 4) return -1;
    const tol = 0.05 + 0.8 / c.n + 1.5 / dy; am = (c.xc - vx) / dy;
    const d = Math.abs(am - c.b); if (d > tol) return -1;
    const r = c.w / dy; if (r < 0.03 || r > 0.45) return -1;
    if (c.n >= 14 && c.wb < 0.35 * (c.w - 0.8) / dy - 0.02) return -1;
    return 1 - (d / tol) * (d / tol);
  };
  // Every spot is marked by how much checked paint runs toward it, counting extra what both sides of the car
  // have in common: a spot that only one line points at (anywhere along that line would do) loses to the
  // spot where the lines of both sides meet. One long piece counts for little more than a dash, so a single
  // bright bar cannot outweigh a line. While searching, spots far from where the horizon is expected lose a little.
  const mark = (vx, vy) => {
    let S = 0, SL = 0, SR = 0;
    for (const c of chains) {
      if (c.n < LANE_PIECE) continue;
      const q = aim(c, vx, vy);
      if (q < 0 || am <= -LANE_VOTE_M || am >= LANE_VOTE_M || (am > -LANE_MIN_M && am < LANE_MIN_M)) continue;
      const wt = q * (Math.min(c.n, 14) + 0.3 * Math.max(0, c.n - 14));
      S += wt; if (am > -LANE_M && am < LANE_M) { if (am < 0) SL += wt; else SR += wt; }
    }
    let sc = S + Math.min(SL, SR);
    if (!o.locked && o.rx && o.ry) { const ex = (vx - o.vx0) / o.rx, ey = (vy - o.vy0) / o.ry; sc *= 1 - 0.15 * ex * ex - 0.15 * ey * ey; }
    return sc;
  };
  // First in coarse steps over the whole range; then, around the best few, in fine steps. The fine steps
  // matter: steep lines (the lanes next door) and far pieces only point at a spot that is right to the point.
  const tops = [];
  for (let vy = o.vy0 - o.ry; vy <= o.vy0 + o.ry + 0.01; vy += o.sy) for (let vx = o.vx0 - o.rx; vx <= o.vx0 + o.rx + 0.01; vx += o.sx) {
    const sc = mark(vx, vy); if (sc <= 0) continue;
    let k = tops.findIndex(t => Math.abs(t.vx - vx) < 7 && Math.abs(t.vy - vy) < 5);
    if (k >= 0) { if (sc > tops[k].sc) tops[k] = { sc, vx, vy }; }
    else if (tops.length < 5) tops.push({ sc, vx, vy });
    else { k = 0; for (let i = 1; i < 5; i++) if (tops[i].sc < tops[k].sc) k = i; if (sc > tops[k].sc) tops[k] = { sc, vx, vy }; }
  }
  let best = -1, bvx = 0, bvy = 0;
  for (const t of tops) for (let vy = t.vy - o.sy; vy <= t.vy + o.sy + 0.01; vy += 0.5) for (let vx = t.vx - o.sx; vx <= t.vx + o.sx + 0.01; vx += 0.75) {
    const sc = mark(vx, vy); if (sc > best) { best = sc; bvx = vx; bvy = vy; }
  }
  if (best <= 0) return null;
  // The two lines of the car's lane, seen from the spot vx, vy. Stripes in a piece that runs another way are
  // left out; a line must hold at least one piece whose own direction was checked.
  const linesAt = (vx, vy) => {
    const okc = chains.map(c => aim(c, vx, vy) >= 0), use = new Uint8Array(n);
    const cnt = new Int32Array(LANE_BINS + 2), ver = new Int32Array(LANE_BINS + 2), sum = new Float64Array(LANE_BINS + 2), lo = new Int32Array(LANE_BINS + 2).fill(1e9), hi = new Int32Array(LANE_BINS + 2).fill(-1);
    for (let i = 0; i < n; i++) {
      const ci = id[i]; if (ci < 0 || !okc[ci]) continue;
      const y = pts[2 * i + 1], dy = y - vy; if (dy < 8) continue;
      use[i] = 1;
      const m = (pts[2 * i] - vx) / dy; if (m <= -LANE_M || m >= LANE_M) continue;
      const b = ((m + LANE_M) * 20) | 0; cnt[b]++; sum[b] += m; if (chains[ci].n >= LANE_PIECE) ver[b]++; if (y < lo[b]) lo[b] = y; if (y > hi[b]) hi[b] = y;
    }
    const win = b => { let c = 0, s = 0, v = 0, a = 1e9, z = -1; for (let k = b - 1; k <= b + 1; k++) { if (k < 0 || k > LANE_BINS) continue; c += cnt[k]; s += sum[k]; v += ver[k]; if (lo[k] < a) a = lo[k]; if (hi[k] > z) z = hi[k]; } return { c, m: c ? s / c : 0, span: z - a, v }; };
    const spanMin = Math.max(10, 0.2 * (o.y1 - vy));
    // dir -1: left of the car, +1: right. Walking outwards from the car, the first clear line is the edge of
    // the car's own lane (a line found last time is kept if it is still there).
    const pick = (dir, prev) => {
      const list = []; let top = 0;
      for (let a = LANE_MIN_M + 0.05; a < LANE_M - 0.05; a += 0.05) { const w = win(((dir * a + LANE_M) * 20) | 0); if (w.c >= 8 && w.v >= 5 && w.span >= spanMin) { list.push(w); if (w.c > top) top = w.c; } }
      if (!list.length) return null;
      const near = at => { let q = null; for (const w of list) if (Math.abs(w.m - at) < 0.13 && (!q || w.c > q.c)) q = w; return q; };
      // a line that is being followed is only ever swapped for itself: if it is gone, that side has no line for now
      if (prev != null) { let q = null; for (const w of list) if (Math.abs(w.m - prev) < 0.3 && w.c >= top * 0.2 && (!q || w.c > q.c)) q = w; return q; }
      for (const w of list) if (w.c >= top * 0.22) return near(w.m);
      return null;
    };
    // What a line is made of: hs = how far below the spot each of its checked pieces sits, long = the longest
    // piece as a share of the line's whole visible length, rho = how wide its paint is for its height.
    const made = w => {
      if (!w) return w;
      const xEdge = w.m < 0 ? o.x0 : o.x1, yEnd = Math.min(o.y1, vy + (xEdge - vx) / w.m), len = Math.max(1, yEnd - vy - 8);
      w.hs = []; w.long = 0; let rs = 0, rn = 0;
      chains.forEach((c, k) => {
        if (c.n < LANE_PIECE || !okc[k]) return;
        const dy = c.yc - vy; if (Math.abs((c.xc - vx) / dy - w.m) > 0.1) return;
        w.hs.push(dy); if (c.n / len > w.long) w.long = c.n / len; rs += Math.max(0.2, c.w - 0.8) / dy * c.n; rn += c.n;
      });
      w.rho = rn ? rs / rn : 0;
      return w;
    };
    return { L: made(pick(-1, o.pL)), R: made(pick(1, o.pR)), use };
  };
  let at = linesAt(bvx, bvy);
  // With only one line in view, any spot along that line would do, so the spot must not wander: it stays
  // where it was, and only that one line is followed until the other comes back.
  if (o.locked && !(at.L && at.R)) { bvx = o.vx0; bvy = o.vy0; at = linesAt(bvx, bvy); }
  const L = at.L, R = at.R;
  // Sharpen: draw the best straight line through the stripes of each of the two lines; where the two cross is
  // where the road meets the horizon, finer than the spots that were tried.
  const fit = s => {
    if (!s) return null;
    let k = 0, sy = 0, sx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < n; i++) { if (!at.use[i]) continue; const x = pts[2 * i], y = pts[2 * i + 1], dy = y - bvy; if (Math.abs((x - bvx) / dy - s.m) > 0.09) continue; k++; sy += y; sx += x; syy += y * y; sxy += x * y; }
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
const lane = { conf: 0, vx: null, vy: null, mL: null, mR: null, wm: 2.64, miss: 0, at: 0, pitch: 0, yaw: 0, xl: 0, xr: 0, W: 0, H: 0, both: false, looks: 0, cand: null, wideAt: 0, doubt: 0, single: 0 };
let laneTestSrc = null;     // the test puts a drawn road here in place of the camera
let laneCv = null, laneCx = null, laneGray = null;
function laneReset() { lane.conf = 0; lane.vx = lane.vy = lane.mL = lane.mR = null; lane.miss = 0; lane.both = false; lane.cand = null; lane.doubt = 0; lane.single = 0; }
// paneW, paneH: the size of the camera picture on screen. tilt: the phone's own idea of its tilt, or 0.
function laneTick(now, paneW, paneH, tilt) {
  const locked = lane.vx != null;
  if (now - lane.at < (locked || lane.cand ? 80 : 200)) return;     // 12 looks a second while following or confirming, 5 while searching
  lane.at = now;
  const src = laneTestSrc || video, sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  if (!sw || !sh || !paneW || !paneH) return;
  const k = LANE_LONG / Math.max(sw, sh), W = Math.round(sw * k), H = Math.round(sh * k), f = CAM_FOCAL * LANE_LONG;
  if (!laneCv) laneCv = document.createElement('canvas');
  if (laneCv.width !== W || laneCv.height !== H) { laneCv.width = W; laneCv.height = H; laneCx = laneCv.getContext('2d', { willReadFrequently: true }); laneReset(); }
  let d; try { laneCx.drawImage(src, 0, 0, W, H); d = laneCx.getImageData(0, 0, W, H).data; } catch { return; }
  if (!laneGray || laneGray.length !== W * H) laneGray = new Uint8Array(W * H);
  const g = laneGray; for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  // only the part of the camera picture that is on screen is looked at (below it may be the dashboard)
  const s = Math.max(paneW / sw, paneH / sh);
  laneLook(g, W, H, now, paneW / s * k / 2, paneH / s * k / 2, tilt);
}
// One look at one grey picture g (W x H). hw, hh: half the width and height of the part that is on screen.
function laneLook(g, W, H, now, hw, hh, tilt) {
  const locked = lane.vx != null, f = CAM_FOCAL * LANE_LONG;
  lane.W = W; lane.H = H; lane.looks++;
  const o = { x0: Math.max(0, Math.floor(W / 2 - hw)), x1: Math.min(W - 1, Math.ceil(W / 2 + hw)), y1: Math.min(H - 2, Math.floor(H / 2 + hh) - 1),
    vx0: locked ? lane.vx : W / 2, vy0: locked ? lane.vy : H / 2 + f * Math.tan(tilt || 0),
    rx: locked ? 6 : Math.round(W * 0.2), ry: locked ? 5 : Math.round(LANE_LONG * 0.12), sx: locked ? 1.5 : 3, sy: locked ? 1.25 : 2, pL: lane.mL, pR: lane.mR, locked };
  // The check on itself: every second the whole picture is searched as if nothing were known. If that
  // finds a lane's two lines meeting somewhere clearly different, twice running, what is being followed is
  // not trusted any more: it is let go and the lines are looked for afresh.
  if (locked && now - lane.wideAt > 1000) {
    lane.wideAt = now;
    const w = laneFind(g, W, H, { x0: o.x0, x1: o.x1, y1: o.y1, vx0: W / 2, vy0: H / 2 + f * Math.tan(tilt || 0), rx: Math.round(W * 0.2), ry: Math.round(LANE_LONG * 0.12), sx: 3, sy: 2, pL: null, pR: null, locked: false });
    const lanes = w && w.L && w.R && w.L.m < -0.1 && w.R.m > 0.1 && w.R.m - w.L.m >= 1.5 && w.R.m - w.L.m <= 4.4;
    lane.doubt = lanes && (Math.abs(w.vx - lane.vx) > 8 || Math.abs(w.vy - lane.vy) > 5) ? lane.doubt + 1 : 0;
    if (lane.doubt >= 2) { laneReset(); return; }
  }
  const r = laneFind(g, W, H, o);
  let ok = false;
  if (r && (r.L || r.R)) {
    let mL = r.L ? r.L.m : null, mR = r.R ? r.R.m : null, both = mL != null && mR != null, frozen = false;
    if (both) {
      const wm = mR - mL;
      if (wm < 1.5 || wm > 4.4) { both = false; if (r.L.c >= r.R.c) mR = null; else mL = null; }   // not one lane wide: trust the stronger line
      // A lane does not get wider or narrower from one look to the next. If the two lines found are suddenly a
      // different distance apart, one of them is not the lane's line: nothing is taken from this look.
      else if (locked && Math.abs(wm - lane.wm) > 0.15) { both = false; frozen = true; }
      else lane.wm += (wm - lane.wm) * (locked ? 0.015 : 1);
    }
    // a first sighting needs both lines; after that one line is enough to keep following
    if (both || locked) {
      if (mL == null) mL = mR - lane.wm;
      if (mR == null) mR = mL + lane.wm;
      // the car is inside its lane; for a first sighting the lane must also be a believable one: about a lane wide,
      // with the car well inside it (not astride a line)
      let sure = locked ? mL < -0.1 && mR > 0.1 : mL <= -0.6 && mR >= 0.6 && mR - mL >= 1.9 && mR - mL <= 3.5;
      // A first sighting only counts once the same two lines have been seen three looks running: one
      // chance pattern (a shadow, the car in front, a kerb) must not pull the band off the road.
      // And each of the two must show itself to be a line, not one bright bar that happens to point the right
      // way: paint seen at two different places along it (two dashes at once, or one dash sliding toward the
      // car from look to look), or one unbroken piece along most of its length (a solid line). The paint of
      // the two lines must also be about equally wide.
      if (sure && !locked) {
        const c = lane.cand, same = c && Math.abs(r.vx - c.vx) <= 8 && Math.abs(r.vy - c.vy) <= 6 && Math.abs(mL - c.mL) <= 0.25 && Math.abs(mR - c.mR) <= 0.25;
        const k = lane.cand = same ? c : { n: 0, hL: [], hR: [], sL: false, sR: false };
        k.vx = r.vx; k.vy = r.vy; k.mL = mL; k.mR = mR; k.n++;
        const seen = (list, w) => { for (const h of w.hs) if (list.every(q => Math.abs(q - h) >= 8)) list.push(h); return w.long >= 0.6; };
        if (seen(k.hL, r.L)) k.sL = true; if (seen(k.hR, r.R)) k.sR = true;
        const alike = r.L.rho > 0 && r.R.rho > 0 && Math.max(r.L.rho, r.R.rho) <= 1.8 * Math.min(r.L.rho, r.R.rho);
        if (k.n < 3 || !(k.hL.length >= 2 || k.sL) || !(k.hR.length >= 2 || k.sR) || !alike) sure = false;
      }
      // With one line only, where the lines meet cannot be checked. That is followed for three seconds at most;
      // after that the band goes back to GPS until both lines are seen again.
      lane.single = both ? 0 : lane.single + 1;
      if (lane.single > 36) sure = false;
      if (sure && frozen) { ok = true; lane.both = false; }
      else if (sure) {
        ok = true; lane.both = both; lane.cand = null;
        const a = locked ? 0.3 : 1;
        // where the lines meet moves only a little from one look to the next (a car does not swing round in a
        // twelfth of a second), so one bad look cannot pull the band away
        const step = (from, to, most) => from + Math.max(-most, Math.min(most, (to - from) * a));
        lane.vx = locked ? step(lane.vx, r.vx, 0.8) : r.vx; lane.vy = locked ? step(lane.vy, r.vy, 0.8) : r.vy;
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
if (typeof module !== 'undefined') module.exports = { laneFind, lanePoints, laneChains, laneLook, laneReset, lane, LANE_LONG };
