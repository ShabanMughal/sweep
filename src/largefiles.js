// Find big files the user may no longer need, and move chosen ones to the Recycle Bin.
const path = require('path');
const os = require('os');
const { walk, throttle } = require('./walk');
const fast = require('./fastscan');
const { classify } = require('./importance');

const SKIP_DIRS = new Set(['appdata', 'windows', 'program files', 'program files (x86)', 'programdata',
  'system volume information', '$recycle.bin', '$windows.~bt', '$windows.~ws', 'recovery', 'msocache']);
const SKIP_FILES = new Set(['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log']);

const KINDS = [
  ['Video', /\.(mp4|mkv|avi|mov|wmv|webm|m4v|flv)$/i],
  ['Disk image', /\.(iso|img|vhdx?|vmdk|qcow2|dmg)$/i],
  ['Archive', /\.(zip|rar|7z|tar|gz|tgz|bz2|xz)$/i],
  ['Installer', /\.(exe|msi|msix|appx)$/i],
  ['Audio', /\.(mp3|wav|flac|aac|m4a|ogg)$/i],
  ['Image', /\.(png|jpe?g|psd|tiff?|raw|cr2|nef|heic)$/i],
  ['Document', /\.(pdf|docx?|pptx?|xlsx?)$/i],
];
const kindOf = (n) => (KINDS.find(([, re]) => re.test(n)) || ['Other'])[0];

let allowed = new Set();

function withImportance(p) {
  const i = classify(p, false);
  return i ? { important: [i], level: i.level } : {};
}

async function findLarge({ minMB = 100, roots } = {}, send) {
  const min = Math.max(1, Number(minMB) || 100) * 1024 * 1024;
  const list = roots && roots.length ? roots : [os.homedir()];
  const tick = throttle(send, 200);
  const found = [];
  let scanned = 0;

  const skip = [...SKIP_DIRS, ...SKIP_FILES, 'node_modules'];
  for (const root of list) {
    let seen = 0;
    const res = await fast.large(root, min, skip, (p) => { seen = p.files; tick({ scanned: scanned + p.files, found: found.length, dir: `${p.dirs.toLocaleString()} folders checked` }); }).catch(() => null);
    if (res) {
      scanned += seen;
      for (const f of res) {
        const name = path.basename(f.path);
        found.push({ path: f.path, name, dir: path.dirname(f.path), size: f.size, mtime: f.mtime, kind: kindOf(name), ...withImportance(f.path || f) });
      }
      continue;
    }
    await walk(root, { skipDir: (_full, name) => SKIP_DIRS.has(name.toLowerCase()) || name === 'node_modules' }, (f, st) => {
      scanned++;
      tick({ scanned, found: found.length, dir: path.dirname(f) });
      if (st.size < min) return;
      const name = path.basename(f);
      if (SKIP_FILES.has(name.toLowerCase())) return;
      found.push({ path: f, name, dir: path.dirname(f), size: st.size, mtime: st.mtimeMs, atime: st.atimeMs, kind: kindOf(name), ...withImportance(f.path || f) });
    });
  }
  found.sort((a, b) => b.size - a.size);
  const top = found.slice(0, 1000);
  allowed = new Set(top.map((x) => x.path));
  return { scanned, files: top };
}

async function trash(paths) {
  const { shell } = require('electron');
  const res = { trashed: [], failed: [] };
  for (const p of paths) {
    if (!allowed.has(p)) { res.failed.push({ path: p, error: 'Not in the last scan' }); continue; }
    try { await shell.trashItem(p); res.trashed.push(p); allowed.delete(p); }
    catch (e) { res.failed.push({ path: p, error: e.message }); }
  }
  return res;
}

module.exports = { findLarge, trash };
