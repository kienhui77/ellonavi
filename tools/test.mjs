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
  '--disable-quic',   // this PC's network sometimes drops the newer connection type and the map library then fails to load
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
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') report.errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' ') + (f => f ? ' (from ' + f.url.split('/').pop() + ':' + f.lineNumber + ')' : '')(m.params.stackTrace && m.params.stackTrace.callFrames[0]));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') report.errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  await page.send('Runtime.enable'); await page.send('Log.enable'); await page.send('Page.enable');
  await browser.send('Browser.grantPermissions', { origin: new URL(URL0).origin, permissions: ['geolocation', 'videoCapture'] });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
  const { UA0, PLAT0 } = await (async () => { const r = await page.send('Runtime.evaluate', { expression: 'JSON.stringify([navigator.userAgent, navigator.platform])', returnByValue: true }); const [u, p] = JSON.parse(r.result.value); return { UA0: u, PLAT0: p }; })();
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
  // how fast this PC is drawing right now: on battery or when busy the timing checks (camera flip, smooth video) are not reliable
  const fps = await ev(`new Promise(res => { let n = 0; const t0 = performance.now(); const f = () => { n++; performance.now() - t0 < 1500 ? requestAnimationFrame(f) : res(Math.round(n / 1.5)); }; requestAnimationFrame(f); })`);
  console.log('drawing speed', fps, 'pictures a second');
  if (fps < 30) console.log('note: this PC is drawing slowly (' + fps + ' pictures a second; on battery or busy?). Checks that depend on timing may fail for that reason alone.');
  const one = await ev(`({ separate: [...document.scripts].some(s => s.src && s.src.indexOf('https://unpkg.com/') !== 0), guidance: typeof navFrame === 'function' && typeof navTrimInit === 'function' && typeof laneTick === 'function' })`);
  check('the page and its guidance code arrive as one document (a phone cannot keep an old half)', !one.separate && one.guidance, one);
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
      gapM: shown && fix ? dist(shown, fix) : null, locAway: !$('recentre').classList.contains('on'), locGlow: (c => c.animationName === 'locGlow' && c.boxShadow !== 'none')(getComputedStyle($('recentre'))), locShown: !$('recentre').classList.contains('hidden'), camOn, camShown: getComputedStyle($('camPane')).display !== 'none',
      cam: (r => [r.left, r.top, r.width, r.height].map(Math.round))($('camPane').getBoundingClientRect()), mapBox: (r => [r.left, r.top, r.width, r.height].map(Math.round))($('mapPane').getBoundingClientRect()) }; })()`);
  let s = await state(); console.log('state A', JSON.stringify(s));
  check('starts as a full-screen map with the camera off', s.camOn === false && !s.camShown && s.mapBox.join() === '0,0,390,844', { camOn: s.camOn, map: s.mapBox });
  check('the camera is not asked for until it is turned on', await ev('camStream === null'));
  check('position arrives and shows speed', s.fix && /^\d+$/.test(s.speedKmh) && Math.abs(Number(s.speedKmh) - 43) <= 6, { speed: s.speedKmh, note: s.gpsNote });
  check('direction worked out from movement (about 40°)', s.course != null && Math.abs(s.course - 40) < 8, s.course);
  check('map turned so travel direction is up', Math.abs(((s.bearing - 40 + 540) % 360) - 180) < 8, s.bearing);
  const me = await ev(`({ arrow: !!map.getLayer('me-arrow'), dot: !!map.getLayer('me-dot'), r: map.getPaintProperty('me-dot', 'circle-radius'), shown: map.queryRenderedFeatures({ layers: ['me-dot'] }).length })`);
  check('your position on the map is a small dot, not an arrow', !me.arrow && me.dot && me.r <= 7 && me.shown >= 1, me);
  check('the dot sits low on the map, centred', s.meY > 0.62 && s.meY < 0.82 && Math.abs(s.meX - 0.5) < 0.06, { meX: s.meX, meY: s.meY });
  check('trail is being drawn', s.trail >= 4, s.trail);
  const vb = await ev(`(r => ({ left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), text: $('viewBtn').textContent, pitch: Math.round(map.getPitch()), camLeft: Math.round($('camBtn').getBoundingClientRect().left) }))($('viewBtn').getBoundingClientRect())`);
  check('View button is at the top left, clear of the other buttons, showing the 3D view', vb.left < 195 && vb.top < 160 && vb.right < vb.camLeft && vb.text === 'View: 3D' && vb.pitch === 60, vb);
  const views = [];
  for (let i = 0; i < 4; i++) { await click('#viewBtn'); await sleep(900); views.push(await ev(`$('viewBtn').textContent + ' ' + Math.round(map.getPitch())`)); if (i < 3) await shot(['2c-view-far.jpg', '2d-view-flat.jpg', '2e-view-near.jpg'][i]); }
  check('each tap on View changes how steeply the map is seen, and comes back round', views.join(' | ') === 'View: 3D far 70 | View: Flat 0 | View: 3D near 40 | View: 3D 60', views);
  await sleep(600);
  s = await state();
  check('after changing the view the map still follows you, low on the screen', s.follow && s.meY > 0.62 && s.meY < 0.82 && Math.abs(s.meX - 0.5) < 0.06, { meX: s.meX, meY: s.meY });
  const loc = await ev(`(r => ({ right: Math.round(innerWidth - r.right), bottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width), h: Math.round(r.height), text: $('recentre').getAttribute('aria-label'), dot: Math.round($('recentre').querySelector('.dot').getBoundingClientRect().width), recBottom: Math.round(innerHeight - $('recBtn').getBoundingClientRect().bottom), creditRight: Math.round(document.querySelector('.maplibregl-ctrl-attrib').getBoundingClientRect().right), left: Math.round(r.left) }))($('recentre').getBoundingClientRect())`);
  check('"My location" is a small round dot button in the lower right corner, level with Record', s.locShown && loc.right <= 14 && loc.bottom === loc.recBottom && loc.bottom <= 24 && loc.w === loc.h && loc.w <= 42 && loc.dot > 0 && loc.dot <= 16 && /My location/.test(loc.text), loc);
  check('the dot glows while it is in use (map following you)', s.follow && s.locGlow && !s.locAway);
  check('the map credit sits beside the dot, not under it', loc.creditRight <= loc.left, { creditRight: loc.creditRight, dotLeft: loc.left });
  const rb = await ev(`(r => ({ left: Math.round(r.left), bottom: Math.round(innerHeight - r.bottom), w: Math.round(r.width) }))($('recBtn').getBoundingClientRect())`);
  check('Record button sits at the lower left', rb.left <= 14 && rb.bottom >= 10 && rb.bottom <= 40 && rb.w > 50 && rb.left + rb.w < 200, rb);
  await shot('2-map-full-screen.jpg');
  await click('#camBtn'); await sleep(2500);
  s = await state();
  check('Camera button turns the camera on, back camera first', s.camOn && s.camLive && s.vw > 0 && s.facing === 'environment' && s.camLabel === 'Back camera', { vw: s.vw, vh: s.vh, label: s.camLabel });
  check('camera on: it takes the top part of the screen, map below', s.cam[1] === 0 && s.mapBox[1] >= s.cam[3] - 2 && s.cam[2] === 390 && s.cam[3] > 300 && s.cam[3] < 400, { cam: s.cam, map: s.mapBox });
  await shot('2b-camera-on.jpg');
  check('map credit is folded away, clear of the Record button', await ev(`!document.querySelector('.maplibregl-ctrl-attrib').classList.contains('maplibregl-compact-show')`));

  // ---- record ----
  check('warm-up recording has finished and cleaned up', await ev(`warm === null && document.querySelectorAll('canvas').length === 3`));
  await click('#recBtn'); const recT0 = Date.now();
  await sleep(4500);
  const recBtnText = await ev('$("recBtn").textContent');
  check('record button shows a running clock', /Stop 0:0[3-6]/.test(recBtnText), recBtnText);
  await click('#flipBtn'); await sleep(1500);
  s = await state();
  for (let i = 0; i < 16 && !(s.facing === 'user' && s.camLive && s.camLabel === 'Selfie camera'); i++) { await sleep(500); s = await state(); }   // a slow PC takes longer to restart the camera
  check('flip switches to the selfie camera and stays live', s.facing === 'user' && s.camLive && s.camLabel === 'Selfie camera', { facing: s.facing, live: s.camLive, label: s.camLabel });
  await shot('3-recording-flipped.jpg');
  await click('#flipBtn'); await sleep(2500);
  s = await state();
  check('flip back to the back camera', s.facing === 'environment' && s.camLive);
  check('map follows the turn (about 95°)', Math.abs(((s.bearing - 95 + 540) % 360) - 180) < 12, s.bearing);
  await metrics(844, 390); await sleep(3500);
  s = await state();
  check('phone turned sideways: camera left, map right', s.cam[0] === 0 && s.mapBox[0] >= s.cam[2] - 2 && s.cam[3] === 390, { cam: s.cam, map: s.mapBox });
  await shot('4-recording-landscape.jpg');
  await click('#recBtn'); const recSecs = (Date.now() - recT0) / 1000;
  await sleep(3000);
  const rec = await ev(`({ notice: !$('recToast').classList.contains('hidden'), note: $('recNote').textContent, screens: document.querySelectorAll('.cover:not(.hidden)').length, photosBtn: !$('recSave').classList.contains('hidden'), recBtn: $('recBtn').textContent.trim(), covers: (r => r.width * r.height / (innerWidth * innerHeight))($('recToast').getBoundingClientRect()), type: recFile && recFile.type, size: recFile && recFile.blob.size, name: recFile && recFile.name })`);
  console.log('recording', JSON.stringify(rec));
  check('recording finishes and is saved by itself: nothing to answer, only a short notice', rec.size > 200000 && rec.screens === 0 && rec.notice && /saved to Downloads/.test(rec.note) && !rec.photosBtn && rec.covers < 0.12 && /Record/.test(rec.recBtn), rec);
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
  check('video length matches how long it was left recording', Math.abs(frames.dur - recSecs) < 3.5, { video: frames.dur, recordedFor: Math.round(recSecs * 10) / 10 });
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
  check('the notice goes away by itself', await ev(`$('recToast').classList.contains('hidden') && recFile !== null`));
  await ev(`recForget()`); await sleep(300);

  // ---- map handling ----
  await metrics(390, 844); await sleep(1500);
  const mb = (await state()).mapBox, mx = mb[0] + mb[2] / 2, my = mb[1] + mb[3] / 2;
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + i * 12, y: my + i * 6, button: 'left', buttons: 1 }); await sleep(30); }
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 96, y: my + 48, button: 'left', clickCount: 1 });
  await sleep(500);
  s = await state();
  check('dragging the map stops following and the dot stops glowing', s.follow === false && s.locAway === true && !s.locGlow);
  await click('#recentre'); await sleep(1500);
  s = await state();
  check('tapping the dot goes back to you, follows again and glows', s.follow === true && !s.locAway && s.locGlow && Math.abs(s.zoom - 17.5) < 0.4 && s.meY > 0.6 && s.meY < 0.84 && Math.abs(s.meX - 0.5) < 0.08, { meX: s.meX, meY: s.meY });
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
  check('the turn arrows and the board are drawn over the camera picture', a1.white > 600, a1);
  // the band starts under the car, in the middle of the bottom edge of the camera picture
  const bandAt = () => ev(`(() => { const c = $('ar'), y0 = Math.round(c.height * 0.9), d = c.getContext('2d').getImageData(0, y0, c.width, c.height - y0).data; let n = 0, sx = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] >= 40 && d[i + 2] > 200 && d[i] < 215 && d[i + 3] < 200) { n++; sx += (i / 4) % c.width; }
    return { n, x: n ? Math.round(sx / n / c.width * 1000) / 1000 : null, trim: navTrim, big: navBanner && navBanner.big, bottom: navBanner && navBanner.bottom, paneH: $('camPane').clientHeight }; })()`);
  const b1 = await bandAt();
  // arrows lying inside the band, gliding forward
  const glide = () => ev(`(() => { const c = $('ar'), y0 = Math.round(c.height * 0.55), hh = Math.round(c.height * 0.31), d = c.getContext('2d').getImageData(0, y0, c.width, hh).data; let o = '', n = 0, sx = 0;
    for (let i = 0; i < d.length; i += 4) { const w = d[i] > 225 && d[i + 1] > 225 && d[i + 3] > 150; if (w) { n++; sx += (i / 4) % c.width; } if (i % 16 === 0) o += w ? 1 : 0; }
    return { n, x: n ? Math.round(sx / n / c.width * 1000) / 1000 : null, o }; })()`);
  let gl1 = await glide(); await sleep(160); let gl2 = await glide();
  // the arrows come and go through the part that is measured: look at up to four moments and keep the fullest
  for (let i = 0; i < 3 && gl1.n <= 1500; i++) { await sleep(260); const g = await glide(); if (g.n > gl1.n) { gl1 = g; await sleep(160); gl2 = await glide(); } }
  let glMoved = 0; for (let i = 0; i < gl1.o.length; i++) if (gl1.o[i] !== gl2.o[i]) glMoved++;
  check('white arrows lie inside the band on the road and glide forward', gl1.n > 1500 && Math.abs(gl1.x - 0.5) < 0.1 && glMoved > 150, { whitePixels: gl1.n, centre: gl1.x, changedPoints: glMoved });
  check('the band starts under the car: centred at the bottom of the camera picture', b1.n > 300 && Math.abs(b1.x - 0.5) < 0.08, b1);
  const under = await ev(`(() => { const c = $('ar'), k = c.height / $('camPane').clientHeight, y0 = Math.round((navBanner.bottom - 64 - 6 - 2) * k), bandLike = (d, i) => d[i + 3] >= 40 && d[i + 2] > 200 && d[i] < 215 && d[i + 3] < 200;
    // the strip of big arrows: its dark backdrop must be the only thing behind the arrows (no road band, no standing chevrons)
    const top = Math.round((navBanner.bottom - 70) * k), d = c.getContext('2d').getImageData(0, top, c.width, Math.round(66 * k)).data; let band = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40 && d[i + 3] < 100 && d[i + 2] > 150 && d[i] < 120) band++;
    const edge = c.getContext('2d').getImageData(0, 0, Math.round(8 * k), Math.round(navBanner.bottom * k)).data; let side = 0; for (let i = 3; i < edge.length; i += 4) if (edge[i] > 20) side++;
    return { bandLikeBehindStrip: band, drawnBesideTheBoard: side }; })()`);
  check('nothing drawn on the road shows beside or behind the board and its arrows', under.drawnBesideTheBoard === 0, under);
  // no arrows stand over the road at the turn any more: between the board and the far end of the band nothing is drawn
  const clear = await ev(`(() => { const c = $('ar'), k = c.height / $('camPane').clientHeight, y0 = Math.round((navBanner.bottom + 34) * k), d = c.getContext('2d').getImageData(0, y0, c.width, c.height - y0).data; let bandTop = -1, drawn = 0;
    for (let y = 0; y < c.height - y0 && bandTop < 0; y++) { let n = 0; for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i + 3] >= 40 && d[i + 2] > 200 && d[i] < 215 && d[i + 3] < 200) n++; } if (n > 3) bandTop = y; }
    const end = bandTop - Math.round(14 * k); for (let y = 0; y < end; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 40) drawn++;
    return { rowsChecked: Math.max(0, end), drawn, turnAhead: !!(navBanner && navBanner.big) }; })()`);
  check('no arrows stand over the road at the turn: the view between the board and the road band is clear', clear.turnAhead && clear.rowsChecked > 10 && clear.drawn === 0, clear);
  check('camera on: the arrows and the slim board take up less than a third of the picture, at its top', b1.big && b1.bottom < b1.paneH * 0.33, { bottom: b1.bottom, paneHeight: b1.paneH });
  // dragging the camera picture moves the band (to allow for how the phone sits in its holder)
  const cp = await ev(`(r => ({ x: r.left + r.width / 2, y: r.top + r.height * 0.85 }))($('camPane').getBoundingClientRect())`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cp.x, y: cp.y, button: 'left', clickCount: 1 });
  for (let k = 1; k <= 6; k++) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cp.x + k * 10, y: cp.y, button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cp.x + 60, y: cp.y, button: 'left', clickCount: 1 });
  await sleep(400);
  const b2 = await bandAt(), kept = await ev(`localStorage.getItem('navcam-trim')`);
  check('dragging the camera picture moves the band sideways, and that is remembered', b2.trim.set && b2.trim.yaw < -0.05 && b2.x > b1.x + 0.05 && !!kept, { before: b1.x, after: b2.x, trim: b2.trim, kept, laneLock: await ev('lane.conf') });
  check('the lane finder does not mistake other shapes in the camera picture for lane lines', (await ev('lane.conf')) === 0, await ev('({ conf: lane.conf, looks: lane.looks })'));
  await ev(`navTrimReset()`); await sleep(300);

  // ---- lane tracking: a drawn road takes the place of the camera picture ----
  // The road is drawn with the camera tilted by P and the road running D to the right of straight ahead,
  // with the lines of the car's lane XL and XR metres to its right, plus the outer lines of the next lanes.
  drive.mode = 'hold'; await sleep(700);
  let PH = 0, CLUT = false;   // PH: how far the dashes are moved toward the car, in metres. CLUT: a caption, a signboard and posts in the picture too
  const scene = (P, D, XL, XR, lines) => ev(`(() => { const vw = video.videoWidth, vh = video.videoHeight, c = window.__road || (window.__road = document.createElement('canvas')); c.width = vw; c.height = vh;
    const x = c.getContext('2d'), f = CAM_FOCAL * Math.max(vw, vh), sp = Math.sin(${P}), cp = Math.cos(${P}), sd = Math.sin(${D}), cd = Math.cos(${D});
    const pr = (X, Z) => { const Xc = X * cd + Z * sd, Zc = -X * sd + Z * cd, zc = Zc * cp - CAM_HEIGHT * sp; return zc < 0.8 ? null : [vw / 2 + f * Xc / zc, vh / 2 + f * (CAM_HEIGHT * cp + Zc * sp) / zc]; };
    x.fillStyle = '#a9bccd'; x.fillRect(0, 0, vw, vh); x.fillStyle = '#66696c'; x.fillRect(0, vh / 2 + f * Math.tan(${P}), vw, vh);
    const quad = (X, Za, Zb) => { Za = Math.max(Za, 1.5); if (Zb <= Za) return; const p = [pr(X - 0.08, Za), pr(X + 0.08, Za), pr(X + 0.08, Zb), pr(X - 0.08, Zb)]; if (p.some(q => !q)) return; x.beginPath(); p.forEach((q, i) => i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1])); x.closePath(); x.fill(); };
    x.fillStyle = '#f2f2ee';
    if (${lines}) { for (let Z = 2.5 - ${PH}; Z < 90; Z += 9) { quad(${XL}, Z, Z + 4); quad(${XR}, Z, Z + 4); } for (let Z = 2.5; Z < 90; Z += 2) { quad(${XL} - 3.4, Z, Z + 2.05); quad(${XR} + 3.4, Z, Z + 2.05); } }
    if (${CLUT}) { const hor = vh / 2 + f * Math.tan(${P}), u = vw / 960;   // things that are not lane lines: writing above the road, a signboard, posts, a bright kerb stone
      x.fillStyle = 'rgba(28,48,70,.8)'; x.font = '700 ' + Math.round(24 * u) + 'px system-ui, Segoe UI, sans-serif'; x.textAlign = 'left'; x.textBaseline = 'alphabetic'; x.fillText('Drawn test road', 100 * u, hor - 26 * u);
      x.fillStyle = '#f4f4f0'; x.fillRect(640 * u, hor - 120 * u, 150 * u, 46 * u); x.fillStyle = '#20324a'; x.font = '700 ' + Math.round(20 * u) + 'px system-ui, Segoe UI, sans-serif'; x.fillText('KUALA LUMPUR', 646 * u, hor - 90 * u);
      x.strokeStyle = '#f4f4f0'; x.lineWidth = 5 * u; x.beginPath(); x.moveTo(715 * u, hor - 74 * u); x.lineTo(700 * u, hor + 20 * u); x.moveTo(250 * u, hor - 150 * u); x.lineTo(262 * u, hor + 12 * u); x.moveTo(150 * u, hor + 60 * u); x.lineTo(205 * u, hor + 96 * u); x.stroke(); }
    // shown in place of the camera picture too, so the test pictures show what the app was looking at
    if (!c.parentNode) { c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1'; $('camPane').insertBefore(c, $('ar')); }
    laneTestSrc = c; return true; })()`);
  const laneNow = () => ev(`({ conf: lane.conf, pitch: lane.pitch, yaw: lane.yaw, xl: lane.xl, xr: lane.xr, both: lane.both, looks: lane.looks })`);
  // where the band is on one row of the camera picture, and where the two lane lines should be on that row
  const bandRow = (P, D, XL, XR) => ev(`(() => { const c = $('ar'), pane = $('camPane'), cw = pane.clientWidth, ch = pane.clientHeight, k = c.width / cw, f = camF(cw, ch), yRow = Math.round(ch * 0.8);
    const d = c.getContext('2d').getImageData(0, Math.round(yRow * k), c.width, 1).data; let a = null, b = null; for (let i = 0; i < c.width; i++) { const j = i * 4; if (d[j + 3] >= 40 && d[j + 2] > 180 && d[j] < 225) { if (a == null) a = i; b = i; } }
    const sp = Math.sin(${P}), cp = Math.cos(${P}), sd = Math.sin(${D}), cd = Math.cos(${D});
    const lineX = X => { let best = null; for (let Z = 1.5; Z < 60; Z += 0.02) { const Xc = X * cd + Z * sd, Zc = -X * sd + Z * cd, zc = Zc * cp - CAM_HEIGHT * sp; if (zc < 0.8) continue; const y = ch / 2 + f * (CAM_HEIGHT * cp + Zc * sp) / zc; if (!best || Math.abs(y - yRow) < best[0]) best = [Math.abs(y - yRow), cw / 2 + f * Xc / zc]; } return best ? best[1] : null; };
    return { bandFrom: a == null ? null : a / k, bandTo: b == null ? null : b / k, lineL: lineX(${XL}), lineR: lineX(${XR}), width: cw }; })()`);
  // every row of the camera picture: how much of what is drawn on the road lies outside the two lane lines
  const outside = (P, D, XL, XR) => ev(`(() => { const c = $('ar'), pane = $('camPane'), cw = pane.clientWidth, ch = pane.clientHeight, k = c.width / cw, f = camF(cw, ch);
    const sp = Math.sin(${P}), cp = Math.cos(${P}), sd = Math.sin(${D}), cd = Math.cos(${D}), horizon = ch / 2 + f * Math.tan(${P});
    // where a line X metres to the right crosses each row
    const rows = X => { const o = new Array(ch).fill(null); for (let Z = 1.2; Z < 400; Z *= 1.002) { const Xc = X * cd + Z * sd, Zc = -X * sd + Z * cd, zc = Zc * cp - CAM_HEIGHT * sp; if (zc < 0.8) continue; const yy = Math.round(ch / 2 + f * (CAM_HEIGHT * cp + Zc * sp) / zc); if (yy >= 0 && yy < ch) o[yy] = cw / 2 + f * Xc / zc; } return o; };
    const Lx = rows(${XL}), Rx = rows(${XR}), y0 = Math.round(navBanner.bottom + 34), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let inside = 0, out = 0, above = 0;
    for (let py = Math.round(y0 * k); py < c.height; py++) { const yy = Math.floor(py / k), l = Lx[yy], r = Rx[yy];
      for (let px = 0; px < c.width; px++) { if (d[(py * c.width + px) * 4 + 3] < 60) continue; const xx = px / k;
        if (l == null || r == null) { if (yy < horizon - 4) above++; } else if (xx < l - 3 || xx > r + 3) out++; else inside++; } }
    return { inside, outsideTheLines: out, aboveTheRoad: above, turn: navBanner.title, bandEnds: navBanner.sub }; })()`);
  const between = r => r.bandFrom != null && r.bandFrom >= r.lineL - 3 && r.bandTo <= r.lineR + 3 && (r.bandTo - r.bandFrom) >= (r.lineR - r.lineL) * 0.6;
  const round3 = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
  let P = 0.05, D = 0.04, XL = -1.9, XR = 1.4;
  await scene(P, D, XL, XR, true); await sleep(2200);
  let ln = await laneNow(), br = await bandRow(P, D, XL, XR);
  await shot('9d-lane-tracked.jpg');
  check('lane lines are found in the camera picture: tilt, road direction and both lines', ln.conf >= 0.9 && ln.both && Math.abs(ln.pitch - P) < 0.02 && Math.abs(ln.yaw - D) < 0.02 && Math.abs(ln.xl - XL) < 0.25 && Math.abs(ln.xr - XR) < 0.25, { found: round3(ln), drawn: { pitch: P, yaw: D, xl: XL, xr: XR } });
  check('the band is laid between the two lane lines', between(br), round3(br));
  let os = await outside(P, D, XL, XR);
  check('nothing is drawn on the road outside the two lane lines, turn ahead or not (at most a one-in-a-thousand fringe)', os.inside > 3000 && os.outsideTheLines <= os.inside / 1000 && os.aboveTheRoad <= 30, os);
  // the car drifts in its lane and the road swings: the band must follow without letting go
  let low = 1;
  for (let i = 1; i <= 12; i++) { D -= 0.006; XL += 0.05; XR += 0.05; P += 0.002; await scene(P, D, XL, XR, true); await sleep(160); low = Math.min(low, (await laneNow()).conf); }
  await sleep(900);
  ln = await laneNow(); br = await bandRow(P, D, XL, XR);
  await shot('9d2-lane-after-drift.jpg');
  os = await outside(P, D, XL, XR);
  check('still nothing outside the lane lines after the car has drifted', os.inside > 3000 && os.outsideTheLines <= os.inside / 1000 && os.aboveTheRoad <= 30, os);
  check('it keeps following as the car drifts in the lane and the road swings', low >= 0.8 && ln.conf >= 0.9 && Math.abs(ln.pitch - P) < 0.02 && Math.abs(ln.yaw - D) < 0.02 && Math.abs(ln.xl - XL) < 0.25 && Math.abs(ln.xr - XR) < 0.25 && between(br), { lowestConfidence: low, found: round3(ln), drawn: round3({ pitch: P, yaw: D, xl: XL, xr: XR }), band: round3(br) });
  // ---- the fault found on 19 Dec 2026: standing still, with the dashes at a certain place, a single close dash
  //      and a caption above the road were taken for a lane line, and the wrong lines were then kept for good ----
  const judge = (ln, P, D, XL, XR) => !(ln.conf > 0) ? 'none' : Math.abs(ln.pitch - P) < 0.025 && Math.abs(ln.yaw - D) < 0.03 && Math.abs(ln.xl - XL) < 0.3 && Math.abs(ln.xr - XR) < 0.3 ? 'right' : 'wrong';
  P = 0.05; D = 0; XL = -1.75; XR = 1.75; CLUT = true;
  const still = { right: 0, none: 0, wrong: 0, wrongAt: [] };
  for (PH = 0; PH < 9; PH += 1) { await scene(P, D, XL, XR, true); await ev('laneReset(); 0'); await sleep(1500); const v = judge(await laneNow(), P, D, XL, XR); still[v]++; if (v === 'wrong') { still.wrongAt.push(PH); await shot('9d3-lane-wrong-' + PH + '.jpg'); } }
  check('standing still at nine places along the dashes, with writing, a signboard and posts in the picture: never the wrong lines, and the right ones at least four times (a first sighting needs two dashes in view)', still.wrong === 0 && still.right >= 4, still);
  PH = 2.5; await scene(P, D, XL, XR, true); await ev('laneReset(); 0'); await sleep(1500);
  ln = await laneNow(); br = await bandRow(P, D, XL, XR); os = await outside(P, D, XL, XR);
  await shot('9d4-lane-standing-still.jpg');
  check('the picture that went wrong in the demo (standing still, a dash right under the car): right lines, band between them, nothing outside', judge(ln, P, D, XL, XR) === 'right' && ln.conf >= 0.9 && between(br) && os.inside > 3000 && os.outsideTheLines <= os.inside / 1000 && os.aboveTheRoad <= 30, { found: round3(ln), band: round3(br), drawn: os });
  // pushed into that wrong state on purpose: it must notice and let go by itself
  await ev('lane.vx = lane.W * 74 / 256; lane.vy = lane.H * 66 / 192; lane.mL = -0.41; lane.mR = 1.38; lane.conf = 1; lane.miss = 0; 0');
  let healed = null; const h0 = Date.now();
  for (let i = 0; i < 40 && healed == null; i++) { await sleep(250); if (judge(await laneNow(), P, D, XL, XR) !== 'wrong') healed = (Date.now() - h0) / 1000; }
  await sleep(1500); ln = await laneNow();
  check('put into the wrong state seen in the demo, it lets go by itself within ten seconds and finds the right lines again', healed != null && judge(ln, P, D, XL, XR) === 'right', { secondsToLetGo: healed, found: round3(ln) });
  // driving: the dashes slide toward the car while it drifts in its lane; looked at twenty times
  const drv = { right: 0, none: 0, wrong: 0 };
  for (let i = 0; i < 20; i++) { PH = (PH + 2.3) % 9; XL = -1.75 + 0.4 * Math.sin(i / 3); XR = XL + 3.5; D = 0.03 * Math.sin(i / 4); await scene(P, D, XL, XR, true); await sleep(200); drv[judge(await laneNow(), P, D, XL, XR)]++; }
  await shot('9d5-lane-driving.jpg');
  check('driving with the dashes sliding by and the car drifting: never the wrong lines, the right ones at least 17 looks in 20', drv.wrong === 0 && drv.right >= 17, drv);
  PH = 2.5; CLUT = false;   // back to the plain road for the checks that follow
  // no paint on the road: it must let go and fall back to placing the band from GPS, not invent lines
  await scene(P, D, XL, XR, false); for (let i = 0; i < 40; i++) { await sleep(250); if ((await laneNow()).conf === 0) break; } await sleep(600);
  ln = await laneNow(); const b3 = await bandAt();
  await shot('9e-lane-no-lines.jpg');
  check('with no lines on the road it lets go and the band is still drawn from GPS', ln.conf === 0 && b3.n > 300, { confidence: ln.conf, band: b3.n, centre: b3.x });
  await ev(`laneTestSrc = null; window.__road.remove(); 0`); drive.mode = 'route'; await sleep(400);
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
  await ev(`recForget()`); await sleep(300);

  // ---- camera off again: the full-screen map carries the banner, the arrival time and the chevrons ----
  await click('#camBtn'); await sleep(1500);
  s = await state();
  const arOff = await ar();
  check('Camera button turns the camera off again: full-screen map, camera released', !s.camOn && !s.camShown && s.mapBox.join() === '0,0,390,844' && await ev('camStream === null') && arOff.any === 0, { map: s.mapBox, left: arOff.any });
  const mapAr = () => ev(`(() => { const c = $('mapAr'), k = c.width / $('mapPane').clientWidth, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, top = Math.round(90 * k); let blue = 0, dark = 0, low = 0, any = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i + 3] < 40) continue; any++;
      if (y < top) { if (d[i + 2] > 170 && d[i] < 90 && d[i + 3] > 120) blue++; else if (d[i] < 40 && d[i + 2] < 50 && d[i + 3] > 100) dark++; }
      else if (d[i] > 215 && d[i + 1] > 225 && d[i + 2] > 235) low++; }
    return { w: c.width, h: c.height, any, blue, dark, low, banner: navBanner, shifted: $('mapPane').classList.contains('banner'), speedTop: Math.round($('speed').getBoundingClientRect().top) }; })()`);
  // drive on to the next left or right turn, noting from how far away the reminder is on
  let early = 0, missed = null, far = null, near = null, turnAt = null;
  for (let i = 0; i < 720; i++) {
    await sleep(250);
    const b = await ev(`(() => { const b = navBanner, m = nav && navNextMan(nav.live ? nav.live.along : nav.along, 8); return b && m ? { at: Math.round(m.at), ahead: Math.round(b.ahead), remind: b.remind, arrows: b.arrows, side: m.side, type: m.type, lim: Math.round(navRemindDist()), eta: b.eta, left: b.left, title: b.title } : null; })()`);
    if (!b) continue;
    if (!b.remind && b.ahead > b.lim + 20 && !far) far = { ...b, shot: await mapAr() };
    if (b.remind !== (b.ahead <= b.lim) && Math.abs(b.ahead - b.lim) > 25) missed = b;
    if (b.side === 'straight' || b.type === 'arrive') continue;
    if (b.at !== turnAt) { turnAt = b.at; early = 0; }   // a new turn: start measuring again
    if (b.remind && b.arrows) early = Math.max(early, b.ahead);
    // stop at a turn that was far enough away to show the reminder coming on (or the best there is)
    if (b.ahead < 110 && b.ahead > 45 && (early >= 200 || i > 560)) { near = b; break; }
  }
  console.log('reminder', JSON.stringify({ early, missed, far: far && { ahead: far.ahead, lim: far.lim, dark: far.shot.dark, blue: far.shot.blue }, near }));
  const m1 = await mapAr(); console.log('over the map', JSON.stringify(m1));
  await shot('9b-map-guidance.jpg');
  check('the turn reminder starts early: blue banner with chevrons well before the turn', near && early >= 200 && !missed, { firstSeenMetresBefore: early, startsAt: near && near.lim, missed });
  check('far from a turn the banner is plain (dark), near a turn it is blue', (!far || (far.shot.dark > 20000 && far.shot.blue < 15000)) && m1.blue > 20000, { far: far && { dark: far.shot.dark, blue: far.shot.blue }, nearBlue: m1.blue });
  check('arrival time is shown with the distance and time left', near && /^\d{1,2}:\d{2}/.test(near.eta) && /(km|m) . \d+ (min|h)/.test(near.left), near && { arrive: near.eta, left: near.left });
  check('camera off: the turn arrows are at the very top, the slim board under them, and the map buttons below both', m1.shifted && m1.banner && m1.banner.big && m1.banner.stripY <= 12 && m1.banner.bottom > 80 && m1.banner.bottom < 125 && m1.speedTop >= m1.banner.bottom, { shifted: m1.shifted, arrowsBottom: m1.banner && m1.banner.bottom, speedTop: m1.speedTop });
  const strip = () => ev(`(() => { const c = $('mapAr'), k = c.width / $('mapPane').clientWidth, y0 = Math.round(navBanner.stripY * k), d = c.getContext('2d').getImageData(0, y0, c.width, Math.round(navBanner.stripH * k)).data, o = []; for (let i = 0; i < d.length; i += 16) o.push(d[i] > 200 && d[i + 3] > 200 ? 1 : 0); return o.join(''); })()`);
  // three snapshots at uneven moments: the arrows run in a repeating pattern, and two snapshots exactly one
  // repeat apart look the same (that made this check fail once on 19 Dec 2026 with nothing wrong)
  const s1 = await strip(); await sleep(170); const s2 = await strip(); await sleep(95); const s3 = await strip();
  let moved = 0, moved3 = 0, lit = 0; for (let i = 0; i < s1.length; i++) { if (s1[i] === '1') lit++; if (s1[i] !== s2[i]) moved++; if (s2[i] !== s3[i]) moved3++; }
  moved = Math.max(moved, moved3);
  check('the turn arrows at the top are moving', lit > 400 && moved > 150, { brightPoints: lit, changedPoints: moved });
  check('a row of arrows lies on the map at the next turn', m1.low > 250, { whitePixels: m1.low });
  // record with the camera off: the video is the full-screen map with the banner
  await click('#recBtn'); await sleep(5000);
  const dlBefore = fs.readdirSync(DL).length;
  await page.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', platform: 'iPhone' });
  await click('#recBtn'); await sleep(3000);
  const ios = await ev(`({ seenAs: [recIos(), recIosSafari()], notice: !$('recToast').classList.contains('hidden'), note: $('recNote').textContent, photosBtn: !$('recSave').classList.contains('hidden'), screens: document.querySelectorAll('.cover:not(.hidden)').length })`);
  await sleep(6000);
  ios.stays = await ev(`!$('recToast').classList.contains('hidden')`);
  ios.files = fs.readdirSync(DL).filter(f => !f.endsWith('.crdownload')).length - dlBefore;
  await shot('9c-saved-notice-iphone.jpg');
  await page.send('Emulation.setUserAgentOverride', { userAgent: UA0, platform: PLAT0 });
  check('pretending to be an iPhone (Safari): the video is downloaded by itself, and the notice stays with a Save to Photos button', ios.seenAs[0] && ios.seenAs[1] && ios.notice && ios.stays && ios.photosBtn && ios.screens === 0 && ios.files === 1 && /Files/.test(ios.note), ios);
  const g2 = await ev(`(async () => {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = recFile.url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('video will not load')); });
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d', { willReadFrequently: true });
    const grab = async at => { v.currentTime = at; await Promise.race([new Promise(r => { v.onseeked = r; }), new Promise(r => setTimeout(r, 4000))]); for (let i = 0; i < 30 && v.readyState < 2; i++) await new Promise(r => setTimeout(r, 200)); x.drawImage(v, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };   // waits until the picture at that moment has really been read
    const a = await grab(1.2), ready = v.readyState, img = c.toDataURL('image/jpeg', 0.8); let blue = 0, sum = 0, sq = 0, n = 0;
    const topRows = Math.floor(c.height * 0.12);
    for (let i = 0; i < topRows * c.width * 4; i += 4) if (a[i + 2] > 140 && a[i + 2] - a[i] > 55) blue++;
    for (let i = Math.floor(c.height * 0.3) * c.width * 4; i < a.length; i += 64) { const l = (a[i] + a[i + 1] + a[i + 2]) / 3; sum += l; sq += l * l; n++; }
    const b = await grab(3.6); let diff = 0, k = 0; for (let i = 0; i < a.length; i += 64) { diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); k += 3; }
    return { w: c.width, h: c.height, dur: v.duration, ready, blue, sd: Math.round(Math.sqrt(sq / n - (sum / n) ** 2)), change: Math.round(diff / k * 10) / 10, img }; })()`);
  fs.writeFileSync(path.join(OUT, 'frame-map-only.jpg'), Buffer.from(g2.img.split(',')[1], 'base64')); delete g2.img;
  console.log('map-only recording', JSON.stringify(g2));
  check('recording with the camera off films the full-screen map with the banner', g2.w === 720 && g2.h === 1280 && g2.dur > 3.5 && g2.blue > 12000 && g2.sd > 8 && g2.change > 2, g2);
  await ev(`recForget()`); await sleep(300);

  // leave the route: a new one must be worked out by itself
  const before = await ev('({ n: navRequests, at: nav.reqAt })');
  drive.side = 160; let again = null;
  for (let i = 0; i < 100; i++) { await sleep(250); again = await ev('({ n: navRequests, at: nav.reqAt, off: Math.round(nav.off), busy: navBusy })'); if (again.n > before.n && !again.busy && again.at !== before.at) break; }
  check('leaving the route works out a new route by itself', again.n > before.n && again.at !== before.at && again.off < 40, { before: before.n, after: again.n, off: again.off });

  // arrive: park beside the destination
  drive.mode = 'hold'; const end = await ev('nav.pts[nav.pts.length - 1]'); lat = end.lat; lng = end.lng; await setGeo(); await sleep(2500);
  let m2 = await mapAr();
  check('reaching the destination says so', await ev('nav && nav.arrived') === true && m2.banner && m2.banner.title === 'You have arrived' && m2.dark > 20000, { title: m2.banner && m2.banner.title, dark: m2.dark });
  await shot('11-arrived.jpg');
  await click('#destBtn'); await sleep(600);
  a1 = await ar(); m2 = await mapAr(); a1.any += m2.any;
  check('End route clears the band, the arrow and the banner', !m2.shifted && await ev(`nav === null && map.getSource('route').serialize().data.features.length === 0 && $('destBtn').textContent === '🔍 Where to?'`) && a1.any === 0, a1);
  await click('#destBtn'); await sleep(500);
  check('the place is remembered under Recent places', /Recent/.test(await ev(`$('destNote').textContent`)) && await ev(`document.querySelectorAll('#destList .dest').length`) === 1);
  await click('#destCancel');

  // Camera refused: the page must say so plainly, not show a black box.
  await ev(`navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })); 0`); await click('#camBtn'); await sleep(800); await ev(`$('camMsgText').textContent`).then(t => check('a blocked camera is explained on screen', /blocked/.test(t), t));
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
