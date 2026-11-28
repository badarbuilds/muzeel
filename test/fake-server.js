'use strict';

// Tiny local stand-in for muse.ai used by the worker e2e test.
//   '/' and '/index.html' -> fake-muse.html
//   '/fake.mp4'           -> a real 1s black mp4 when ffmpeg is available,
//                            otherwise minimal ftyp bytes.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FAKE_MP4_PATH = path.join(os.tmpdir(), 'skillstudio-fake.mp4');

function minimalMp4Bytes() {
  // Just enough of an ISO-BMFF header for a non-empty "video" payload.
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ]);
  return Buffer.concat([ftyp, Buffer.alloc(256, 0)]);
}

function ensureFakeMp4() {
  try {
    if (fs.existsSync(FAKE_MP4_PATH) && fs.statSync(FAKE_MP4_PATH).size > 0) {
      return fs.readFileSync(FAKE_MP4_PATH);
    }
  } catch { /* regenerate below */ }
  const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (probe.status === 0) {
    const gen = spawnSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x568:d=1',
      '-r', '30', '-pix_fmt', 'yuv420p', FAKE_MP4_PATH,
    ], { stdio: 'ignore' });
    if (gen.status === 0 && fs.existsSync(FAKE_MP4_PATH)) {
      return fs.readFileSync(FAKE_MP4_PATH);
    }
  }
  return minimalMp4Bytes();
}

function startFakeServer(port) {
  const html = fs.readFileSync(path.join(__dirname, 'fake-muse.html'), 'utf8');
  const mp4 = ensureFakeMp4();
  // The fake page beacons submit/reply events here; the e2e reads them back
  // (server.events) to prove parallel work really overlapped in time.
  const events = [];
  const server = http.createServer((req, res) => {
    const raw = req.url || '/';
    if (raw.startsWith('/__event')) {
      const q = new URL(raw, 'http://127.0.0.1').searchParams;
      events.push({ t: Date.now(), kind: q.get('kind') || '', type: q.get('type') || '' });
      res.writeHead(204);
      res.end();
      return;
    }
    const url = raw.split('?')[0];
    if (url === '/' || url === '/index.html' || url.startsWith('/chat/') || url.startsWith('/thread/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } else if (url === '/fake.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': mp4.length });
      res.end(mp4);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }
  });
  server.events = events;
  server.listen(port || 0);
  return server;
}

module.exports = { startFakeServer };

if (require.main === module) {
  const server = startFakeServer(process.env.PORT ? Number(process.env.PORT) : 0);
  server.on('listening', () => {
    console.log('fake muse listening on http://127.0.0.1:' + server.address().port);
  });
}
