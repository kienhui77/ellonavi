// Test run for Nav Cam. Opens the app in a hidden Chrome with a pretend camera and a pretend drive, presses
// Start, Record, Flip camera, turns the "phone" sideways, stops, then opens the saved video and checks it.
// Nothing from the real camera or the real position is used. The app must already be running on port 3300.
//
//   node navcam\tools\test.mjs <folder for screenshots and the test video>
//
// By default Chrome runs without the graphics chip. Set GPU=1 to use it (on this PC the graphics chip's video
// encoder drops the first seconds of a session's first recording, which is why the app warms it up at Start).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.argv[2] || '.');
const PROFILE = path.join(OUT, 'chrome-profile');
const DL = path.join(OUT, 'downloads');
fs.mkdirSync(PROFILE, { recursive: true }); fs.mkdirSync(DL, { recursive: true });
for (const f of fs.readdirSync(DL)) fs.rmSync(path.join(DL, f), { force: true });
// To test the live site instead: set NAVCAM_URL=https://ellonavi.evccmalaysia.com/
const PORT = 9347, URL0 = process.env.NAVCAM_URL || 'http://localhost:3300/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', ...(process.env.GPU ? ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--disable-gpu']),
  '--no-first-run', '--no-default-browser-check', '--window-size=390,844', 'about:blank',
], { stdio: 'ignore' });

class CDP {
  constructor(url) { this.id = 0; this.wait = new Map(); this.handlers = []; this.ws = new WebSocket(url);
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = e => { const m = JSON.parse(e.data); if (m.method === 'Page.javascriptDialogOpening') { report.errors.push('page pop-up: ' + m.params.message); this.ws.send(JSON.stringify({ id: 900000 + (++this.id), method: 'Page.handleJavaScriptDialog', params: { accept: true } })); } else if (m.id && this.wait.has(m.id)) { const { res, rej } = this.wait.get(m.id); this.wait.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } else this.handlers.forEach(h => h(m)); }; }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((res, rej) => this.wait.set(id, { res, rej })); }
}

