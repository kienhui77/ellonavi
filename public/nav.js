'use strict';
// Nav Cam: navigation. Type a destination, get a route, and be guided along it:
//  - on the map: a blue band along the route, and at the next turn a white arrow on the road and a row of
//    chevrons standing over it;
//  - a banner with the distance to the next turn, the instruction, the distance and time left and the time
//    of arrival. It turns blue with running chevrons when the turn is coming up (the early reminder);
//  - over the camera picture, when the camera is on: the same blue band laid on the road ahead, held
//    between the lane lines when the camera can see them (lane.js).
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
const BAND_HALF = 1.3;       // half the width of the blue band, in metres (a little narrower than a lane)

// Lining the band up by hand: dragging the camera picture moves the band sideways and up or down, to
// allow for how the phone sits in its holder. Remembered on the phone; a double tap puts it back.
const TRIM_KEY = 'navcam-trim';
let navTrim = { yaw: 0, pitch: 0, set: false };
try { const t = JSON.parse(localStorage.getItem(TRIM_KEY) || 'null'); if (t && isFinite(t.yaw) && isFinite(t.pitch)) navTrim = { yaw: clamp(t.yaw, -0.35, 0.35), pitch: clamp(t.pitch, -0.25, 0.25), set: true }; } catch {}
const camF = (w, h) => { const vw = video.videoWidth, vh = video.videoHeight; return vw && vh ? CAM_FOCAL * Math.max(vw, vh) * Math.max(w / vw, h / vh) : 0; };
function navTrimReset() { navTrim = { yaw: 0, pitch: 0, set: false }; try { localStorage.removeItem(TRIM_KEY); } catch {} }
function navTrimInit() {
  const el = $('camPane'); let g = null;
  el.addEventListener('pointerdown', e => { if (!nav || !camOn || (e.target.closest && e.target.closest('button'))) return; g = { x: e.clientX, y: e.clientY, yaw: navTrim.yaw, pitch: navTrim.pitch, moved: false }; });
  el.addEventListener('pointermove', e => {
    if (!g) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y, f = camF(el.clientWidth, el.clientHeight);
    if ((!g.moved && Math.hypot(dx, dy) < 10) || !f) return;
    g.moved = true;
    navTrim = { yaw: clamp(g.yaw - dx / f, -0.35, 0.35), pitch: clamp(g.pitch + dy / f, -0.25, 0.25), set: true };
  });
  const end = () => { if (g && g.moved) { try { localStorage.setItem(TRIM_KEY, JSON.stringify({ yaw: navTrim.yaw, pitch: navTrim.pitch })); } catch {} } g = null; };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', e => { if (!(e.target.closest && e.target.closest('button'))) navTrimReset(); });
}
let bandSince = 0;           // when the band was first drawn on screen (for the "drag to line up" hint)

