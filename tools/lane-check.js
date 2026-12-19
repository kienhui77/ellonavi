// Check of the lane finder (public/lane.js) on thousands of drawn road pictures, without a browser: standing
// still, driving, signs and posts in the picture, one line missing, worn paint, shadows, a car ahead, a bend.
// For every look it knows where the lines really are, so it can tell right from wrong from nothing found.
// Run it after every change to lane.js, with a few different numbers for other sets of roads (takes minutes):
//   node tools\lane-check.js [number]         PARTS=AC limits it to those parts
// These are drawn roads. It does not replace trying it on a real road.
const path = require('path');
global.CAM_FOCAL = 0.78; global.CAM_HEIGHT = 1.25;
const L = require(path.join(__dirname, '..', 'public', 'lane.js'));
const W = 256, H = 192, f = CAM_FOCAL * 256, CH = CAM_HEIGHT;
const SEED0 = Number(process.argv[2] || 1), PARTS = process.env.PARTS || 'ABCDEF'; let seed = SEED0;
const part = (p, k) => { seed = (SEED0 * 7919 + k * 104729) >>> 0; return PARTS.includes(p); };
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const between = (a, b) => a + (b - a) * rnd();

// A scene: s = { P, D, XL, XR, phase, dash: [len, period], outer, grass, clutter: [...], lines: 'both'|'left'|'right'|'none', curve, worn, junction }
function render(s) {
  const g = new Uint8Array(W * H), sp = Math.sin(s.P), cp = Math.cos(s.P), sd = Math.sin(s.D), cd = Math.cos(s.D), SS = 2;
  const [dl, per] = s.dash || [4, 9], paint = s.worn ? 150 : 241;
  const onDash = Z => { const q = (((Z + s.phase) % per) + per) % per; return q < dl; };
  const ground = (X, Z) => {
    if (s.curve) X -= Z * Z / (2 * s.curve);
    const eL = s.XL - 4, eR = s.XR + 4;
    let v = 105;
    if (s.grass && (X < eL || X > eR)) { v = 113; if (s.junction != null && Math.abs(Z - s.junction) < 3.5 && X < eL) v = 105; }
    if (s.shadow && Z > s.shadow[0] && Z < s.shadow[1]) v -= 38;                     // a shadow lying across the road
    const hw = 0.08;
    if (s.lines !== 'none') {
      if (s.lines !== 'right' && Math.abs(X - s.XL) <= hw && onDash(Z)) return paint;
      if (s.lines !== 'left' && Math.abs(X - s.XR) <= hw && onDash(Z)) return paint;
      if (s.outer && (Math.abs(X - (s.XL - 3.4)) <= hw || Math.abs(X - (s.XR + 3.4)) <= hw)) return paint;
    }
    if (s.arrow && Math.abs(X - (s.XL + s.XR) / 2) < 0.12 && Z > s.arrow && Z < s.arrow + 5) return 241;   // an arrow shaft painted in the lane
    if (s.zebra != null && Z > s.zebra && Z < s.zebra + 3 && X > eL && X < eR && ((X - eL) % 1.0) < 0.5) return 241;
    if (s.car && X > s.car[0] - 0.9 && X < s.car[0] + 0.9 && Z > s.car[1] && Z < s.car[1] + 0.4) return 60;
    return v;
  };
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    let sum = 0;
    for (let a = 0; a < SS; a++) for (let b = 0; b < SS; b++) {
      const x = px + (a + 0.5) / SS - 0.5, y = py + (b + 0.5) / SS - 0.5, u = (x - W / 2) / f, v = (y - H / 2) / f;
      let val;
      if (v * cp - sp <= 1e-4) val = 170 + 54 * Math.max(0, Math.min(1, y / (H / 2 + f * Math.tan(s.P))));
      else { const Zc = CH * (cp + v * sp) / (v * cp - sp), zc = Zc * cp - CH * sp, Xc = u * zc; if (Zc > 400) val = 224; else val = ground(Xc * cd - Zc * sd, Xc * sd + Zc * cd); }
      // things that are not paint on the road, given in picture terms: [kind, x, y, ...]
      for (const c of s.clutter || []) {
        if (c[0] === 'bar') { const [, x0, y0, x1, y1, wd, br] = c; const dx = x1 - x0, dy = y1 - y0, t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy))); if (Math.hypot(x - x0 - t * dx, y - y0 - t * dy) <= wd / 2) val = br; }
        else if (c[0] === 'text') { const [, x0, y0, n, br] = c; if (y >= y0 && y < y0 + 6 && x >= x0 && x < x0 + n * 4 && ((x - x0) % 4) < 2.2 && ((Math.floor((x - x0) / 4) * 7 + Math.floor(y - y0)) % 5) !== 0) val = br; }
      }
      sum += val;
    }
    g[py * W + px] = Math.round(sum / (SS * SS));
  }
  if (s.noise) for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, g[i] + Math.round((rnd() - 0.5) * 2 * s.noise)));
  return g;
}
const truth = s => ({ pitch: s.P, yaw: s.D, xl: s.XL, xr: s.XR });
// is what the finder holds right? 'right' | 'wrong' | 'none'
function verdict(s, tol = 1) {
  const l = L.lane; if (!(l.conf > 0) || l.vx == null) return 'none';
  const t = truth(s);
  return Math.abs(l.pitch - t.pitch) < 0.025 * tol && Math.abs(l.yaw - t.yaw) < 0.03 * tol && Math.abs(l.xl - t.xl) < 0.3 * tol && Math.abs(l.xr - t.xr) < 0.3 * tol ? 'right' : 'wrong';
}
const hw = 107, hh = 94;     // the part of the picture on screen, as on a phone held upright (390 x 352 pane, 960 x 720 picture)
const look = (s, now) => L.laneLook(s.g || render(s), W, H, now, hw, hh, 0);
const clutterSet = k => {
  const c = [];
  for (let i = 0; i < k; i++) {
    const r = rnd();
    if (r < 0.35) c.push(['text', between(20, 200), between(60, 100), Math.round(between(6, 18)), rnd() < 0.5 ? 40 : 250]);   // signboards and writing
    else if (r < 0.7) { const x = between(20, 236), y = between(40, 104); c.push(['bar', x, y, x + between(-25, 25), y + between(8, 45), between(1.5, 4), 250]); }   // posts, poles, edges of buildings
    else { const x = between(30, 226), y = between(110, 185); c.push(['bar', x, y, x + between(-30, 30), y + between(6, 30), between(2, 6), 245]); }   // bright things lying on or beside the road
  }
  return c;
};
const scene = extra => Object.assign({ P: between(0.01, 0.09), D: between(-0.07, 0.07), XL: 0, XR: 0, phase: between(0, 9), dash: [4, 9], outer: rnd() < 0.6, grass: rnd() < 0.5, lines: 'both', clutter: [] }, (() => { const w = between(3.0, 3.7), c = between(-0.5, 0.5); return { XL: c - w / 2, XR: c + w / 2 }; })(), extra);

