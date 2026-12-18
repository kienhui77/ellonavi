// Nav Cam: a tiny web server that only hands out the files in public/.
// No dependencies. The app itself runs entirely in the phone's browser;
// nothing (no video, no position) is sent to or stored on this server.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3300;
const ROOT = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// The page and its own script files (lane.js, nav.js) go out as ONE document. The hosting company hands out
// the files in public/ by itself and tells phones to keep them for a week, so a script loaded on its own
// stayed old on the phone after an update while the page was new. The page itself is never kept, so now
// nothing can be stale.
const INDEX = path.join(ROOT, 'index.html');
function readFile(file, cb) {
  if (file !== INDEX) return fs.readFile(file, cb);
  fs.readFile(INDEX, 'utf8', (err, html) => {
    if (err) return cb(err);
    cb(null, Buffer.from(html.replace(/<script src="([\w-]+\.js)"><\/script>/g, (tag, name) => {
      try { return '<script>\n' + fs.readFileSync(path.join(ROOT, name), 'utf8') + '\n</script>'; } catch { return tag; }
    })));
  });
}

http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(404); res.end('Not found'); return; }
  readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}).listen(PORT, () => console.log('Nav Cam is running at http://localhost:' + PORT));
