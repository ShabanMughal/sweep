// Junk categories: what is scanned, and how it is cleaned.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { walk, throttle } = require('./walk');
const { runPS, runPSJson, isAdmin } = require('./ps');
const fast = require('./fastscan');

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const WIN = process.env.SystemRoot || 'C:\\Windows';
const PD = process.env.ProgramData || 'C:\\ProgramData';
const HOUR = 3600e3;
const DAY = 24 * HOUR;

function subdirs(dir, filter) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.isSymbolicLink() && (!filter || filter(d.name)))
      .map((d) => path.join(dir, d.name));
  } catch { return []; }
}

// Chromium browsers keep one folder per profile; clear only their caches.
function chromium(userData) {
  const profiles = subdirs(userData, (n) => n === 'Default' || /^Profile \d+$/.test(n) || n === 'Guest Profile');
  const t = [];
  for (const p of profiles) for (const s of ['Cache', 'Code Cache', 'GPUCache']) t.push({ dir: path.join(p, s) });
  for (const s of ['ShaderCache', 'GrShaderCache', 'GraphiteDawnCache']) t.push({ dir: path.join(userData, s) });
  return t;
}

const CATEGORIES = [
  {
    id: 'user-temp', group: 'System junk', name: 'Your temporary files',
    desc: 'Leftovers from installers and apps. Files changed in the last 24 hours are kept.',
    minAgeMs: DAY, targets: () => [{ dir: os.tmpdir() }],
  },
  {
    id: 'win-temp', group: 'System junk', name: 'Windows temporary files', admin: true,
    desc: 'Temporary files from Windows and services. Files changed in the last 24 hours are kept.',
    minAgeMs: DAY, targets: () => [{ dir: path.join(WIN, 'Temp') }],
  },
  {
    id: 'update-cache', group: 'System junk', name: 'Windows Update downloads', admin: true,
    desc: 'Update packages that are already installed. Windows downloads them again if needed.',
    minAgeMs: DAY, targets: () => [{ dir: path.join(WIN, 'SoftwareDistribution', 'Download') }],
  },
  {
    id: 'delivery-opt', group: 'System junk', name: 'Delivery Optimization cache', admin: true,
    desc: 'Update pieces Windows shares with other PCs.',
    targets: () => [{ dir: path.join(WIN, 'ServiceProfiles', 'NetworkService', 'AppData', 'Local', 'Microsoft', 'Windows', 'DeliveryOptimization', 'Cache') }],
  },
  {
    id: 'crash', group: 'System junk', name: 'Crash dumps & error reports',
    desc: 'Memory dumps and reports written when apps or Windows crash.',
    targets: () => [
      { dir: path.join(LOCAL, 'CrashDumps') },
      { dir: path.join(LOCAL, 'Microsoft', 'Windows', 'WER') },
      { dir: path.join(PD, 'Microsoft', 'Windows', 'WER') },
      { dir: path.join(WIN, 'Minidump') },
    ],
  },
  {
    id: 'thumbs', group: 'System junk', name: 'Thumbnail & icon cache',
    desc: 'Rebuilt automatically. Files Explorer has open are skipped.',
    targets: () => [{ dir: path.join(LOCAL, 'Microsoft', 'Windows', 'Explorer'), recursive: false, match: /^(thumbcache|iconcache)_.*\.db$/i }],
  },
  {
    id: 'inet', group: 'System junk', name: 'Internet & app web cache',
    desc: 'Web cache used by Windows and older apps.',
    targets: () => [{ dir: path.join(LOCAL, 'Microsoft', 'Windows', 'INetCache') }],
  },
  {
    id: 'logs', group: 'System junk', name: 'Old Windows logs', admin: true,
    desc: 'Servicing and setup logs older than 7 days.',
    minAgeMs: 7 * DAY,
    targets: () => [
      { dir: path.join(WIN, 'Logs', 'CBS'), match: /\.(log|cab)$/i },
      { dir: path.join(WIN, 'Logs', 'DISM'), match: /\.log$/i },
      { dir: path.join(WIN, 'Panther'), match: /\.log$/i, recursive: false },
    ],
  },
  {
    id: 'chrome', group: 'Browsers', name: 'Google Chrome cache',
    desc: 'Close Chrome first for the best result. Logins and history are kept.',
    targets: () => chromium(path.join(LOCAL, 'Google', 'Chrome', 'User Data')),
  },
  {
    id: 'edge', group: 'Browsers', name: 'Microsoft Edge cache',
    desc: 'Close Edge first for the best result. Logins and history are kept.',
    targets: () => chromium(path.join(LOCAL, 'Microsoft', 'Edge', 'User Data')),
  },
  {
    id: 'brave', group: 'Browsers', name: 'Brave cache',
    desc: 'Close Brave first for the best result. Logins and history are kept.',
    targets: () => chromium(path.join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'User Data')),
  },
  {
    id: 'firefox', group: 'Browsers', name: 'Firefox cache',
    desc: 'Close Firefox first for the best result. Logins and history are kept.',
    targets: () => subdirs(path.join(LOCAL, 'Mozilla', 'Firefox', 'Profiles')).map((p) => ({ dir: path.join(p, 'cache2') })),
  },
  {
    id: 'npm', group: 'Developer', name: 'npm cache', selected: false,
    desc: 'Packages npm downloaded before. They are downloaded again when needed.',
    targets: () => [{ dir: path.join(LOCAL, 'npm-cache', '_cacache') }],
  },
  {
    id: 'pip', group: 'Developer', name: 'pip cache', selected: false,
    desc: 'Python packages pip downloaded before.',
    targets: () => [{ dir: path.join(LOCAL, 'pip', 'cache') }],
  },
  {
    id: 'yarn', group: 'Developer', name: 'Yarn cache', selected: false,
    desc: 'Packages Yarn downloaded before.',
    targets: () => [{ dir: path.join(LOCAL, 'Yarn', 'Cache') }],
  },
  {
    id: 'recycle', group: 'Trash', name: 'Recycle Bin', special: 'recycle',
    desc: 'Files you deleted earlier. Emptying it removes them for good.',
  },
];