const out = [];
const report = (name, ok, detail) => { out.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + '  ' + JSON.stringify(detail)); };

// A. Standing still at every part of the dash pattern, plain road and with other things in the picture.
if (part('A', 1)) for (const [label, k] of [['plain road', 0], ['with signs, posts and bright things in the picture', 6]]) {
  const res = { right: 0, wrong: 0, none: 0 }, bad = [];
  for (let i = 0; i < 300; i++) {
    const s = scene({ clutter: clutterSet(k) }); s.g = render(s); L.laneReset();
    for (let j = 0; j < 8; j++) look(s, 1e6 * i + j * 200);
    const v = verdict(s); res[v]++; if (v === 'wrong' && bad.length < 3) bad.push({ want: truth(s), got: { pitch: L.lane.pitch, yaw: L.lane.yaw, xl: L.lane.xl, xr: L.lane.xr }, phase: s.phase });
  }
  report('A standing still, ' + label + ': a wrong lock at most once in a hundred, and the lines are found at least four times in ten', res.wrong <= 3 && res.right >= 120, { ...res, bad });
}
// B. No lane lines at all, only other things: must never lock.
if (part('B', 2)) { const res = { right: 0, wrong: 0, none: 0 };
  for (let i = 0; i < 300; i++) { const s = scene({ lines: 'none', clutter: clutterSet(8) }); s.g = render(s); L.laneReset(); for (let j = 0; j < 10; j++) look(s, 1e6 * i + j * 200); res[L.lane.conf > 0 ? 'wrong' : 'none']++; }
  report('B no lines on the road, only other things: never locks', res.wrong === 0, res); }
// C. Driving: dashes slide toward the car, the car drifts, the road swings, things pass by.
if (part('C', 3)) { let looks = 0, right = 0, wrong = 0, none = 0, worst = 0; const bad = [];
  for (let run = 0; run < 40; run++) {
    const base = scene({}), v = between(5, 25), cl = clutterSet(5); L.laneReset();
    const w = base.XR - base.XL, c0 = (base.XL + base.XR) / 2, ph = rnd() * 6;
    for (let k = 0; k < 150; k++) { const t = k / 12, s = Object.assign({}, base);
      const c = c0 + 0.4 * Math.sin(t * 0.7 + ph); s.XL = c - w / 2; s.XR = c + w / 2; s.D = base.D + 0.03 * Math.sin(t * 0.57 + ph); s.P = base.P + 0.006 * Math.sin(t * 1.7); s.phase = base.phase + v * t;
      s.clutter = cl.map(q => q[0] === 'bar' ? ['bar', q[1] + t * 3, q[2], q[3] + t * 3, q[4], q[5], q[6]] : q);
      look(s, 1e7 * run + k * 83);
      if (k >= 24) { const r = verdict(s, 1.5); looks++; if (r === 'right') right++; else if (r === 'wrong') { wrong++; if (bad.length < 3) bad.push({ run, k, want: truth(s), got: { pitch: L.lane.pitch, yaw: L.lane.yaw, xl: L.lane.xl, xr: L.lane.xr, conf: L.lane.conf } }); } else none++; } }
  }
  report('C driving with drift: wrong at most one look in a thousand, following at least 9 looks in 10', wrong <= looks / 1000 && right >= looks * 0.9, { looks, right, wrong, none, bad }); }
