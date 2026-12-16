'use strict';
// Nav Cam: navigation. Type a destination, get a route, and be guided along it:
//  - on the map: a blue band along the route and a white arrow across the next turn;
//  - over the camera picture: the same blue band laid on the road ahead, a row of chevrons at the next
//    turn, and a banner that says how far the turn is and which way.
// It uses the page's own position, map and camera (index.html) and two free services built on OpenStreetMap:
// Photon to find a place from the words typed, and the OpenStreetMap routing server to work out the route.
const SEARCH_URL = 'https://photon.komoot.io/api/';
const ROUTE_URL = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
const RECENT_KEY = 'navcam-recent';

let nav = null;          // the route being followed, or null
let navBusy = false;     // a route request is on its way
let navRequests = 0;     // how many route requests have been made (for the test)

// ---- small helpers ----
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
function fmtDist(m) {
  if (m >= 10000) return Math.round(m / 1000) + ' km';
  if (m >= 1000) return (m / 1000).toFixed(1) + ' km';
  if (m >= 100) return Math.round(m / 50) * 50 + ' m';
  if (m >= 15) return Math.round(m / 10) * 10 + ' m';
  return 'Now';
}
function fmtMins(s) {
  const m = Math.max(1, Math.round(s / 60));
  return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
}

// ---- the route ----
// What the route service calls a manoeuvre, in plain words, and which way it goes.
function manSide(m, drivingSide) {
  const mod = m.modifier || '';
  if (mod === 'uturn') return drivingSide === 'left' ? 'right' : 'left';
  if (mod.includes('left')) return 'left';
  if (mod.includes('right')) return 'right';
  if (m.type === 'roundabout' || m.type === 'rotary') return drivingSide === 'left' ? 'left' : 'right';
  return 'straight';
}
function manText(m, name, destName) {
  const mod = m.modifier || '', onto = name ? ' onto ' + name : '';
  const lr = mod.includes('left') ? 'left' : mod.includes('right') ? 'right' : '';
  const turn = mod === 'uturn' ? 'Make a U-turn' : mod === 'straight' || !lr ? 'Go straight'
    : mod.startsWith('slight') ? 'Bear ' + lr : mod.startsWith('sharp') ? 'Sharp ' + lr : 'Turn ' + lr;
  switch (m.type) {
    case 'depart': return 'Start' + (name ? ' on ' + name : '');
    case 'arrive': return 'Arrive at ' + destName;
    case 'roundabout': case 'rotary': return 'At the roundabout take exit ' + (m.exit || 1) + onto;
    case 'roundabout turn': return 'At the roundabout ' + turn.toLowerCase() + onto;
    case 'exit roundabout': case 'exit rotary': return 'Leave the roundabout' + onto;
    case 'merge': return 'Merge' + (lr ? ' ' + lr : '') + onto;
    case 'on ramp': return 'Take the ramp' + (lr ? ' on the ' + lr : '') + onto;
    case 'off ramp': return 'Take the exit' + (lr ? ' on the ' + lr : '') + onto;
    case 'fork': return 'Keep ' + (lr || 'straight') + onto;
    case 'end of road': return 'At the end of the road ' + turn.toLowerCase() + onto;
    case 'new name': return 'Continue' + onto;
    default: return turn + onto;
  }
}
// Turn the route service's answer into one line of points, the distance along it to each point,
// and the list of turns with the distance along the route at which each happens.
function navBuild(route, dest) {
  const pts = [], steps = [];
  for (const s of route.legs[0].steps) {
    const g = (s.geometry && s.geometry.coordinates) || [];
    const idx = pts.length ? pts.length - 1 : 0;
    g.forEach((c, i) => { if (i === 0 && pts.length) return; pts.push({ lng: c[0], lat: c[1] }); });
    steps.push({ idx, s });
  }
  if (pts.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const mans = steps.map(({ idx, s }) => {
    const m = s.maneuver || {}, side = manSide(m, s.driving_side);
    return { at: cum[idx], type: m.type, side, uturn: m.modifier === 'uturn', dur: s.duration || 0, bearing: m.bearing_after || 0,
      text: manText(m, s.name || s.ref || '', dest.name),
      // a turn worth announcing: not the start, and not a road that merely changes its name
      show: m.type !== 'depart' && !(m.type === 'new name' && side === 'straight') };
  });
  return { dest, pts, cum, total: cum[cum.length - 1], mans, seg: 0, along: 0, off: 0, offCount: 0, arrived: false, remainSec: route.duration || 0, live: null };
}
// The spot on the route nearest to p: which piece, how far along, and how far off to the side.
// qx and qy say where that spot is from p, in metres east and north.
function navLocate(p, hint, wide) {
  const pts = nav.pts, n = pts.length, kx = 111320 * Math.cos(rad(p.lat)), ky = 110540;
  const a = wide ? 0 : Math.max(0, hint - 6), b = wide ? n - 2 : Math.min(n - 2, hint + 60);
  let best = null;
  for (let i = a; i <= b; i++) {
    const ax = (pts[i].lng - p.lng) * kx, ay = (pts[i].lat - p.lat) * ky, dx = (pts[i + 1].lng - p.lng) * kx - ax, dy = (pts[i + 1].lat - p.lat) * ky - ay;
    const L2 = dx * dx + dy * dy, t = L2 ? clamp(-(ax * dx + ay * dy) / L2, 0, 1) : 0, qx = ax + dx * t, qy = ay + dy * t, d2 = qx * qx + qy * qy;
    if (!best || d2 < best.d2) best = { d2, seg: i, t, qx, qy };
  }
  return { seg: best.seg, off: Math.sqrt(best.d2), qx: best.qx, qy: best.qy, along: nav.cum[best.seg] + (nav.cum[best.seg + 1] - nav.cum[best.seg]) * best.t };
}
// The point d metres along the route (start looking from piece `from`).
function navPointAt(d, from) {
  const pts = nav.pts, cum = nav.cum, n = pts.length;
  d = clamp(d, 0, nav.total);
  let i = clamp(from || 0, 0, n - 2);
  while (i > 0 && cum[i] > d) i--;
  while (i < n - 2 && cum[i + 1] < d) i++;
  const L = cum[i + 1] - cum[i], t = L ? clamp((d - cum[i]) / L, 0, 1) : 0;
  return { lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * t, lng: pts[i].lng + (pts[i + 1].lng - pts[i].lng) * t, seg: i };
}
// The stretch of route from a to b metres along it, as map coordinates.
function navSlice(a, b) {
  a = clamp(a, 0, nav.total); b = clamp(b, a, nav.total);
  const p0 = navPointAt(a, nav.seg), p1 = navPointAt(b, p0.seg), out = [[p0.lng, p0.lat]];
  for (let i = p0.seg + 1; i <= p1.seg; i++) out.push([nav.pts[i].lng, nav.pts[i].lat]);
  out.push([p1.lng, p1.lat]);
  return out;
}
const navNextMan = (along, back) => nav.mans.find(m => m.show && m.at > along - back) || null;

async function navRoute(dest, reroute) {
  if (!fix || navBusy) return false;
  navBusy = true; navRequests++;
  const from = fix;
  try {
    const base = ROUTE_URL + from.lng.toFixed(6) + ',' + from.lat.toFixed(6) + ';' + dest.lng.toFixed(6) + ',' + dest.lat.toFixed(6) + '?overview=false&geometries=geojson&steps=true';
    // While moving, tell the service which way we are heading, so the route does not begin with a U-turn.
    const heading = course != null && speed != null && speed > 2 ? '&bearings=' + Math.round(course) + ',60;' : '';
    let j = null;
    for (const url of heading ? [base + heading, base] : [base]) {
      const r = await fetch(url);
      j = await r.json().catch(() => null);
      if (j && j.code === 'Ok' && j.routes && j.routes.length) break;
      j = null;
    }
    if (!j) throw new Error('no route');
    const built = navBuild(j.routes[0], dest);
    if (!built) throw new Error('empty route');
    built.reqAt = Date.now();
    nav = built;
    navOnFix(fix);
    navMapDest();
    navUi();
    return true;
  } catch (e) {
    if (nav) nav.reqAt = Date.now();   // keep the old route and try again a little later
    if (!reroute) throw e;
    return false;
  } finally { navBusy = false; }
}
function navEnd() {
  nav = null;
  navMapRoute(); navMapDest(); navUi();
}

// Called with every new position: where are we on the route, what is next, are we off it.
function navOnFix(f) {
  if (!nav || nav.arrived) return;
  let loc = navLocate(f, nav.seg, false);
  if (loc.off > 80) loc = navLocate(f, nav.seg, true);   // lost: look along the whole route once
  nav.seg = loc.seg; nav.along = loc.along; nav.off = loc.off;
  // time left: the rest of the stretch we are on, plus every stretch after it
  let k = 0; while (k < nav.mans.length - 1 && nav.mans[k + 1].at <= loc.along) k++;
  const endAt = k < nav.mans.length - 1 ? nav.mans[k + 1].at : nav.total, len = endAt - nav.mans[k].at;
  let rem = nav.mans[k].dur * (len > 0 ? clamp((endAt - loc.along) / len, 0, 1) : 0);
  for (let i = k + 1; i < nav.mans.length; i++) rem += nav.mans[i].dur;
  nav.remainSec = rem;
  if (nav.total - loc.along < 25 && loc.off < 45) {
    nav.arrived = true; nav.arrivedAt = Date.now();
    const n = nav; setTimeout(() => { if (nav === n) navEnd(); }, 20000);
  } else {
    // Off the route for a few positions in a row: ask for a new route from here.
    nav.offCount = loc.off > Math.max(40, f.acc * 1.5) ? nav.offCount + 1 : 0;
    if (nav.offCount >= 4 && !navBusy && Date.now() - nav.reqAt > 12000) navRoute(nav.dest, true);
  }
  navMapRoute();
}

// ---- on the map: blue band, white arrow across the next turn, destination pin ----
function arrowHead() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.beginPath(); x.moveTo(32, 8); x.lineTo(56, 50); x.lineTo(8, 50); x.closePath();
  x.lineJoin = 'round'; x.lineWidth = 7; x.strokeStyle = '#0a2a66'; x.stroke(); x.fillStyle = '#fff'; x.fill();
  return x.getImageData(0, 0, s, s);
}
function navMapInit() {
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addImage('turn-head', arrowHead(), { pixelRatio: 2 });
  map.addSource('route', { type: 'geojson', data: emptyFC() });
  // The band is drawn above the 3D buildings so it stays bright, and it widens as the map zooms in.
  const wide = k => ['interpolate', ['exponential', 2], ['zoom'], 11, 4 * k, 17.5, 15 * k, 20, 56 * k];
  // See-through blue with a soft glow at the edges, so the road underneath still shows.
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#409cff', 'line-width': wide(1.7), 'line-opacity': 0.38, 'line-blur': 7 } }, 'me-acc');
  map.addLayer({ id: 'route-band', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#58a8ff', 'line-width': wide(1), 'line-opacity': 0.55, 'line-blur': 1.5 } }, 'me-acc');
  map.addLayer({ id: 'route-shine', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#d6ecff', 'line-width': wide(0.3), 'line-opacity': 0.4, 'line-blur': 2 } }, 'me-acc');
  map.addSource('turn', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'turn-edge', type: 'line', source: 'turn', filter: ['==', '$type', 'LineString'], layout: round, paint: { 'line-color': '#0a2a66', 'line-width': 9 } }, 'me-acc');
  map.addLayer({ id: 'turn-line', type: 'line', source: 'turn', filter: ['==', '$type', 'LineString'], layout: round, paint: { 'line-color': '#fff', 'line-width': 5 } }, 'me-acc');
  map.addLayer({ id: 'turn-head', type: 'symbol', source: 'turn', filter: ['==', '$type', 'Point'],
    layout: { 'icon-image': 'turn-head', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } }, 'me-acc');
  map.addSource('dest', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'dest-dot', type: 'circle', source: 'dest', paint: { 'circle-radius': 9, 'circle-color': '#e5342b', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
}
function navMapRoute() {
  if (!mapReady) return;
  const line = c => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
  if (!nav) { map.getSource('route').setData(emptyFC()); map.getSource('turn').setData(emptyFC()); return; }
  // only the part still ahead is drawn, so the band shrinks as you drive
  map.getSource('route').setData(line(navSlice(nav.along, nav.total)));
  const m = nav.arrived ? null : navNextMan(nav.along, 25);
  if (!m || m.type === 'arrive' || m.at - nav.along > 600) { map.getSource('turn').setData(emptyFC()); return; }
  const c = navSlice(Math.max(nav.along, m.at - 22), m.at + 26), n = c.length;
  if (n < 2) { map.getSource('turn').setData(emptyFC()); return; }
  const tip = { lng: c[n - 1][0], lat: c[n - 1][1] }, prev = { lng: c[n - 2][0], lat: c[n - 2][1] };
  map.getSource('turn').setData({ type: 'FeatureCollection', features: [line(c),
    { type: 'Feature', properties: { bearing: bearing(prev, tip) }, geometry: { type: 'Point', coordinates: c[n - 1] } }] });
}
function navMapDest() {
  if (!mapReady) return;
  map.getSource('dest').setData(nav ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [nav.dest.lng, nav.dest.lat] } } : emptyFC());
}

// ---- over the camera picture ----
// How far the camera is tilted up or down, from the phone's own tilt sensor (0 = looking level).
let pitchRaw = null, camPitch = 0, orientOn = false;
function onOrient(e) {
  if (e.beta == null || e.gamma == null) return;
  pitchRaw = Math.asin(clamp(-Math.cos(rad(e.beta)) * Math.cos(rad(e.gamma)), -1, 1));
}
// iPhone asks the owner before a page may read the tilt sensor, and only right after a tap.
function startOrient() {
  if (orientOn) return;
  const D = window.DeviceOrientationEvent; if (!D) return;
  const listen = () => { orientOn = true; window.addEventListener('deviceorientation', onOrient); };
  try {
    if (typeof D.requestPermission === 'function') D.requestPermission().then(s => { if (s === 'granted') listen(); }).catch(() => {});
    else listen();
  } catch {}
}
const CAM_HEIGHT = 1.25;     // metres above the road: a phone on a car dashboard
const CAM_FOCAL = 0.78;      // focal length as a share of the picture's long side (a phone's main camera, video mode)
const BAND_HALF = 0.95;      // half the width of the blue band, in metres

// Draws the guidance into the box x, y, w, h. The same drawing is used for the screen and for the recording.
function navDraw(ctx, x, y, w, h, top) {
  if (!nav) return;
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  if (!nav.arrived && nav.live && shown && shownCourse != null && facing === 'environment' && camLive() && Math.abs(camPitch) < 0.7) navDrawRoad(ctx, x, y, w, h);
  navDrawBanner(ctx, x, y, w, h, top);
  ctx.restore();
}
function navDrawRoad(ctx, x, y, w, h) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const f = CAM_FOCAL * Math.max(vw, vh) * Math.max(w / vw, h / vh), cx = x + w / 2, cy = y + h / 2;
  const sinP = Math.sin(camPitch), cosP = Math.cos(camPitch);
  // a spot X metres to the right, Y metres above the camera and Z metres ahead -> where it is in the picture
  const proj = (X, Y, Z) => { const zc = Z * cosP + Y * sinP; if (zc < 1) return null; return [cx + f * X / zc, cy - f * (Y * cosP - Z * sinP) / zc, zc]; };
  const th = rad(shownCourse), sinT = Math.sin(th), cosT = Math.cos(th), kx = 111320 * Math.cos(rad(shown.lat)), ky = 110540;
  const local = p => { const e = (p.lng - shown.lng) * kx, n = (p.lat - shown.lat) * ky; return [e * cosT - n * sinT, e * sinT + n * cosT]; };
  const live = nav.live, along = live.along;
  // The route runs down the middle of the road and the position is never exact, so close to the car the
  // band is pulled under the car and it joins the true route line further ahead.
  const x0 = live.qx * cosT - live.qy * sinT;
  const at = d => { const p = navPointAt(along + d, live.seg), l = local(p); l[0] -= x0 * (1 - smooth(d / 50)); return l; };

  // -- the blue band: see-through, soft at the edges, from under the car to just past the next turn,
  //    where it ends in a glowing ring on the road --
  const turnM = navNextMan(along, 8);
  const turnAhead = turnM && (turnM.side !== 'straight' || turnM.type === 'arrive') ? turnM.at - along : null;
  const reach = Math.min(150, nav.total - along, turnAhead != null ? Math.max(6, turnAhead + (turnM.type === 'arrive' ? 0 : 18)) : Infinity);
  const marked = reach < 150;   // the band stops at a turn or at the destination, not just out of sight
  let samples = [];
  for (let d = 3; ; d += d < 30 ? 2 : 4) { const dd = Math.min(d, reach), l = at(dd); if (samples.length && l[1] < 1) break; samples.push(l); if (dd >= reach) break; }
  // round off the corners: a route turns at a sharp point, a car does not
  for (let pass = 0; pass < 4; pass++) samples = samples.map((p, i) => i === 0 || i === samples.length - 1 ? p
    : [(samples[i - 1][0] + 2 * p[0] + samples[i + 1][0]) / 4, (samples[i - 1][1] + 2 * p[1] + samples[i + 1][1]) / 4]);
  if (samples.length >= 2) {
    const thin = Math.max(7, h * 0.022);   // the least thickness of the band on the picture
    const edges = half => {
      const L = [], R = [];
      for (let i = 0; i < samples.length; i++) {
        const p = samples[Math.max(0, i - 1)], q = samples[Math.min(samples.length - 1, i + 1)];
        let tx = q[0] - p[0], tz = q[1] - p[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const l = proj(samples[i][0] - tz * half, -CAM_HEIGHT, samples[i][1] + tx * half), r = proj(samples[i][0] + tz * half, -CAM_HEIGHT, samples[i][1] - tx * half);
        if (!l || !r) { if (L.length) break; continue; }
        // Far away the band would shrink to a hair: keep it a ribbon thick enough to see.
        const dx = r[0] - l[0], dy = r[1] - l[1], len = Math.hypot(dx, dy), min = thin * (half / BAND_HALF);
        if (len < min) { const ux = len > 0.01 ? dx / len : 0, uy = len > 0.01 ? dy / len : 1, mx = (l[0] + r[0]) / 2, my = (l[1] + r[1]) / 2; l[0] = mx - ux * min / 2; l[1] = my - uy * min / 2; r[0] = mx + ux * min / 2; r[1] = my + uy * min / 2; }
        L.push(l); R.push(r);
      }
      return [L, R];
    };
    // A soft-edged shape: the shape itself is drawn far off the picture and only its blurred shadow lands on
    // it. (Shadow distance and blur are counted in real pixels, so both are scaled to the canvas.)
    const sc = ctx.getTransform().a || 1, OFF = 30000;
    const soft = (L, R, color, blur) => {
      if (L.length < 2) return;
      ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = blur * sc; ctx.shadowOffsetX = OFF; ctx.shadowOffsetY = 0; ctx.fillStyle = '#000';
      ctx.beginPath(); L.forEach((p, i) => i ? ctx.lineTo(p[0] - OFF / sc, p[1]) : ctx.moveTo(p[0] - OFF / sc, p[1]));
      for (let i = R.length - 1; i >= 0; i--) ctx.lineTo(R[i][0] - OFF / sc, R[i][1]);
      ctx.closePath(); ctx.fill(); ctx.restore();
    };
    const [L, R] = edges(BAND_HALF), [Lc, Rc] = edges(BAND_HALF * 0.5);
    soft(L, R, 'rgba(64,156,255,.46)', 7);          // the band: blue, see-through
    soft(Lc, Rc, 'rgba(190,226,255,.26)', 6);       // a lighter middle, as if lit from within
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(214,236,255,.42)'; ctx.shadowColor = 'rgba(120,190,255,.9)'; ctx.shadowBlur = 6 * sc;
    for (const E of [L, R]) { if (E.length < 2) continue; ctx.beginPath(); E.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); }
    ctx.restore();

    // the ring at the end of the band, lying on the road: a bright dot with ripples around it
    const tip = samples[samples.length - 1], c = marked && L.length === samples.length ? proj(tip[0], -CAM_HEIGHT, tip[1]) : null;
    if (c) {
      const up = proj(tip[0], -CAM_HEIGHT, tip[1] + 0.5), dn = proj(tip[0], -CAM_HEIGHT, Math.max(1.2, tip[1] - 0.5));
      const mx = Math.max(14, f / c[2]), my = Math.max(mx * 0.28, up && dn ? Math.abs(dn[1] - up[1]) : 0);   // pixels per metre across and along the road
      const beat = 0.5 + 0.5 * Math.sin(performance.now() / 320);
      ctx.save(); ctx.shadowColor = 'rgba(90,175,255,.95)'; ctx.shadowBlur = 8 * sc; ctx.lineCap = 'round';
      ctx.fillStyle = 'rgba(240,248,255,.95)'; ctx.beginPath(); ctx.ellipse(c[0], c[1], mx * 0.24, my * 0.24, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(232,244,255,.9)'; ctx.lineWidth = Math.max(1.4, mx * 0.09);
      for (const [r, alpha] of [[0.62, 0.9], [1.05, 0.35 + 0.5 * beat]]) {
        ctx.globalAlpha = alpha;
        for (const mid of [0, Math.PI]) { ctx.beginPath(); ctx.ellipse(c[0], c[1], mx * r, my * r, 0, mid - 0.95, mid + 0.95); ctx.stroke(); }
      }
      ctx.restore();
    }
  }

  // -- chevrons standing in a row through the next turn, pointing the way --
  const m = navNextMan(along, 14);
  if (m && m.side !== 'straight' && m.type !== 'arrive' && m.at - along < 170) {
    const dir = m.side === 'left' ? -1 : 1, list = [], wave = (performance.now() / 140) % 8;
    for (let k = 0; k < 7; k++) {
      const d = m.at - along - 3 + k * 7; if (d < 9 || along + d > nav.total) continue;
      const l = at(d), p = proj(l[0], -CAM_HEIGHT + 1.9, l[1]); if (!p) continue;
      const lit = 1 - Math.min(1, Math.abs(((k - wave + 12) % 8) - 0.5) / 2.2);   // a light running along the row
      list.push({ sx: p[0], sy: p[1], size: clamp(f * 2.6 / p[2], 15, h * 0.2), a: (0.45 + 0.55 * lit) * smooth((d - 9) / 8), z: p[2] });
    }
    list.sort((a, b) => b.z - a.z).forEach(c => navChevron(ctx, c.sx, c.sy, c.size, dir, c.a));
  }
}
// One chevron: a thick arrow-head shape, white with a blue glow.
function navChevron(ctx, sx, sy, s, dir, alpha) {
  const P = [[-0.5, -0.5], [-0.06, -0.5], [0.5, 0], [-0.06, 0.5], [-0.5, 0.5], [0.06, 0]];
  ctx.save(); ctx.globalAlpha = alpha; ctx.shadowColor = '#3aa0ff'; ctx.shadowBlur = Math.max(4, s * 0.35);
  ctx.beginPath(); P.forEach((p, i) => { const px = sx + p[0] * s * dir, py = sy + p[1] * s; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
  ctx.closePath(); ctx.fillStyle = '#eef6ff'; ctx.fill();
  ctx.shadowBlur = 0; ctx.lineWidth = Math.max(1, s * 0.05); ctx.strokeStyle = 'rgba(58,160,255,.9)'; ctx.stroke();
  ctx.restore();
}
// The little arrow in the banner.
function navIcon(ctx, cx, cy, m) {
  ctx.save(); ctx.translate(cx, cy); ctx.lineWidth = 3.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff';
  const head = (px, py, ang) => { ctx.save(); ctx.translate(px, py); ctx.rotate(ang); ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(6, 3); ctx.lineTo(-6, 3); ctx.closePath(); ctx.fill(); ctx.restore(); };
  const path = pts => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); };
  const s = m.side === 'left' ? -1 : 1;
  if (m.type === 'arrive') { ctx.beginPath(); ctx.arc(0, 0, 5, 0, 7); ctx.fill(); ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(0, 0, 11, 0, 7); ctx.stroke(); }
  else if (m.uturn) { ctx.beginPath(); ctx.moveTo(-7 * s, 12); ctx.lineTo(-7 * s, -3); ctx.arc(0, -3, 7, s > 0 ? Math.PI : 0, s > 0 ? 0 : Math.PI, s < 0); ctx.lineTo(7 * s, 4); ctx.stroke(); head(7 * s, 8, Math.PI); }
  else if (m.type === 'roundabout' || m.type === 'rotary') { path([[0, 13], [0, 7]]); ctx.beginPath(); ctx.arc(0, 0, 7, 0, 7); ctx.stroke(); head(0, -11, 0); }
  else if (m.side === 'straight') { path([[0, 12], [0, -5]]); head(0, -8, 0); }
  else { path([[-6 * s, 12], [-6 * s, -3], [5 * s, -3]]); head(9 * s, -3, s * Math.PI / 2); }
  ctx.restore();
}
function navDrawBanner(ctx, x, y, w, h, top) {
  const m = nav.arrived ? { type: 'arrive', side: 'straight' } : navNextMan(nav.live ? nav.live.along : nav.along, 8);
  if (!m) return;
  const along = nav.live ? nav.live.along : nav.along;
  const title = nav.arrived ? 'You have arrived' : fmtDist(Math.max(0, m.at - along));
  const sub = nav.arrived ? nav.dest.name : navBusy ? 'Finding a new route…' : m.text;
  const left = nav.arrived ? '' : fmtDist(nav.total - along) + ' · ' + fmtMins(nav.remainSec);
  const bw = Math.min(w - 16, 380), bh = 56, bx = x + (w - bw) / 2, by = y + top, font = 'system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillStyle = 'rgba(10,12,16,.74)'; recBox(ctx, bx, by, bw, bh, 14); ctx.fill();
  ctx.fillStyle = '#1f6feb'; recBox(ctx, bx + 6, by + 6, 44, bh - 12, 10); ctx.fill();
  navIcon(ctx, bx + 28, by + bh / 2, m);
  const fit = (t, max) => { if (ctx.measureText(t).width <= max) return t; while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1); return t + '…'; };
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.fillStyle = '#c9d6ea'; ctx.font = '600 11.5px ' + font;
  const lw = left ? ctx.measureText(left).width : 0;
  if (left) ctx.fillText(left, bx + bw - 10, by + 19);
  ctx.textAlign = 'left'; ctx.fillStyle = '#fff'; ctx.font = '800 20px ' + font;
  ctx.fillText(fit(title, bw - 70 - lw), bx + 58, by + 19);
  ctx.font = '600 12.5px ' + font; ctx.fillStyle = '#e3ebf7';
  ctx.fillText(fit(sub || '', bw - 68), bx + 58, by + 40);
}
// Runs every screen frame (from index.html): keeps the on-screen guidance over the camera up to date.
let arW = 0, arH = 0, arDrawn = false;
function navFrame(ease) {
  if (pitchRaw != null) camPitch += (pitchRaw - camPitch) * ease(250);
  const cv = $('ar');
  if (!nav) { if (arDrawn) { cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); arDrawn = false; } return; }
  nav.live = shown ? navLocate(shown, nav.seg, false) : null;
  const box = $('camPane'), w = box.clientWidth, h = box.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!w || !h) return;
  if (arW !== w * dpr || arH !== h * dpr) { arW = cv.width = Math.round(w * dpr); arH = cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.setTransform(cv.width / w, 0, 0, cv.height / h, 0, 0);
  // on screen the banner sits below the camera buttons
  const btn = $('flipBtn'), top = btn.offsetHeight ? btn.offsetTop + btn.offsetHeight + 8 : 10;
  navDraw(ctx, 0, 0, w, h, top);
  arDrawn = true;
}

// ---- choosing the destination ----
let searchTimer = null, searchAbort = null, searchSeq = 0;
function navUi() {
  const b = $('destBtn');
  b.textContent = nav ? '✕ End route' : '🔍 Where to?';
  b.classList.toggle('on', !!nav);
}
const recentGet = () => { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(r) ? r.filter(d => d && isFinite(d.lat) && isFinite(d.lng) && d.name) : []; } catch { return []; } };
function recentAdd(d) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([d].concat(recentGet().filter(r => r.name !== d.name)).slice(0, 6))); } catch {}
}
function destShow(list, note) {
  const box = $('destList'); box.textContent = '';
  list.forEach(d => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'dest';
    const n = document.createElement('b'); n.textContent = d.name; b.appendChild(n);
    const info = [d.detail, fix ? fmtDist(dist(fix, d)) + ' away' : ''].filter(Boolean).join(' · ');
    if (info) { const s = document.createElement('span'); s.textContent = info; b.appendChild(s); }
    b.onclick = () => destPick(d);
    box.appendChild(b);
  });
  $('destNote').textContent = note || '';
}
async function destSearch(q) {
  q = q.trim();
  const seq = ++searchSeq;
  if (searchAbort) searchAbort.abort();
  if (!q) { const r = recentGet(); destShow(r, r.length ? 'Recent places' : ''); return; }
  // typed as two numbers: taken as a position (latitude, longitude)
  const co = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
  if (co && Math.abs(+co[1]) <= 90 && Math.abs(+co[2]) <= 180) { destShow([{ name: (+co[1]).toFixed(5) + ', ' + (+co[2]).toFixed(5), detail: 'This spot on the map', lat: +co[1], lng: +co[2] }], ''); return; }
  if (q.length < 3) { destShow([], 'Type at least 3 letters.'); return; }
  $('destNote').textContent = 'Searching…';
  try {
    searchAbort = new AbortController();
    const near = fix ? '&lat=' + fix.lat.toFixed(4) + '&lon=' + fix.lng.toFixed(4) : '';
    const r = await fetch(SEARCH_URL + '?q=' + encodeURIComponent(q) + '&limit=8&lang=en' + near, { signal: searchAbort.signal });
    const j = await r.json();
    if (seq !== searchSeq) return;
    const seen = new Set(), list = [];
    for (const ft of j.features || []) {
      const p = ft.properties || {}, c = ft.geometry && ft.geometry.coordinates; if (!c) continue;
      const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || p.county; if (!name) continue;
      const detail = [p.name ? [p.housenumber, p.street].filter(Boolean).join(' ') : '', p.district || p.locality, p.city, p.state, p.country].filter((v, i, a) => v && v !== name && a.indexOf(v) === i).join(', ');
      const key = name + '|' + detail; if (seen.has(key)) continue; seen.add(key);
      list.push({ name, detail, lat: c[1], lng: c[0] });
    }
    destShow(list, list.length ? '' : 'Nothing found. Try other words.');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    if (seq === searchSeq) destShow([], 'The search could not be reached. Check the internet connection.');
  }
}
async function destPick(d) {
  if (!fix) { $('destNote').textContent = 'Still finding your location. Try again in a moment.'; return; }
  startOrient();   // must be asked for right after the tap (iPhone)
  $('destNote').textContent = 'Working out the route…';
  try {
    if (!await navRoute(d, false)) throw new Error('busy');
    recentAdd({ name: d.name, detail: d.detail || '', lat: d.lat, lng: d.lng });
    $('destCover').classList.add('hidden');
    setFollow(true);
  } catch {
    $('destNote').textContent = 'No route could be found to that place. Check the internet connection, or pick another place.';
  }
}
// Called once by index.html when the page's own code is ready.
function navInit() {
$('destBtn').onclick = () => {
  if (nav) { navEnd(); return; }
  $('destCover').classList.remove('hidden');
  $('destInput').value = ''; destSearch('');
  if (!fix) $('destNote').textContent = 'Still finding your location…';
  setTimeout(() => $('destInput').focus(), 50);
};
$('destInput').oninput = e => { clearTimeout(searchTimer); const v = e.target.value; searchTimer = setTimeout(() => destSearch(v), 450); };
$('destForm').onsubmit = e => { e.preventDefault(); clearTimeout(searchTimer); destSearch($('destInput').value); $('destInput').blur(); };
$('destCancel').onclick = () => { $('destCover').classList.add('hidden'); if (searchAbort) searchAbort.abort(); };
navUi();
}
