// Directory walker that never follows symlinks or junctions, so it can
// never leave the folder it was pointed at.
const fsp = require('fs').promises;
const path = require('path');

/**
 * @param {string} root
 * @param {{recursive?:boolean, match?:RegExp, minAgeMs?:number, skipDir?:(full:string,name:string)=>boolean}} opts
 * @param {(file:string, stat:import('fs').Stats)=>void|Promise<void>} onFile
 * @returns {Promise<{exists:boolean, denied:boolean}>}
 */
async function walk(root, opts, onFile) {
  const { recursive = true, match, minAgeMs = 0, skipDir } = opts || {};
  const now = Date.now();
  const result = { exists: false, denied: false };
  const stack = [root];
  let first = true;

  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (first) {
        if (e.code === 'EACCES' || e.code === 'EPERM') { result.exists = true; result.denied = true; }
        return result;
      }
      continue;
    }
    if (first) { result.exists = true; first = false; }

    const files = [];
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive && !(skipDir && skipDir(full, e.name))) stack.push(full);
      } else if (e.isFile()) {
        if (match && !match.test(e.name)) continue;
        files.push(full);
      }
    }

    for (let i = 0; i < files.length; i += 64) {
      const batch = files.slice(i, i + 64);
      const stats = await Promise.all(batch.map((f) => fsp.lstat(f).catch(() => null)));
      for (let j = 0; j < batch.length; j++) {
        const st = stats[j];
        if (!st) continue;
        if (minAgeMs && now - st.mtimeMs < minAgeMs) continue;
        await onFile(batch[j], st);
      }
    }
  }
  return result;
}

function throttle(fn, ms) {
  let last = 0;
  return (data, force) => {
    const t = Date.now();
    if (force || t - last >= ms) { last = t; fn(data); }
  };
}

module.exports = { walk, throttle };