// ---------- Recycle Bin ----------
let sidCache;
async function recycleDirs() {
  if (!sidCache) sidCache = runPS('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
  const sid = await sidCache;
  const drives = await runPSJson("$out=Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID }");
  return drives.map((d) => path.join(d + '\\', '$Recycle.Bin', sid));
}

// ---------- measuring ----------
// Flatten categories into targets so the native scanner measures them all at once, in parallel.
// Each entry: { cat, t, countOnly } ; countOnly targets give the Recycle Bin item count.
async function plan(cats) {
  const out = [];
  for (const c of cats) {
    if (c.special === 'recycle') {
      for (const d of await recycleDirs().catch(() => [])) {
        out.push({ cat: c, t: { dir: d, match: /^(?!desktop\.ini$)/i } });
        out.push({ cat: c, t: { dir: d, recursive: false, match: /^\$I/ }, countOnly: true });
      }
    } else {
      for (const t of c.targets()) out.push({ cat: c, t: { ...t, minAgeMs: c.minAgeMs } });
    }
  }
  return out;
}

async function measure(entries, onProgress) {
  const fastRes = await fast.sums(entries.map((e) => e.t)).catch(() => null);
  if (fastRes) return fastRes;
  const res = [];
  for (const e of entries) {
    const r = { bytes: 0, files: 0 };
    const w = await walk(e.t.dir, { recursive: e.t.recursive, match: e.t.match, minAgeMs: e.t.minAgeMs }, (_f, st) => {
      r.bytes += st.size; r.files++;
    });
    res.push({ ...r, ...w });
    onProgress(e.cat.name);
  }
  return res;
}

// ---------- Scan ----------
async function scan(send) {
  const started = Date.now();
  const admin = await isAdmin();
  send({ phase: 'scan', index: 0, total: CATEGORIES.length, name: 'every location at once', bytes: 0 });
  const entries = await plan(CATEGORIES);
  const sums = await measure(entries, (name) => send({ phase: 'scan', index: 0, total: CATEGORIES.length, name, bytes: 0 }));

  const byId = new Map(CATEGORIES.map((c) => [c.id, {
    id: c.id, group: c.group, name: c.name, desc: c.desc,
    admin: !!c.admin, selected: c.selected !== false,
    bytes: 0, files: 0, exists: c.special === 'recycle', denied: false,
  }]));
  entries.forEach((e, i) => {
    const r = byId.get(e.cat.id), s = sums[i];
    if (e.countOnly) { r.files += s.files; return; }
    r.bytes += s.bytes;
    if (e.cat.special !== 'recycle') r.files += s.files;
    r.exists ||= s.exists;
    r.denied ||= s.denied;
  });
  return { admin, results: [...byId.values()], seconds: (Date.now() - started) / 1000 };
}

// ---------- Clean ----------
async function removeFile(file) {
  try {
    await fsp.unlink(file);
    return true;
  } catch (e) {
    if (e.code === 'EPERM') {
      try { await fsp.chmod(file, 0o666); await fsp.unlink(file); return true; } catch {}
    }
    return false;
  }
}

// Remove empty folders below root (never root itself), skipping recently created ones.
async function prune(dir, isRoot, minAgeMs) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return false; }
  let empty = true;
  for (const e of entries) {
    if (e.isDirectory() && !e.isSymbolicLink()) {
      if (!(await prune(path.join(dir, e.name), false, minAgeMs))) empty = false;
    } else empty = false;
  }
  if (!empty || isRoot) return false;
  try {
    if (minAgeMs) {
      // creation time: deleting files inside just updated mtime
      const st = await fsp.lstat(dir);
      if (Date.now() - st.birthtimeMs < minAgeMs) return false;
    }
    await fsp.rmdir(dir);
    return true;
  } catch { return false; }
}

