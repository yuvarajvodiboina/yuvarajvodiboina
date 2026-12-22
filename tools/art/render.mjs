// Films the scenes in art.html with headless Chrome and saves them as WebP pictures for the README.
// usage: node tools/art/render.mjs [still|film] [scene[:m] ...]     (needs Chrome, and img2webp and cwebp from libwebp)
//   still   one picture of each scene, as PNG, to look at while drawing
//   film    the real thing: an animated WebP, and a still for people who prefer less motion
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname, OUT = process.env.OUT || resolve(HERE, '../../assets/show'), FPS = +(process.env.FPS || 25), QUALITY = process.env.Q || '72';
const [mode = 'still', ...pick] = process.argv.slice(2);
const ALL = ['hero', 'hero:m', 'baton', 'baton:m', 'vault', 'nicked', 'tube', 'tube:m', 'ding', 'ding:m', 'shelf', 'shelf:m'];
const jobs = pick.length ? pick : ALL;
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const run = promisify(execFile), sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), 'readme-art-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', '--allow-file-access-from-files', '--no-first-run', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const port = await new Promise(r => { let s = ''; chrome.stderr.on('data', d => { s += d; const m = s.match(/127\.0\.0\.1:(\d+)/); if (m) r(m[1]); }); });

async function film(job) {
  const [scene, m] = job.split(':'), file = scene + (m ? '-phone' : '');
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
  let id = 0; const wait = new Map();
  ws.onmessage = e => { const d = JSON.parse(e.data); wait.get(d.id)?.(d); wait.delete(d.id); };
  const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, d => d.error ? no(new Error(d.error.message)) : ok(d.result)); ws.send(JSON.stringify({ id, method, params })); });
  const js = async x => { const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(job + ': ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; };
  await send('Page.enable'); await send('Page.navigate', { url: `${pathToFileURL(join(HERE, 'art.html'))}?scene=${scene}${m ? '&m=1' : ''}` });
  for (let i = 0; i < 80 && !(await js('!!window.ready')); i++) await sleep(100);
  await js('window.ready');
  const [w, h] = await js('SIZE'); await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const shot = async t => { await js(`seek(${t})`); return Buffer.from((await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: w, height: h, scale: 1 } })).data, 'base64'); };
  const { dur, still, loop } = await js('({ dur: DUR, still: STILL, loop: window.LOOP ?? 0 })');
  if (mode === 'still') { const at = process.env.T ? process.env.T.split(',').map(Number) : [still]; for (const t of at) writeFileSync(join(OUT, `${file}${at.length > 1 ? '-' + t : ''}.png`), await shot(t)); ws.close(); return; }
  const dir = mkdtempSync(join(tmpdir(), `film-${file}-`)), n = Math.round(dur * FPS), names = [];
  if (dur) {
    const count = loop ? n + 1 : n;
    const holds = []; let last = null;                             // a frame the same as the one before only makes that one last longer
    for (let i = 0; i < count; i++) {
      const png = await shot(i / FPS);
      if (last?.equals(png)) { holds[holds.length - 1] += 1000 / FPS; continue; }
      const f = join(dir, `${String(i).padStart(4, '0')}.png`); writeFileSync(f, png); names.push(f); holds.push(1000 / FPS); last = png;
    }
    await run('img2webp', ['-loop', String(loop), '-lossy', '-q', QUALITY, '-m', '2', ...names.flatMap((f, i) => ['-d', String(holds[i]), f]), '-o', join(OUT, `${file}.webp`)]);
  }
  const s = join(dir, 'still.png'); writeFileSync(s, await shot(still));
  execFileSync('cwebp', ['-quiet', '-q', '84', '-m', '6', s, '-o', join(OUT, `${file}${dur ? '-still' : ''}.webp`)]);
  rmSync(dir, { recursive: true }); ws.close();
  console.log(file, `${w}x${h}`, dur ? `${names.length} frames` : 'still', (statSync(join(OUT, `${file}.webp`)).size / 1e6).toFixed(2) + ' MB');
}
try { await Promise.all(jobs.map(film)); } finally { chrome.kill(); await sleep(400); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
