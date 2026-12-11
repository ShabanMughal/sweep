// Space Lens: scan a drive or folder into a size tree, browse it, delete from it.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const fast = require('./fastscan');
const { walk } = require('./walk');
const imp = require('./importance');

let T = null;          // { parent, bytes, files, flags, name, children, deleted, contains }
let scanAbort = null;

// ---------- protection ----------
const HOME = os.homedir();
const WIN = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
const SD = (process.env.SystemDrive || 'C:') + '\\';
const BLOCK_EXACT = new Set([
  ...['Program Files', 'Program Files (x86)', 'ProgramData', 'Users', 'Users\\Public', 'Users\\Default',
    'Recovery', 'Boot', 'EFI', 'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'DumpStack.log.tmp'].map((s) => norm(SD + s)),
  ...['', 'AppData', 'AppData\\Local', 'AppData\\Roaming', 'AppData\\LocalLow', 'Desktop', 'Documents', 'Downloads',
    'Pictures', 'Music', 'Videos', 'OneDrive', 'Favorites', 'Contacts', 'Links', 'Saved Games', 'Searches']
    .map((s) => norm(path.join(HOME, s))),
]);

function protection(p) {
  const n = norm(p);
  if (/^[a-z]:$/.test(n)) return { blocked: 'This is a whole drive.' };
  if (n === WIN || n.startsWith(WIN + '\\')) return { blocked: 'Windows system files cannot be deleted here.' };
  if (BLOCK_EXACT.has(n)) return { blocked: 'This is a system or profile folder. Delete what is inside it instead.' };
  if (/\\(system volume information|\$recycle\.bin|\$windows\.~bt|\$winreagent)(\\|$)/.test(n)) return { blocked: 'Windows manages this folder.' };
  return {};
}

// Warnings for important items: { important: [{level,label,reason}], level }
function importance(full, isDir, contains) {
  const list = [imp.classify(full, isDir), imp.containsNote(contains, full)].filter(Boolean);
  if (!list.length) return {};
  list.sort((a, b) => (b.level === 'danger') - (a.level === 'danger')); // most serious reason first
  const top = list.reduce(imp.worst);
  return { important: list, level: top.level };
}

// ---------- scan ----------
function buildChildren(t) {
  t.children = t.name.map(() => null);
  for (let i = 1; i < t.parent.length; i++) {
    const p = t.parent[i];
    (t.children[p] ||= []).push(i);
  }
  t.deleted = new Uint8Array(t.parent.length);
  // Count important marker folders (.git, .ssh, browser profiles...) inside every folder above them.
  t.contains = new Map();
  for (let i = 1; i < t.parent.length; i++) {
    const kind = imp.markerKind(fullPath(i, t), t.name[i]);
    if (!kind) continue;
    for (let a = t.parent[i]; a >= 0; a = t.parent[a]) {
      let c = t.contains.get(a);
      if (!c) t.contains.set(a, (c = {}));
      c[kind] = (c[kind] || 0) + 1;
    }
  }
  return t;
}

// Fallback when the native scanner is unavailable (much slower).
async function nodeTree(root, onProgress) {
  const t = { parent: [-1], bytes: [0], files: [0], flags: [0], name: [root] };
  const ids = new Map([[norm(root), 0]]);
  let files = 0, bytes = 0;
  const idOf = (dir) => {
    const k = norm(dir);
    if (ids.has(k)) return ids.get(k);
    const parent = idOf(path.dirname(dir));
    const id = t.parent.length;
    t.parent.push(parent); t.bytes.push(0); t.files.push(0); t.flags.push(0); t.name.push(path.basename(dir));
    ids.set(k, id);
    return id;
  };
  await walk(root, {}, (f, st) => {
    const id = idOf(path.dirname(f));
    t.bytes[id] += st.size; t.files[id]++;
    files++; bytes += st.size;
    if (files % 2000 === 0) onProgress({ files, bytes, dirs: t.parent.length });
  });
  for (let i = t.parent.length - 1; i > 0; i--) { t.bytes[t.parent[i]] += t.bytes[i]; t.files[t.parent[i]] += t.files[i]; }
  return t;
}

async function scan(root, send) {
  if (scanAbort) scanAbort.abort();
  const ac = new AbortController();
  scanAbort = ac;
  const started = Date.now();
  const onProgress = (p) => send({ ...p, elapsed: Date.now() - started });
  let t = await fast.tree(root, onProgress, ac.signal).catch((e) => { if (ac.signal.aborted) throw new Error('Scan cancelled'); throw e; });
  if (!t) t = await nodeTree(root, onProgress);
  if (ac.signal.aborted) throw new Error('Scan cancelled');
  scanAbort = null;
  T = buildChildren(t);
  let denied = 0;
  for (const f of T.flags) if (f & 1) denied++;
  return { root, bytes: T.bytes[0], files: T.files[0], folders: T.parent.length, denied, seconds: (Date.now() - started) / 1000 };
}

function cancel() { if (scanAbort) scanAbort.abort(); }

// ---------- browse ----------
function fullPath(id, t = T) {
  const parts = [];
  for (let i = id; i > 0; i = t.parent[i]) parts.push(t.name[i]);
  parts.push(t.name[0]);
  return path.join(...parts.reverse());
}

const MAX_FILES = 300;

async function view(id) {
  if (!T || !(id >= 0 && id < T.parent.length) || T.deleted[id]) throw new Error('Folder not found. Scan again.');
  const dir = fullPath(id);
  const crumbs = [];
  for (let i = id; i >= 0; i = T.parent[i]) crumbs.unshift({ id: i, name: i === 0 ? T.name[0] : T.name[i] });

  const items = [];
  let childBytes = 0, childFiles = 0;
  for (const c of T.children[id] || []) {
    if (T.deleted[c]) continue;
    childBytes += T.bytes[c]; childFiles += T.files[c];
    const full = path.join(dir, T.name[c]);
    items.push({
      type: 'dir', id: c, name: T.name[c], bytes: T.bytes[c], files: T.files[c],
      link: !!(T.flags[c] & 2), denied: !!(T.flags[c] & 1), hasChildren: !!(T.children[c] && T.children[c].length),
      ...protection(full),
      ...importance(full, true, T.contains.get(c)),
    });
  }

  // Files directly in this folder are listed live (they may have changed since the scan).
  let files = [];
  try {
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    const names = ents.filter((e) => e.isFile() || (e.isSymbolicLink() && !e.isDirectory())).map((e) => e.name);
    for (let i = 0; i < names.length; i += 128) {
      const batch = names.slice(i, i + 128);
      const st = await Promise.all(batch.map((n) => fsp.lstat(path.join(dir, n)).catch(() => null)));
      batch.forEach((n, j) => { if (st[j]) files.push({ type: 'file', name: n, bytes: st[j].size, mtime: st[j].mtimeMs, dirId: id }); });
    }
  } catch {}
  files.sort((a, b) => b.bytes - a.bytes);
  let hidden = null;
  if (files.length > MAX_FILES) {
    const rest = files.slice(MAX_FILES);
    hidden = { count: rest.length, bytes: rest.reduce((s, f) => s + f.bytes, 0) };
    files = files.slice(0, MAX_FILES);
  }
  for (const f of files) Object.assign(f, protection(path.join(dir, f.name)), importance(path.join(dir, f.name), false));

  items.push(...files);
  items.sort((a, b) => b.bytes - a.bytes);
  return {
    id, path: dir, crumbs, bytes: T.bytes[id], files: T.files[id], denied: !!(T.flags[id] & 1),
    ownFiles: { count: T.files[id] - childFiles, bytes: T.bytes[id] - childBytes },
    hidden, items,
  };
}

// ---------- delete ----------
function subtract(fromId, bytes, files) {
  for (let i = fromId; i >= 0; i = T.parent[i]) { T.bytes[i] -= bytes; T.files[i] -= files; }
}

async function remove(items, permanent, confirmedImportant) {
  const { shell } = require('electron');
  const res = { removed: 0, freed: 0, failed: [] };
  for (const it of items) {
    let target, isDir = false;
    if (it.type === 'dir') {
      if (!T || !(it.id > 0 && it.id < T.parent.length) || T.deleted[it.id]) { res.failed.push({ name: it.name, error: 'Not found' }); continue; }
      target = fullPath(it.id); isDir = true;
    } else {
      if (!T || !(it.dirId >= 0 && it.dirId < T.parent.length) || String(it.name).match(/[\\/]/)) { res.failed.push({ name: it.name, error: 'Not found' }); continue; }
      target = path.join(fullPath(it.dirId), it.name);
    }
    const prot = protection(target);
    if (prot.blocked) { res.failed.push({ name: path.basename(target), error: prot.blocked }); continue; }
    if (!confirmedImportant && importance(target, isDir, isDir ? T.contains.get(it.id) : null).level) {
      res.failed.push({ name: path.basename(target), error: 'Important item: confirm it in the warning first.' }); continue;
    }
    try {
      const st = await fsp.lstat(target);
      if (permanent) await fsp.rm(target, { recursive: true, force: false, maxRetries: 2 });
      else await shell.trashItem(target);
      if (isDir) {
        subtract(T.parent[it.id], T.bytes[it.id], T.files[it.id]);
        res.freed += T.bytes[it.id];
        T.deleted[it.id] = 1;
      } else {
        subtract(it.dirId, st.size, 1);
        res.freed += st.size;
      }
      res.removed++;
    } catch (e) {
      const busy = e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES';
      res.failed.push({
        name: path.basename(target),
        error: busy ? (isDir && permanent ? 'Some files are in use, so part of the folder was left. Scan again for exact sizes.' : 'In use or access denied') : e.message,
      });
    }
  }
  return res;
}

function pathOf(item) {
  if (!T) return null;
  if (item.type === 'dir') return fullPath(item.id);
  return path.join(fullPath(item.dirId), String(item.name));
}

module.exports = { scan, cancel, view, remove, pathOf, protection, importance };