// Run fn over items with at most n in flight.
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  }));
}

async function clean(ids, send) {
  const wanted = new Set(ids);
  const tick = throttle(send, 120);
  const cats = CATEGORIES.filter((c) => wanted.has(c.id));
  const summary = { freed: 0, deleted: 0, skipped: 0, perCategory: {} };
  for (const c of cats) summary.perCategory[c.id] = { freed: 0, deleted: 0, skipped: 0 };

  // Recycle Bin is emptied by Windows itself.
  const bin = cats.find((c) => c.special === 'recycle');
  if (bin) {
    tick({ phase: 'clean', index: 0, total: cats.length, name: bin.name, freed: 0 }, true);
    const binPlan = await plan([bin]);
    const before = await measure(binPlan, () => {});
    await runPS('Clear-RecycleBin -Force -ErrorAction SilentlyContinue').catch(() => {});
    const after = await measure(binPlan, () => {});
    const per = summary.perCategory[bin.id];
    binPlan.forEach((e, i) => {
      if (e.countOnly) per.deleted += Math.max(0, before[i].files - after[i].files);
      else per.freed += Math.max(0, before[i].bytes - after[i].bytes);
    });
  }

  const entries = await plan(cats.filter((c) => c !== bin));
  let files = await fast.files(entries.map((e) => e.t)).catch(() => null);
  if (!files) {
    files = [];
    for (let k = 0; k < entries.length; k++) {
      const t = entries[k].t;
      await walk(t.dir, { recursive: t.recursive, match: t.match, minAgeMs: t.minAgeMs }, (f, st) => { files.push({ target: k, size: st.size, path: f }); });
    }
  }

  let freed = 0;
  await pool(files, 32, async (f) => {
    const c = entries[f.target].cat, per = summary.perCategory[c.id];
    if (await removeFile(f.path)) { per.freed += f.size; per.deleted++; freed += f.size; } else per.skipped++;
    tick({ phase: 'clean', index: cats.indexOf(c), total: cats.length, name: c.name, freed });
  });
  for (const e of entries) if (e.t.recursive !== false && !e.t.match) await prune(e.t.dir, true, e.t.minAgeMs);

  for (const per of Object.values(summary.perCategory)) {
    summary.freed += per.freed; summary.deleted += per.deleted; summary.skipped += per.skipped;
  }
  return summary;
}

module.exports = { scan, clean, CATEGORIES };