// D. One line disappears for four seconds: the other is followed and the meeting point must not wander.
if (part('D', 4)) { let wrong = 0, kept = 0, runs = 0; const bad = [];
  for (let run = 0; run < 40; run++) {
    const base = scene({ outer: false }), v = between(5, 25), side = rnd() < 0.5 ? 'left' : 'right'; L.laneReset();
    for (let k = 0; k < 110; k++) { const t = k / 12, s = Object.assign({}, base, { phase: base.phase + v * t, lines: k >= 36 && k < 84 ? side : 'both' });
      look(s, 1e7 * run + k * 83);
      if (k >= 36) { const r = verdict(s, 1.6); if (r === 'wrong') { wrong++; if (bad.length < 3) bad.push({ run, k, side, want: truth(s), got: { pitch: L.lane.pitch, yaw: L.lane.yaw, xl: L.lane.xl, xr: L.lane.xr } }); } } }
    runs++; if (verdict(base, 1.6) === 'right') kept++;
  }
  report('D one line gone for four seconds: never wrong, and right again when it is back', wrong === 0 && kept >= runs * 0.9, { runs, rightAtTheEnd: kept, wrongLooks: wrong, bad }); }
// E. Put into a wrong state on purpose: it must find out and come right within eight seconds.
if (part('E', 5)) { let fixed = 0, runs = 0, slowest = 0; const stuck = [];
  for (let run = 0; run < 40; run++) {
    const base = scene({ outer: rnd() < 0.5 }), v = between(5, 25); L.laneReset();
    for (let k = 0; k < 20; k++) look(Object.assign({}, base, { phase: base.phase + v * k / 12 }), 1e7 * run + k * 83);
    const l = L.lane; l.vx = (l.vx == null ? W / 2 : l.vx) + (rnd() < 0.5 ? -45 : 45); l.vy = (l.vy == null ? H / 2 : l.vy) - 30; l.mL = -0.45; l.mR = 1.39; l.conf = 1; l.miss = 0;
    let at = null;
    for (let k = 20; k < 20 + 96; k++) { const s = Object.assign({}, base, { phase: base.phase + v * k / 12 }); look(s, 1e7 * run + k * 83); if (at == null && verdict(s) !== 'wrong') at = (k - 20) / 12; }
    runs++; const endOk = verdict(base) !== 'wrong'; if (at != null && endOk) { fixed++; slowest = Math.max(slowest, at); } else if (stuck.length < 3) stuck.push({ run, at, want: truth(base), got: { pitch: L.lane.pitch, yaw: L.lane.yaw, xl: L.lane.xl, xr: L.lane.xr, conf: L.lane.conf, both: L.lane.both, single: L.lane.single, doubt: L.lane.doubt } });
  }
  report('E pushed into a wrong state: it lets go of it every time', fixed === runs, { runs, fixed, slowestSeconds: Math.round(slowest * 10) / 10, stuck }); }
// F. Harder roads (reported, and must never be wrong): worn paint, picture noise, shadows, a car ahead, an arrow in the lane, a crossing, long gaps, a bend.
if (part('F', 6)) for (const [label, extra, need] of [
  ['worn paint', () => ({ worn: true }), 0], ['grainy picture', () => ({ noise: 10 }), 0.5], ['shadow across the road', () => ({ shadow: [between(6, 12), between(14, 30)] }), 0.5],
  ['car ahead', () => ({ car: [between(-0.5, 0.5), between(7, 20)] }), 0.5], ['arrow painted in the lane', () => ({ arrow: between(5, 15) }), 0.5], ['zebra crossing', () => ({ zebra: between(6, 20) }), 0],
  ['short dashes, long gaps (3 m in 12)', () => ({ dash: [3, 12] }), 0], ['solid lines', () => ({ dash: [9, 9] }), 0.8], ['gentle bend (300 m)', () => ({ curve: (rnd() < 0.5 ? -1 : 1) * 300 }), 0], ['side road on the left', () => ({ grass: true, outer: true, junction: between(8, 40) }), 0.5]]) {
  const res = { right: 0, wrong: 0, none: 0 }; const tol = /bend/.test(label) ? 3 : 1;
  for (let i = 0; i < 40; i++) { const base = scene(extra()), v = between(5, 25); L.laneReset();
    let w = false, r = 0, n = 0;
    for (let k = 0; k < 36; k++) { const s = Object.assign({}, base, { phase: base.phase + v * k / 12 }); look(s, 1e6 * i + k * 83); if (k >= 18) { const q = verdict(s, tol); n++; if (q === 'wrong') w = true; if (q === 'right') r++; } }
    res[w ? 'wrong' : r >= n / 2 ? 'right' : 'none']++; }
  report('F ' + label + ': never wrong' + (need ? ', found in at least ' + Math.round(need * 100) + '% of drives' : ''), res.wrong === 0 && res.right >= 40 * need, res);
}
console.log(out.filter(o => o.ok).length + ' of ' + out.length + ' passed');
process.exit(out.every(o => o.ok) ? 0 : 1);