const report = { checks: [], errors: [] };
const check = (name, ok, detail) => { report.checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

let driveTimer = null;
try {
  let ver = null;
  for (let i = 0; i < 40 && !ver; i++) { await sleep(250); try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch {} }
  if (!ver) throw new Error('Chrome did not start');
  const browser = new CDP(ver.webSocketDebuggerUrl); await browser.ready;
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = new CDP(list.find(t => t.type === 'page').webSocketDebuggerUrl); await page.ready;
  page.handlers.push(m => {
    if (m.method === 'Runtime.exceptionThrown') report.errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') report.errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') report.errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  await page.send('Runtime.enable'); await page.send('Log.enable'); await page.send('Page.enable');
  await browser.send('Browser.grantPermissions', { origin: new URL(URL0).origin, permissions: ['geolocation', 'videoCapture'] });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
  const metrics = (w, h) => page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: w > h ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
  await metrics(390, 844);

  const ev = async expr => { const r = await page.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; };
  const shot = async name => { const r = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64')); };
  const click = async sel => {
    const p = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`);
    if (!p.w) throw new Error('not visible: ' + sel);
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };

  // The pretend drive: north-east at 12 m/s, then a turn to the east.
  let lat = 3.1466, lng = 101.6958, n = 0;
  const setGeo = () => page.send('Emulation.setGeolocationOverride', { latitude: lat, longitude: lng, accuracy: 5 });
  await setGeo();

  await page.send('Page.navigate', { url: URL0 });
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) { await sleep(250); try { ready = await ev('typeof mapReady !== "undefined" && mapReady'); } catch {} }
  check('map loads', ready);
  check('page is a secure context (camera allowed)', await ev('isSecureContext'));
  await shot('1-start.jpg');

  await click('#startBtn');
  const drive = { mode: 'line', pts: null, d: 0, speed: 14, side: 0 };   // side: metres pushed off the route (to test re-routing)
  const mDist = (a, b) => Math.hypot((b.lng - a.lng) * 111320 * Math.cos(a.lat * Math.PI / 180), (b.lat - a.lat) * 110540);
  driveTimer = setInterval(() => {
    if (drive.mode === 'hold') { setGeo().catch(() => {}); return; }
    if (drive.mode === 'route') {
      drive.d += drive.speed / 2; let left = drive.d, p = drive.pts[drive.pts.length - 1];
      for (let i = 0; i < drive.pts.length - 1; i++) { const L = mDist(drive.pts[i], drive.pts[i + 1]); if (left <= L) { const t = L ? left / L : 0; p = { lat: drive.pts[i].lat + (drive.pts[i + 1].lat - drive.pts[i].lat) * t, lng: drive.pts[i].lng + (drive.pts[i + 1].lng - drive.pts[i].lng) * t }; break; } left -= L; }
      lat = p.lat + drive.side / 110540; lng = p.lng; setGeo().catch(() => {}); return;
    }
    if (++drive.tick % 2) return;
    n++; const hdg = n < 14 ? 40 : 95, d = 12;
    lat += d * Math.cos(hdg * Math.PI / 180) / 111320; lng += d * Math.sin(hdg * Math.PI / 180) / (111320 * Math.cos(lat * Math.PI / 180));
    setGeo().catch(() => {});
  }, 500);
  drive.tick = 0;
  await sleep(8000);

  const state = () => ev(`(() => { const c = map.getCenter(), cont = map.getContainer(), pt = shown ? map.project([shown.lng, shown.lat]) : null;
    return { camLive: camLive(), vw: video.videoWidth, vh: video.videoHeight, facing, camLabel: $('camLabel').textContent, camMsg: $('camMsgText').textContent,
      fix: fix && { lat: fix.lat, lng: fix.lng, acc: fix.acc }, speedKmh: $('spdNum').textContent, gpsNote: $('gpsNote').textContent, course, shownCourse,
      bearing: map.getBearing(), zoom: map.getZoom(), follow, mode, trail: trail.length, meY: pt ? pt.y / cont.clientHeight : null, meX: pt ? pt.x / cont.clientWidth : null,
      gapM: shown && fix ? dist(shown, fix) : null, recentreHidden: $('recentre').classList.contains('hidden'),
      cam: (r => [r.left, r.top, r.width, r.height].map(Math.round))($('camPane').getBoundingClientRect()), mapBox: (r => [r.left, r.top, r.width, r.height].map(Math.round))($('mapPane').getBoundingClientRect()) }; })()`);
  let s = await state(); console.log('state A', JSON.stringify(s));
  check('camera picture is live', s.camLive && s.vw > 0, { vw: s.vw, vh: s.vh, label: s.camLabel });
  check('asked for the back camera first', s.facing === 'environment' && s.camLabel === 'Back camera');
  check('position arrives and shows speed', s.fix && /^\d+$/.test(s.speedKmh) && Math.abs(Number(s.speedKmh) - 43) <= 6, { speed: s.speedKmh, note: s.gpsNote });
  check('direction worked out from movement (about 40°)', s.course != null && Math.abs(s.course - 40) < 8, s.course);
  check('map turned so travel direction is up', Math.abs(((s.bearing - 40 + 540) % 360) - 180) < 8, s.bearing);
  check('arrow sits low on the map, centred', s.meY > 0.62 && s.meY < 0.82 && Math.abs(s.meX - 0.5) < 0.06, { meX: s.meX, meY: s.meY });
  check('trail is being drawn', s.trail >= 4, s.trail);
  check('upright phone: camera above map', s.cam[1] === 0 && s.mapBox[1] >= s.cam[3] - 2 && s.cam[2] === 390, { cam: s.cam, map: s.mapBox });
  await shot('2-driving-portrait.jpg');
  check('map credit is folded away, clear of the Record button', await ev(`!document.querySelector('.maplibregl-ctrl-attrib').classList.contains('maplibregl-compact-show')`));

  // ---- record ----
  check('warm-up recording has finished and cleaned up', await ev(`warm === null && document.querySelectorAll('canvas').length === 2`));
  await click('#recBtn');
  await sleep(4500);
  const recBtnText = await ev('$("recBtn").textContent');
  check('record button shows a running clock', /Stop 0:0[3-6]/.test(recBtnText), recBtnText);
  await click('#flipBtn'); await sleep(1500);
  s = await state();
  check('flip switches to the selfie camera and stays live', s.facing === 'user' && s.camLive && s.camLabel === 'Selfie camera', { facing: s.facing, live: s.camLive });
  await shot('3-recording-flipped.jpg');
  await click('#flipBtn'); await sleep(2500);
  s = await state();
  check('flip back to the back camera', s.facing === 'environment' && s.camLive);
  check('map follows the turn (about 95°)', Math.abs(((s.bearing - 95 + 540) % 360) - 180) < 12, s.bearing);
  await metrics(844, 390); await sleep(3500);
  s = await state();
  check('phone turned sideways: camera left, map right', s.cam[0] === 0 && s.mapBox[0] >= s.cam[2] - 2 && s.cam[3] === 390, { cam: s.cam, map: s.mapBox });
  await shot('4-recording-landscape.jpg');
  await click('#recBtn');
  await sleep(3000);
  const rec = await ev(`({ modal: !$('recModal').classList.contains('hidden'), info: $('recInfo').textContent, note: $('recNote').textContent, type: recFile && recFile.type, size: recFile && recFile.blob.size, name: recFile && recFile.name })`);
  console.log('recording', JSON.stringify(rec));
  check('recording finishes and offers the file', rec.modal && rec.size > 200000, rec);
  await shot('5-recording-done.jpg');

  // Look inside the recording: pull frames out and measure both halves.
  const frames = await ev(`(async () => {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = recFile.url;
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('video will not load')); });
    const out = { w: v.videoWidth, h: v.videoHeight, dur: v.duration, frames: [] };
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d', { willReadFrequently: true });
    const stat = (rx, ry, rw, rh) => { const d = x.getImageData(rx, ry, rw, rh).data; let sum = 0, sq = 0, k = 0; for (let i = 0; i < d.length; i += 16) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; sq += l * l; k++; } const m = sum / k; return { mean: Math.round(m), sd: Math.round(Math.sqrt(sq / k - m * m)) }; };
    const dur = isFinite(v.duration) ? v.duration : 10; let prev = null; const diff = (p, q) => { let d = 0, k = 0; for (let i = 0; i < p.length; i += 16) { d += Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]); k += 3; } return Math.round(d / k * 10) / 10; };
    for (const t of [1.5, 4, 7, dur - 1]) {
      v.currentTime = t;
      await Promise.race([new Promise(r => { v.onseeked = r; }), new Promise(r => setTimeout(r, 4000))]);
      x.drawImage(v, 0, 0);
      const W = c.width, H = c.height, portrait = true; const camD = x.getImageData(0, 0, W, Math.floor(H * 0.40)).data, mapD = x.getImageData(0, Math.floor(H * 0.45), W, Math.floor(H * 0.5)).data;
      out.frames.push({ t, at: v.currentTime, img: c.toDataURL('image/jpeg', 0.8), camChange: prev ? diff(camD, prev.camD) : null, mapChange: prev ? diff(mapD, prev.mapD) : null,
        camHalf: portrait ? stat(0, 0, W, Math.floor(H * 0.40)) : stat(0, Math.floor(H * 0.35), Math.floor(W * 0.48), Math.floor(H * 0.3)),
        mapHalf: portrait ? stat(0, Math.floor(H * 0.45), W, Math.floor(H * 0.5)) : stat(Math.floor(W * 0.52), Math.floor(H * 0.35), Math.floor(W * 0.46), Math.floor(H * 0.3)) }); prev = { camD, mapD };
    }
    return out; })()`);
  frames.frames.forEach((f, i) => { fs.writeFileSync(path.join(OUT, `frame-${i + 1}.jpg`), Buffer.from(f.img.split(',')[1], 'base64')); delete f.img; });
  console.log('frames', JSON.stringify(frames));
  check('video is a standard upright size (720x1280)', frames.w === 720 && frames.h === 1280, { w: frames.w, h: frames.h });
  check('video length matches the recording (about 12 s)', frames.dur > 9 && frames.dur < 16, frames.dur);
  check('camera half has a picture in every sampled frame', frames.frames.every(f => f.camHalf.sd > 8), frames.frames.map(f => f.camHalf));
  check('both halves keep changing through the video (moving picture, not a still)', frames.frames.slice(1).every(f => f.camChange > 0.5 && f.mapChange > 2), frames.frames.map(f => [f.camChange, f.mapChange]));
  check('map half has a picture in every sampled frame', frames.frames.every(f => f.mapHalf.sd > 8), frames.frames.map(f => f.mapHalf));

  const play = await ev(`(async () => {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = recFile.url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('will not load')); });
    const times = []; const onFrame = (now, meta) => { times.push(meta.mediaTime); v.requestVideoFrameCallback(onFrame); };
    v.requestVideoFrameCallback(onFrame);
    document.body.appendChild(v); v.style.cssText = 'position:fixed;left:0;top:0;width:160px;z-index:9999';
    await v.play();
    await new Promise(res => { v.onended = res; setTimeout(res, (isFinite(v.duration) ? v.duration : 30) * 1000 + 4000); });
    v.remove();
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    return { pictures: times.length, longestGap: gaps.length ? Math.round(Math.max(...gaps) * 100) / 100 : null, perSecond: Array.from({ length: Math.floor(v.duration) }, (_, s) => times.filter(t => t >= s && t < s + 1).length) }; })()`);
  console.log('playback', JSON.stringify(play));
  check('video runs smoothly from the first second to the last (no frozen stretch)', play.longestGap != null && play.longestGap < 1 && play.perSecond.every(n => n >= 4), play);
  await sleep(1000);
  const files = fs.readdirSync(DL).filter(f => !f.endsWith('.crdownload'));
  let fileOk = false, fileInfo = null;
  if (files.length) { const buf = fs.readFileSync(path.join(DL, files[0])); fileInfo = { name: files[0], bytes: buf.length, head: buf.subarray(4, 12).toString('latin1') }; fileOk = buf.length === rec.size && /ftyp|\x1a\x45\xdf\xa3/.test(buf.subarray(0, 12).toString('latin1')); fs.copyFileSync(path.join(DL, files[0]), path.join(OUT, 'test-recording' + path.extname(files[0]))); }
  check('file is saved to Downloads, complete, in MP4 format', fileOk && rec.type === 'video/mp4', fileInfo);
  await click('#recClose'); await sleep(300);
  check('closing the recording returns to the live view', await ev(`$('recModal').classList.contains('hidden') && recFile === null`));

  // ---- map handling ----
  await metrics(390, 844); await sleep(1500);
  const mb = (await state()).mapBox, mx = mb[0] + mb[2] / 2, my = mb[1] + mb[3] / 2;
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + i * 12, y: my + i * 6, button: 'left', buttons: 1 }); await sleep(30); }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 96, y: my + 48, button: 'left', clickCount: 1 });
  await sleep(500);
  s = await state();
  check('dragging the map stops following and shows "Back to me"', s.follow === false && s.recentreHidden === false);
  await click('#recentre'); await sleep(1500);
  s = await state();
  check('"Back to me" follows again', s.follow === true && s.recentreHidden && s.meY > 0.6 && s.meY < 0.84 && Math.abs(s.meX - 0.5) < 0.08, { meX: s.meX, meY: s.meY });
  await click('#modeBar [data-mode="north"]'); await sleep(2500);
  s = await state();
  check('North up: north on top, you in the middle', Math.abs(s.bearing) < 2 && Math.abs(s.meY - 0.5) < 0.08 && Math.abs(s.meX - 0.5) < 0.08, { bearing: s.bearing, meX: s.meX, meY: s.meY });
  await shot('6-north-up.jpg');

  // ---- navigation: destination, route, guidance on the map and over the camera ----
  await click('#modeBar [data-mode="course"]');
  drive.mode = 'hold'; lat = 3.157922; lng = 101.711047; await setGeo(); await sleep(2500);   // a city street with turns ahead
  check('"Where to?" button is shown', await ev(`$('destBtn').textContent`) === '🔍 Where to?');
  await click('#destBtn'); await sleep(400);
  check('destination box opens with the cursor in it', await ev(`!$('destCover').classList.contains('hidden') && document.activeElement === $('destInput')`));
  await page.send('Input.insertText', { text: 'KL Sentral' });
  let found = 0; for (let i = 0; i < 40 && !found; i++) { await sleep(250); found = await ev(`document.querySelectorAll('#destList .dest').length`); }
  const first = await ev(`(document.querySelector('#destList .dest') || {}).innerText || ''`);
  check('typing a place name lists places to pick', found > 0 && /Sentral/i.test(first), { found, first: first.replace(/\n/g, ' | ') });
  await shot('8-destination-search.jpg');
  await click('#destList .dest');
  let routed = false; for (let i = 0; i < 60 && !routed; i++) { await sleep(250); routed = await ev('!!nav'); }
  const r0 = routed ? await ev(`({ total: Math.round(nav.total), turns: nav.mans.filter(m => m.show).length, name: nav.dest.name, closed: $('destCover').classList.contains('hidden'), btn: $('destBtn').textContent, band: map.getSource('route').serialize().data.geometry.coordinates.length, dest: map.getSource('dest').serialize().data.type, follow })`) : null;
  check('picking a place gives a route', routed && r0.total > 1000 && r0.turns >= 2 && r0.closed && r0.btn === '✕ End route', r0);
  check('route is drawn on the map as a band, with a destination pin', routed && r0.band > 10 && r0.dest === 'Feature' && r0.follow, r0 && { points: r0.band });
  drive.pts = await ev('nav.pts'); drive.d = 0; drive.mode = 'route';
  // drive until a left or right turn is close ahead
  let turn = null;
  for (let i = 0; i < 160; i++) { await sleep(250); turn = await ev(`(() => { const m = nav && navNextMan(nav.along, 8); return m ? { side: m.side, type: m.type, text: m.text, ahead: Math.round(m.at - nav.along), off: Math.round(nav.off), along: Math.round(nav.along) } : null; })()`); if (turn && turn.side !== 'straight' && turn.ahead < 75 && turn.ahead > 30) break; }
  console.log('next turn', JSON.stringify(turn));
  check('driving the route: position is tracked along it', turn && turn.along > 50 && turn.off < 12, turn);
  check('next turn is announced with a direction and a street', turn && /left|right|exit|roundabout|U-turn/i.test(turn.text), turn && turn.text);
  const ar = () => ev(`(() => { const c = $('ar'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let band = 0, white = 0, any = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 40) continue; any++; if (d[i + 2] > 200 && d[i] < 215 && d[i + 3] < 200) band++; else if (d[i] > 220 && d[i + 1] > 230 && d[i + 2] > 240) white++; }
    return { w: c.width, h: c.height, any, band, white, turnOnMap: map.getSource('turn').serialize().data.features ? map.getSource('turn').serialize().data.features.length : 0 }; })()`);
  let a1 = await ar(); console.log('over the camera', JSON.stringify(a1));
  check('blue band is drawn on the road in the camera picture', a1.band > 4000, a1);
  check('chevrons and banner are drawn over the camera picture', a1.white > 600, a1);
  check('white turn arrow is drawn on the map at the next turn', a1.turnOnMap === 2, a1.turnOnMap);
  await shot('9-guidance-before-turn.jpg');

  // record the turn: the guidance must be in the video too
  await click('#recBtn'); await sleep(7000);
  await shot('10-guidance-in-turn.jpg');
  await click('#recBtn'); await sleep(3000);
  const g = await ev(`(async () => {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = recFile.url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('video will not load')); });
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d', { willReadFrequently: true });
    v.currentTime = 1.5; await Promise.race([new Promise(r => { v.onseeked = r; }), new Promise(r => setTimeout(r, 4000))]);
    x.drawImage(v, 0, 0);
    const d = x.getImageData(0, 0, c.width, Math.floor(c.height * 0.42)).data; let band = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 105 && d[i] < 125) band++;
    return { w: c.width, h: c.height, dur: v.duration, band, img: c.toDataURL('image/jpeg', 0.8) }; })()`);
  fs.writeFileSync(path.join(OUT, 'frame-guidance.jpg'), Buffer.from(g.img.split(',')[1], 'base64')); delete g.img;
  console.log('guidance recording', JSON.stringify(g));
  check('the recorded video shows the blue band over the camera half', g.band > 2500 && g.dur > 5, g);
  await click('#recClose'); await sleep(300);

  // leave the route: a new one must be worked out by itself
  const before = await ev('({ n: navRequests, at: nav.reqAt })');
  drive.side = 160; let again = null;
  for (let i = 0; i < 100; i++) { await sleep(250); again = await ev('({ n: navRequests, at: nav.reqAt, off: Math.round(nav.off), busy: navBusy })'); if (again.n > before.n && !again.busy && again.at !== before.at) break; }
  check('leaving the route works out a new route by itself', again.n > before.n && again.at !== before.at && again.off < 40, { before: before.n, after: again.n, off: again.off });

  // arrive: park beside the destination
  drive.mode = 'hold'; const end = await ev('nav.pts[nav.pts.length - 1]'); lat = end.lat; lng = end.lng; await setGeo(); await sleep(2500);
  a1 = await ar();
  check('reaching the destination says so', await ev('nav && nav.arrived') === true && a1.white > 300, a1);
  await shot('11-arrived.jpg');
  await click('#destBtn'); await sleep(600);
  a1 = await ar();
  check('End route clears the band, the arrow and the banner', await ev(`nav === null && map.getSource('route').serialize().data.features.length === 0 && $('destBtn').textContent === '🔍 Where to?'`) && a1.any === 0, a1);
  await click('#destBtn'); await sleep(500);
  check('the place is remembered under Recent places', /Recent/.test(await ev(`$('destNote').textContent`)) && await ev(`document.querySelectorAll('#destList .dest').length`) === 1);
  await click('#destCancel');

  // Camera refused: the page must say so plainly, not show a black box.
  await ev(`navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })); startCam('environment').then(() => $('camMsgText').textContent)`).then(t => check('a blocked camera is explained on screen', /blocked/.test(t), t));
  await shot('7-camera-blocked.jpg');

  // On the live site the host's network first answers a hidden browser with its own automatic browser check
  // (a 403 page that reloads by itself, and a favicon request from that page). That is the host, not the app.
  const hostCheck = e => URL0.startsWith('https:') && (e === 'log: Failed to load resource: the server responded with a status of 403 () ' + URL0 || e.endsWith(' 404 () ' + URL0 + 'favicon.ico'));
  const appErrors = report.errors.filter(e => !hostCheck(e));
  if (appErrors.length !== report.errors.length) console.log('note: the host ran its automatic browser check before the first page load');
  check('no errors on the page', appErrors.length === 0, appErrors.slice(0, 8));
  try { await browser.send('Browser.close'); } catch {}
} catch (e) {
  console.log('TEST RUN FAILED: ' + e.stack);
  report.failed = String(e);
} finally {
  clearInterval(driveTimer);
  await sleep(500);
  try { chrome.kill(); } catch {}
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const bad = report.checks.filter(c => !c.ok).length;
  console.log(`\n${report.checks.length - bad} passed, ${bad} failed` + (report.failed ? ' (run aborted)' : ''));
  process.exit(0);
}