// Draws the guidance into the box x, y, w, h. The same drawing is used for the screen and for the recording.
function navDraw(ctx, x, y, w, h, top) {
  if (!nav) return;
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  if (!nav.arrived && nav.live && shown && shownCourse != null && facing === 'environment' && camLive() && Math.abs(camPitch) < 0.7) {
    // Nothing drawn on the road may show through the board or the big arrow strip under it: the road
    // layer is cut off just below them (their height is taken from the frame before).
    const cutY = y + (navBanner && navBanner.bottom ? navBanner.bottom + 3 : top);
    ctx.save(); ctx.beginPath(); ctx.rect(x, cutY, w, Math.max(0, y + h - cutY)); ctx.clip();
    navDrawRoad(ctx, x, y, w, h, cutY);
    ctx.restore();
  }
  navDrawBanner(ctx, x, y, w, h, top);
  ctx.restore();
}
function navDrawRoad(ctx, x, y, w, h, cutY) {
  const f = camF(w, h), cx = x + w / 2, cy = y + h / 2;
  if (!f) return;
  const live = nav.live, along = live.along;
  const kx = 111320 * Math.cos(rad(shown.lat)), ky = 110540;
  // Which way the camera looks. The phone's own direction of travel wobbles by a few degrees, which 60 m
  // ahead is a whole lane, so while the car drives along the route the direction of the road itself is
  // used; in a turn, where the two differ, it goes back to the direction of travel.
  let heading = shownCourse, road = null, lock = 0;
  if (nav.total - along > 8) {
    const a = navPointAt(along, live.seg), b = navPointAt(along + 6, a.seg);
    road = Math.atan2((b.lng - a.lng) * kx, (b.lat - a.lat) * ky) * 180 / Math.PI;
    const diff = ((road - shownCourse + 540) % 360) - 180;
    heading = shownCourse + diff * (1 - smooth((Math.abs(diff) - 12) / 14));
    // Lane tracking (lane.js): while the painted lines of the car's own lane are seen in the camera picture,
    // they say how the camera is tilted, which way the road runs in the picture and where the lane's edges
    // are, and the band is laid exactly between them. lock runs from 0 (not seen) to 1 (followed).
    if (Math.abs(diff) < 25 && lane.conf > 0 && lane.vx != null) lock = smooth(lane.conf);
  }
  const pitch = (camPitch + navTrim.pitch) * (1 - lock) + lane.pitch * lock, sinP = Math.sin(pitch), cosP = Math.cos(pitch);
  // a spot X metres to the right, Y metres above the camera and Z metres ahead -> where it is in the picture
  const proj = (X, Y, Z) => { const zc = Z * cosP + Y * sinP; if (zc < 1) return null; return [cx + f * X / zc, cy - f * (Y * cosP - Z * sinP) / zc, zc]; };
  let th = rad(heading) + navTrim.yaw;
  if (lock) { const want = rad(road) - lane.yaw; th += Math.atan2(Math.sin(want - th), Math.cos(want - th)) * lock; }
  const sinT = Math.sin(th), cosT = Math.cos(th);
  const local = p => { const e = (p.lng - shown.lng) * kx, n = (p.lat - shown.lat) * ky; return [e * cosT - n * sinT, e * sinT + n * cosT]; };
  // The route runs down the middle of the road and the position is never exact, so the band is the route
  // moved sideways: under the car when the lane lines are not seen, into the middle of the lane when they are.
  // It stays parallel to the road all the way to the turn.
  const x0 = clamp(live.qx * cosT - live.qy * sinT, -9, 9) - lock * (lane.xl + lane.xr) / 2;
  const bandHalf = BAND_HALF * (1 - lock) + clamp((lane.xr - lane.xl) / 2 - 0.3, 0.7, 2.2) * lock;   // inside the lines, leaving the paint itself in view
  const at = d => {
    const p = navPointAt(along + d, live.seg), l = local(p), l2 = local(navPointAt(along + d + 2, p.seg));
    let tx = l2[0] - l[0], tz = l2[1] - l[1]; const tl = Math.hypot(tx, tz);
    if (tl > 0.05) { l[0] -= tz / tl * x0; l[1] += tx / tl * x0; } else l[0] -= x0;
    return l;
  };
  // With the lane lines in view the band is drawn from the lines themselves, not from the route: straight up
  // the middle of the lane, as far as the lines can be trusted. lanePt(X, d) is the spot X metres to the
  // right of the camera (measured across the road) and d metres along the road, as the lines show it.
  const sinY = Math.sin(lane.yaw), cosY = Math.cos(lane.yaw), laneMid = (lane.xl + lane.xr) / 2, LANE_REACH = 60;
  const lanePt = (X, d) => [X * cosY + d * sinY, -X * sinY + d * cosY];

  // -- the blue band: see-through, soft at the edges, from under the car to just past the next turn,
  //    where it ends in a glowing ring on the road --
  const turnM = navNextMan(along, 8);
  const turnAhead = turnM && (turnM.side !== 'straight' || turnM.type === 'arrive') ? turnM.at - along : null;
  const reachGps = Math.min(150, nav.total - along, turnAhead != null ? Math.max(6, turnAhead + (turnM.type === 'arrive' ? 0 : 18)) : Infinity);
  // Following the lane lines, the band ends AT a turn (it does not bend away across the lines), and it is
  // not drawn further ahead than the lines can be trusted.
  const reachLane = Math.min(LANE_REACH, nav.total - along, turnAhead != null ? Math.max(6, turnAhead) : Infinity);
  const reach = reachGps + (reachLane - reachGps) * lock;
  const marked = lock > 0.5 ? reachLane < LANE_REACH : reachGps < 150;   // the band stops at a turn or at the destination, not just out of sight
  let samples = [];
  for (let d = 3; ; d += d < 30 ? 2 : 4) {
    const dd = Math.min(d, reach); let l = at(dd);
    if (lock) { const g = lanePt(laneMid, dd); l = [l[0] + (g[0] - l[0]) * lock, l[1] + (g[1] - l[1]) * lock]; }
    if (samples.length && l[1] < 1) break; samples.push(l); if (dd >= reach) break;
  }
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
        const dx = r[0] - l[0], dy = r[1] - l[1], len = Math.hypot(dx, dy), min = thin * (half / bandHalf);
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
    // Following the lane lines, nothing is drawn outside them: everything on the road is cut off at the two lines.
    ctx.save();
    if (lock > 0.5) {
      const row = X => [2.5, 5, 150].map(d => { const g = lanePt(X, d); return proj(g[0], -CAM_HEIGHT, g[1]); });
      const A = row(lane.xl + 0.08), B = row(lane.xr - 0.08);   // just inside the paint
      if (A.every(Boolean) && B.every(Boolean) && A[0][1] > A[1][1] + 1 && B[0][1] > B[1][1] + 1) {
        // each line is carried on downwards past the bottom of the picture
        const down = (p, q) => { const yb = y + h + 40, u = (yb - q[1]) / (p[1] - q[1]); return [q[0] + (p[0] - q[0]) * u, yb]; };
        ctx.beginPath(); [down(A[0], A[1]), A[0], A[2], B[2], B[0], down(B[0], B[1])].forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.clip();
      }
    }
    const [L, R] = edges(bandHalf), [Lc, Rc] = edges(bandHalf * 0.5);
    soft(L, R, 'rgba(64,156,255,.46)', 7);          // the band: blue, see-through
    soft(Lc, Rc, 'rgba(190,226,255,.26)', 6);       // a lighter middle, as if lit from within
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = 1.3 + 0.9 * lock; ctx.strokeStyle = 'rgba(214,236,255,' + (0.42 + 0.45 * lock) + ')'; ctx.shadowColor = 'rgba(120,190,255,.9)'; ctx.shadowBlur = 6 * sc;
    for (const E of [L, R]) { if (E.length < 2) continue; ctx.beginPath(); E.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); }
    ctx.restore();

    // -- arrows lying on the road inside the band, gliding forward along it: the way to drive --
    {
      const cum = [0]; for (let i = 1; i < samples.length; i++) cum.push(cum[i - 1] + Math.hypot(samples[i][0] - samples[i - 1][0], samples[i][1] - samples[i - 1][1]));
      const len = Math.min(cum[cum.length - 1], 75), GAP = 7, LONG = 1.9, THICK = 0.75, WIDE = bandHalf * 0.55;
      const ph = (performance.now() / 1000 * 9) % GAP;      // they glide at 9 metres a second
      let j = 1;
      ctx.save(); ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(40,130,255,.9)'; ctx.shadowBlur = 5 * sc;
      for (let s = ph; s < len - 1; s += GAP) {
        while (j < cum.length - 1 && cum[j] < s) j++;
        const a = samples[j - 1], b = samples[j], L = cum[j] - cum[j - 1] || 1, u = (s - cum[j - 1]) / L;
        const px = a[0] + (b[0] - a[0]) * u, pz = a[1] + (b[1] - a[1]) * u, tx = (b[0] - a[0]) / L, tz = (b[1] - a[1]) / L;
        // a flat "^" on the road: (tz, -tx) is to the right of the way the band runs
        const pt = (side, fwd) => proj(px + tz * WIDE * side + tx * fwd, -CAM_HEIGHT, pz - tx * WIDE * side + tz * fwd);
        const P = [pt(-1, -LONG / 2), pt(0, LONG / 2), pt(1, -LONG / 2), pt(1, -LONG / 2 - THICK), pt(0, LONG / 2 - THICK), pt(-1, -LONG / 2 - THICK)];
        if (P.some(p => !p) || Math.abs(P[1][1] - P[4][1]) < 1.2) continue;   // behind the camera, or too far to be more than a line
        ctx.globalAlpha = 0.9 * smooth(s / 3) * smooth((len - s) / 8);
        ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }

    // the ring at the end of the band, lying on the road: a bright dot with ripples around it
    const tip = samples[samples.length - 1], c = marked && L.length === samples.length ? proj(tip[0], -CAM_HEIGHT, tip[1]) : null;
    if (c) {
      const up = proj(tip[0], -CAM_HEIGHT, tip[1] + 0.5), dn = proj(tip[0], -CAM_HEIGHT, Math.max(1.2, tip[1] - 0.5));
      const mx = lock > 0.5 ? Math.max(3, Math.min(Math.max(14, f / c[2]), f / c[2] * bandHalf / 1.2)) : Math.max(14, f / c[2]), my = Math.max(mx * 0.28, up && dn ? Math.abs(dn[1] - up[1]) : 0);   // pixels per metre across and along the road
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
    ctx.restore();
  }
  // (No arrows stand over the road at the turn: the user found them in the way. The turn is shown by the
  //  strip of running arrows at the very top and by the band itself bending.)
}
// How far before a turn the reminder starts: about 25 seconds of driving, never less than 250 m
// (in town) and never more than 800 m (on a fast road).
const navRemindDist = () => clamp((speed || 0) * 25, 250, 800);
// One chevron: a thick ">" with round ends, white with a blue glow. ang turns it (0 points right).
function navChevron(ctx, sx, sy, s, ang, alpha) {
  if (!(s > 0) || !(alpha > 0.01)) return;
  const tr = ctx.getTransform(), k = Math.hypot(tr.a, tr.b) || 1;   // glow sizes are counted in real pixels
  ctx.save(); ctx.translate(sx, sy); ctx.rotate(ang); ctx.globalAlpha = Math.min(1, alpha); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const path = () => { ctx.beginPath(); ctx.moveTo(-0.26 * s, -0.46 * s); ctx.lineTo(0.26 * s, 0); ctx.lineTo(-0.26 * s, 0.46 * s); };
  ctx.shadowColor = 'rgba(40,140,255,.95)'; ctx.shadowBlur = Math.max(4, s * 0.3) * k;
  ctx.strokeStyle = 'rgba(70,160,255,.85)'; ctx.lineWidth = s * 0.3; path(); ctx.stroke();
  ctx.shadowBlur = Math.max(2, s * 0.12) * k; ctx.strokeStyle = '#f4f9ff'; ctx.lineWidth = s * 0.17; path(); ctx.stroke();
  ctx.restore();
}
// The row of chevrons over the map at the next turn: one tidy row lying on the road that leaves the turn.
// All the same size, evenly spaced on the screen so they never pile up, each pointing the way the road
// runs; only a light runs along the row. Drawn in the map's own screen points (w by h), on screen and
// into the recording.
function navDrawMapTurn(ctx, w, h) {
  if (!nav || nav.arrived || !nav.live || !mapReady) return;
  const along = nav.live.along, m = navNextMan(along, 14);
  if (!m || m.side === 'straight' || m.type === 'arrive' || m.at - along > navRemindDist()) return;
  const at = (d, from) => { const p = navPointAt(d, from), s = map.project([p.lng, p.lat]); return { p, x: s.x, y: s.y }; };
  const size = clamp(Math.min(w, h) * 0.075, 22, 34), gap = size * 0.72, N = 5;
  const d0 = Math.max(6, m.at - along + 16), list = [], wave = (performance.now() / 150) % (N + 3);
  let prev = at(along + d0, nav.live.seg), run = gap;       // the first one sits clear of the corner and its white arrow
  if (!isFinite(prev.x) || !isFinite(prev.y)) return;
  for (let d = d0 + 2; d < d0 + 260 && list.length < N && along + d <= nav.total; d += 2) {
    const c = at(along + d, prev.p.seg);
    if (!isFinite(c.x) || !isFinite(c.y)) break;
    const step = Math.hypot(c.x - prev.x, c.y - prev.y);
    if (step > 0.01 && run + step >= gap) {
      const u = (gap - run) / step, x = prev.x + (c.x - prev.x) * u, y = prev.y + (c.y - prev.y) * u;
      if (x < -40 || x > w + 40 || y < -40 || y > h + 40) break;
      const k = list.length, lit = 1 - Math.min(1, Math.abs(k - wave + 1) / 1.6);
      const far = at(Math.min(nav.total, along + d + 10), c.p.seg), fx = isFinite(far.x) && isFinite(far.y) && Math.hypot(far.x - x, far.y - y) > 1;   // the road's direction over the next 10 m, so a kink does not twist one arrow
      list.push({ x, y, ang: fx ? Math.atan2(far.y - y, far.x - x) : Math.atan2(c.y - prev.y, c.x - prev.x), a: 0.5 + 0.5 * lit });
      run = step * (1 - u);
    } else run += step;
    prev = c;
  }
  list.forEach(c => navChevron(ctx, c.x, c.y, size, c.ang, c.a));
}
// The little arrow in the banner.
function navIcon(ctx, cx, cy, m, k) {
  ctx.save(); ctx.translate(cx, cy); ctx.scale(k || 1, k || 1); ctx.lineWidth = 3.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff';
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
// The time on the clock when the drive should end. The route service's times assume a clear road.
const etaFmt = (() => { try { return new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }); } catch { return null; } })();
function fmtEta(sec) {
  const d = new Date(Date.now() + sec * 1000);
  return etaFmt ? etaFmt.format(d) : d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
}
let navBanner = null;    // what the banner said the last time it was drawn (also read by the test)
function navDrawBanner(ctx, x, y, w, h, top) {
  const along = nav.live ? nav.live.along : nav.along;
  const m = nav.arrived ? { type: 'arrive', side: 'straight' } : navNextMan(along, 8);
  if (!m) { navBanner = null; return; }
  const ahead = Math.max(0, m.at - along), now = performance.now();
  // The reminder: from navRemindDist() before the turn the banner turns blue, flashes once, and (for a left
  // or right turn) shows chevrons running the way to go.
  const remind = !nav.arrived && ahead <= navRemindDist();
  const arrows = remind && m.side !== 'straight' && m.type !== 'arrive';
  if (remind && !m.remindAt) m.remindAt = now;
  const title = nav.arrived ? 'You have arrived' : fmtDist(ahead);
  const sub = nav.arrived ? nav.dest.name : navBusy ? 'Finding a new route\u2026' : m.text;
  const eta = nav.arrived ? '' : fmtEta(nav.remainSec);
  const left = nav.arrived ? '' : fmtDist(nav.total - along) + ' \u00b7 ' + fmtMins(nav.remainSec);
  navBanner = { remind, arrows, title, sub, eta, left, ahead };
  const bw = Math.min(w - 16, 420), bx = x + (w - bw) / 2, font = 'system-ui, -apple-system, Segoe UI, sans-serif';
  const tr = ctx.getTransform(), px = Math.hypot(tr.a, tr.b) || 1;   // shadows are counted in real pixels
  let by = y + top;
  // 1. The turn arrows, at the very top of the screen: a slim strip of chevrons streaming the way to turn.
  //    They come in small and faint at one end and grow and brighten as they run to the other, one step
  //    every 0.4 seconds. Only a faint tint lies behind them, so the view stays open.
  if (arrows) {
    const S = clamp(Math.min(bw * 0.12, h * 0.11), 26, 44), sh = Math.round(S * 1.12), dir = m.side === 'left' ? -1 : 1;
    ctx.fillStyle = 'rgba(6,30,92,.2)'; recBox(ctx, bx, by, bw, sh, sh / 2); ctx.fill();
    ctx.save(); recBox(ctx, bx, by, bw, sh, sh / 2); ctx.clip();
    const gap = S * 0.74, n = Math.ceil(bw / gap) + 1, ph = (now / 400) % 1;
    for (let i = -1; i < n; i++) {
      const u = (i + ph) * gap, t = clamp(u / bw, 0, 1);      // t: 0 where they come in, 1 where they leave
      const fade = smooth(t / 0.12) * smooth((1 - t) / 0.1);
      navChevron(ctx, dir > 0 ? bx + u : bx + bw - u, by + sh / 2, S * (0.6 + 0.3 * t), dir > 0 ? 0 : Math.PI, fade * (0.6 + 0.4 * t));
    }
    ctx.restore();
    navBanner.stripY = by - y; navBanner.stripH = sh;
    by += sh + 4;
  }
  // 2. The board: slim and see-through, so it does not block the view. Two short lines: the distance and
  //    the instruction on the left, the arrival time and what is left on the right.
  const bh = 44, tile = 34;
  ctx.fillStyle = remind ? 'rgba(24,92,214,.6)' : 'rgba(10,12,16,.46)'; recBox(ctx, bx, by, bw, bh, 14); ctx.fill();
  if (remind && now - m.remindAt < 2600) {
    const t = (now - m.remindAt) / 2600;
    ctx.save(); ctx.globalAlpha = (1 - t) * (0.55 + 0.45 * Math.cos(t * 24)); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
    recBox(ctx, bx + 1.25, by + 1.25, bw - 2.5, bh - 2.5, 13); ctx.stroke(); ctx.restore();
  }
  ctx.fillStyle = remind ? 'rgba(6,30,92,.55)' : 'rgba(31,111,235,.85)'; recBox(ctx, bx + 5, by + 5, tile, bh - 10, 9); ctx.fill();
  if (arrows) {
    const dir = m.side === 'left' ? -1 : 1, wave = (now / 170) % 3;
    for (let i = 0; i < 2; i++) {
      const lit = 1 - Math.min(1, Math.abs(((i - wave + 6) % 3) - 0.5) / 1.2);
      navChevron(ctx, bx + 5 + tile / 2 + dir * (i - 0.5) * 11, by + bh / 2, 17, dir > 0 ? 0 : Math.PI, 0.45 + 0.55 * lit);
    }
  } else navIcon(ctx, bx + 5 + tile / 2, by + bh / 2, m, 1.05);
  const fit = (t, max) => { if (ctx.measureText(t).width <= max) return t; while (t.length > 1 && ctx.measureText(t + '\u2026').width > max) t = t.slice(0, -1); return t + '\u2026'; };
  const tx = bx + tile + 13;
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 3 * px;      // the words stay readable over a bright picture
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
  let rw = 0;
  if (eta) {
    const t = 'Arrive ' + eta;
    ctx.font = '700 12px ' + font; ctx.fillStyle = '#fff'; rw = ctx.measureText(t).width; ctx.fillText(t, bx + bw - 9, by + 14);
    ctx.font = '600 10.5px ' + font; ctx.fillStyle = remind ? '#e2edff' : '#d5dfee'; rw = Math.max(rw, ctx.measureText(left).width); ctx.fillText(left, bx + bw - 9, by + 31);
  }
  ctx.textAlign = 'left'; ctx.fillStyle = '#fff'; ctx.font = '800 19px ' + font;
  ctx.fillText(fit(title, bx + bw - 16 - rw - tx), tx, by + 14.5);
  ctx.font = '600 12px ' + font; ctx.fillStyle = '#eef3fb';
  ctx.fillText(fit(sub || '', bx + bw - 16 - rw - tx), tx, by + 32);
  ctx.restore();
  navBanner.bottom = by + bh - y; navBanner.big = arrows;
}
// Runs every screen frame (from index.html): keeps the guidance drawn over the map, and over the camera
// picture when the camera is on, up to date.
let arDrawn = false, mapArDrawn = false;
function navFrame(ease) {
  if (pitchRaw != null) camPitch += (pitchRaw - camPitch) * ease(250);
  const cv = $('ar'), mv = $('mapAr'), pane = $('mapPane');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wipe = c => { const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height); return x; };
  // make the canvas match its box, clear it, and draw in screen points from here on
  const fresh = (c, w, h) => { const W = Math.round(w * dpr), Hh = Math.round(h * dpr); if (c.width !== W || c.height !== Hh) { c.width = W; c.height = Hh; } const x = wipe(c); x.setTransform(c.width / w, 0, 0, c.height / h, 0, 0); return x; };
  if (!nav) {
    if (lane.vx != null || lane.conf) laneReset();
    if (arDrawn) { wipe(cv); arDrawn = false; }
    if (mapArDrawn) { wipe(mv); mapArDrawn = false; }
    pane.classList.remove('banner'); navBanner = null;
    return;
  }
  nav.live = shown ? navLocate(shown, nav.seg, false) : null;
  // camera on: band, chevrons and the banner over the camera picture (the banner sits below the camera buttons)
  const box = $('camPane'), cw = box.clientWidth, ch = box.clientHeight;
  if (camOn && cw && ch) {
    const top = box.getBoundingClientRect().top < 1 ? Math.max(6, $('safeProbe').offsetHeight) : 6;
    const band = !nav.arrived && nav.live && facing === 'environment' && camLive();
    // look for the lane lines in the camera picture (lane.js paces itself)
    if (band) laneTick(performance.now(), cw, ch, pitchRaw != null ? camPitch : 0); else if (lane.vx != null || lane.conf) laneReset();
    const cx2 = fresh(cv, cw, ch);
    navDraw(cx2, 0, 0, cw, ch, top);
    if (!band) bandSince = 0; else if (!bandSince) bandSince = performance.now();
    if (band && !navTrim.set && lane.conf < 0.5 && performance.now() - bandSince < 9000) {
      const t = 'Drag the picture to line the blue band up with your lane';
      cx2.font = '600 12px system-ui, -apple-system, Segoe UI, sans-serif'; cx2.textAlign = 'center'; cx2.textBaseline = 'middle';
      const tw = Math.min(cw - 12, cx2.measureText(t).width + 20);
      const hy = (navBanner && navBanner.bottom ? navBanner.bottom : top) + 6;
      cx2.fillStyle = 'rgba(10,12,16,.72)'; recBox(cx2, (cw - tw) / 2, hy, tw, 22, 11); cx2.fill();
      cx2.fillStyle = '#fff'; cx2.fillText(t, cw / 2, hy + 11, tw - 12);
    }
    arDrawn = true;
  } else { if (lane.vx != null || lane.conf) laneReset(); if (arDrawn) { wipe(cv); arDrawn = false; } }
  // the map: chevrons at the next turn, and the banner when there is no camera picture to carry it
  const w = pane.clientWidth, h = pane.clientHeight;
  if (!w || !h) return;
  const ctx = fresh(mv, w, h), onMap = !(camOn && cw && ch);
  navDrawMapTurn(ctx, w, h);
  if (onMap) navDrawBanner(ctx, 0, 0, w, h, pane.getBoundingClientRect().top < 1 ? Math.max(6, $('safeProbe').offsetHeight) : 6);
  // on a narrow screen the banner covers the map's own buttons, so they move down below it
  pane.classList.toggle('banner', onMap && !!navBanner && w < 700);
  const drop = onMap && navBanner ? Math.round(navBanner.bottom + 8 - (pane.getBoundingClientRect().top < 1 ? Math.max(10, $('safeProbe').offsetHeight) : 10)) : 52;
  if (pane._drop !== drop) { pane._drop = drop; pane.style.setProperty('--bh', drop + 'px'); }
  mapArDrawn = true;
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
  if (camOn) startOrient();   // the tilt sensor is only for the camera picture; iPhone wants it asked right after a tap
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
  navTrimInit();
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
