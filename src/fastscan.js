// Bridge to the native scanner (native/FastScan.cs). The exe is compiled on first use
// with the C# compiler that ships with Windows; callers fall back to Node walking when
// it is unavailable (getHelper() resolves to null).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const readline = require('readline');

const SRC = path.join(__dirname, '..', 'native', 'FastScan.cs').replace('app.asar', 'app.asar.unpacked');
const WIN = process.env.SystemRoot || 'C:\\Windows';
const CSC = [
  path.join(WIN, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(WIN, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];

let helperPromise;
function getHelper() {
  if (!helperPromise) helperPromise = findOrBuild().catch(() => null);
  return helperPromise;
}

async function findOrBuild() {
  const src = fs.readFileSync(SRC);
  const hash = crypto.createHash('sha1').update(src).digest('hex').slice(0, 10);
  const dir = path.join(process.env.LOCALAPPDATA || require('os').tmpdir(), 'Sweep');
  const exe = path.join(dir, `fastscan-${hash}.exe`);
  if (fs.existsSync(exe)) return exe;
  const csc = CSC.find((p) => fs.existsSync(p));
  if (!csc) return null;
  fs.mkdirSync(dir, { recursive: true });
  await new Promise((resolve, reject) =>
    execFile(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${exe}`, SRC], { windowsHide: true },
      (err, stdout) => (err ? reject(new Error(stdout || err.message)) : resolve())));
  return exe;
}

// Run the helper; calls onLine for each stdout line, onProgress with {files, bytes, dirs}.
function run(exe, args, { input, onLine, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true });
    let errText = '';
    if (signal) signal.onabort = () => p.kill();
    readline.createInterface({ input: p.stdout }).on('line', (l) => onLine && onLine(l));
    readline.createInterface({ input: p.stderr }).on('line', (l) => {
      if (l.startsWith('P\t')) {
        if (onProgress) { const [, files, bytes, dirs] = l.split('\t'); onProgress({ files: +files, bytes: +bytes, dirs: +dirs }); }
      } else errText += l + '\n';
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errText.replace(/^E\t/, '').trim() || `scanner exited with ${code}`))));
    if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  });
}

const targetLine = (t) => [t.dir, t.recursive === false ? 0 : 1, Math.floor((t.minAgeMs || 0) / 1000), t.match ? t.match.source : '*'].join('\t');

/** Totals for many targets at once: [{bytes, files, exists, denied}] in the same order. */
async function sums(targets) {
  const exe = await getHelper();
  if (!exe) return null;
  const out = [];
  await run(exe, ['sums'], {
    input: targets.map(targetLine).join('\n') + '\n',
    onLine: (l) => { const [b, f, e, d] = l.split('\t'); out.push({ bytes: +b, files: +f, exists: e === '1', denied: d === '1' }); },
  });
  return out;
}

/** Every matching file for the targets: [{target, size, path}]. */
async function files(targets) {
  const exe = await getHelper();
  if (!exe) return null;
  const out = [];
  await run(exe, ['files'], {
    input: targets.map(targetLine).join('\n') + '\n',
    onLine: (l) => { const i = l.indexOf('\t'), j = l.indexOf('\t', i + 1); out.push({ target: +l.slice(0, i), size: +l.slice(i + 1, j), path: l.slice(j + 1) }); },
  });
  return out;
}

/** Files of at least minBytes under root, skipping folder/file names in skip. */
async function large(root, minBytes, skip, onProgress) {
  const exe = await getHelper();
  if (!exe) return null;
  const out = [];
  await run(exe, ['large', root, String(minBytes), skip.join(',')], {
    onProgress,
    onLine: (l) => { const i = l.indexOf('\t'), j = l.indexOf('\t', i + 1); out.push({ size: +l.slice(0, i), mtime: +l.slice(i + 1, j), path: l.slice(j + 1) }); },
  });
  return out;
}

/** Folder tree of root as column arrays; index 0 is root. */
async function tree(root, onProgress, signal) {
  const exe = await getHelper();
  if (!exe) return null;
  const t = { parent: [], bytes: [], files: [], flags: [], name: [] };
  await run(exe, ['tree', root], {
    onProgress, signal,
    onLine: (l) => {
      const a = l.split('\t');
      t.parent.push(+a[1]); t.bytes.push(+a[2]); t.files.push(+a[3]); t.flags.push(+a[4]);
      t.name.push(a.length > 6 ? a.slice(5).join('\t') : a[5]);
    },
  });
  return t;
}

module.exports = { getHelper, sums, files, large, tree };
