const api = window.sweep;
const $ = (s, el = document) => el.querySelector(s);

// ---------- helpers ----------
function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / 1024 ** i).toFixed(i >= 3 ? 2 : i === 0 ? 0 : 1) + ' ' + u[i];
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const errMsg = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function toast(msg, isErr) {
  const t = document.createElement('div');
  t.className = 'toast' + (isErr ? ' err' : '');
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), isErr ? 7000 : 4500);
}

// opts.important: [{ name, level, important: [{label, reason}] }] adds a warning list that must be acknowledged;
// opts.typeToConfirm additionally asks the user to type DELETE.
function confirmBox(title, text, okLabel = 'OK', danger = false, opts = {}) {
  return new Promise((resolve) => {
    $('#modal-title').textContent = title;
    $('#modal-text').textContent = text;
    const ok = $('#modal-ok');
    ok.textContent = okLabel;
    ok.className = danger ? 'danger' : 'primary';

    const imp = opts.important || [];
    const ack = $('#modal-ack'), typed = $('#modal-type');
    $('#modal-imp').classList.toggle('hidden', !imp.length);
    $('#modal-type-row').classList.toggle('hidden', !(imp.length && opts.typeToConfirm));
    ack.checked = false; typed.value = '';
    if (imp.length) {
      const hasDanger = imp.some((x) => x.level === 'danger');
      $('#modal-imp').className = 'imp-box ' + (hasDanger ? 'lvl-danger' : 'lvl-caution');
      $('#modal-imp-title').textContent = `${imp.length} important item${imp.length > 1 ? 's' : ''} selected`;
      $('#modal-imp-list').innerHTML = imp.slice(0, 6).map((x) => `<li class="lvl-${x.level}">
        <b>${esc(x.name)}</b> <span class="tag imp-${x.level}">${esc(x.important.map((i) => i.label).join(' · '))}</span>
        <div>${esc(x.important[0].reason)}</div></li>`).join('') +
        (imp.length > 6 ? `<li class="more">and ${imp.length - 6} more</li>` : '');
    }
    const check = () => {
      ok.disabled = imp.length > 0 && (!ack.checked || (opts.typeToConfirm && typed.value.trim().toUpperCase() !== 'DELETE'));
    };
    ack.onchange = check; typed.oninput = check;
    check();

    $('#modal').classList.remove('hidden');
    const done = (v) => {
      $('#modal').classList.add('hidden');
      ok.onclick = $('#modal-cancel').onclick = ack.onchange = typed.oninput = null;
      ok.disabled = false;
      resolve(v);
    };
    ok.onclick = () => done(true);
    $('#modal-cancel').onclick = () => done(false);
  });
}

// Marks for important items, shared by Space Lens and Large Files.
const impBadge = (it) => it.level
  ? `<span class="imp-icon lvl-${it.level}" title="${esc(it.important.map((i) => i.label + ': ' + i.reason).join('\n'))}">!</span>` : '';
const impTags = (it) => (it.important || []).map((i) =>
  `<span class="tag imp-${i.level}" title="${esc(i.reason)}">⚠ ${esc(i.label)}</span>`).join('');

// ---------- animation helpers ----------
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Count a byte value up from its current number to `to`.
function countUp(el, to, ms = 900) {
  const from = Number(el.dataset.v || 0);
  el.dataset.v = to;
  if (reduceMotion || from === to) { el.textContent = fmtBytes(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmtBytes(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Children slide in one after another.
function stagger(container, selector = ':scope > *', gap = 28, max = 24) {
  container.querySelectorAll(selector).forEach((el, i) => {
    el.classList.add('stagger-in');
    el.style.animationDelay = Math.min(i, max) * gap + 'ms';
  });
}

// Bars grow from zero to their data-w / data-pct width.
function growBars(container) {
  const bars = [...container.querySelectorAll('[data-w], [data-pct]')];
  bars.forEach((b) => { b.style.width = '0%'; });
  requestAnimationFrame(() => requestAnimationFrame(() => bars.forEach((b) => { b.style.width = (b.dataset.w || b.dataset.pct) + '%'; })));
}

// Sparkles flying out of an element.
function burst(el, n = 22) {
  if (reduceMotion) return;
  el.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    const a = (Math.PI * 2 * i) / n + Math.random() * 0.4, d = 120 + Math.random() * 110;
    s.style.setProperty('--dx', Math.cos(a) * d + 'px');
    s.style.setProperty('--dy', Math.sin(a) * d + 'px');
    s.style.animationDelay = Math.random() * 120 + 'ms';
    if (i % 3 === 0) s.className = 'teal';
    el.appendChild(s);
  }
}

// Particles that orbit the scan orb (and get pulled in while scanning).
(function makeParticles() {
  const box = $('#particles');
  for (let i = 0; i < 26; i++) {
    const p = document.createElement('i');
    p.style.setProperty('--a', Math.random() * 360 + 'deg');
    p.style.setProperty('--r', 150 + Math.random() * 70 + 'px');
    p.style.setProperty('--d', 6 + Math.random() * 8 + 's');
    p.style.setProperty('--s', 2 + Math.random() * 4 + 'px');
    p.style.animationDelay = -Math.random() * 10 + 's';
    if (i % 3 === 0) p.className = 'teal';
    box.appendChild(p);
  }
})();

// ---------- navigation ----------
const loaded = {};
function movePill(btn) {
  const pill = $('#nav-pill');
  pill.style.transform = `translateY(${btn.offsetTop}px)`;
  pill.style.height = btn.offsetHeight + 'px';
}
document.querySelectorAll('.nav button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.nav button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + b.dataset.page));
    movePill(b);
    if (!loaded[b.dataset.page]) { loaded[b.dataset.page] = true; onFirstOpen[b.dataset.page]?.(); }
  };
});
requestAnimationFrame(() => movePill($('.nav button.active')));
const onFirstOpen = { startup: loadStartup, apps: loadApps };

// ---------- overview ----------
let isAdmin = false;
let lastOverview = null;
async function loadOverview() {
  try {
    const o = await api.overview();
    lastOverview = o;
    isAdmin = o.admin;
    $('#admin-banner').classList.toggle('hidden', o.admin);
    const cards = o.drives.map((d) => {
      const used = d.size - d.free, pct = d.size ? (used / d.size) * 100 : 0;
      return `<div class="stat"><div class="label">${esc(d.id)} ${esc(d.label)}</div>
        <div class="value">${fmtBytes(d.free)} free</div>
        <div class="bar ${pct > 90 ? 'warn' : ''}"><i data-pct="${pct.toFixed(1)}"></i></div>
        <div class="sub">${fmtBytes(used)} used of ${fmtBytes(d.size)}</div></div>`;
    });
    const mu = o.mem.total - o.mem.free, mp = (mu / o.mem.total) * 100;
    cards.push(`<div class="stat"><div class="label">Memory</div>
      <div class="value">${fmtBytes(mu)} in use</div>
      <div class="bar ${mp > 90 ? 'warn' : ''}"><i data-pct="${mp.toFixed(1)}"></i></div>
      <div class="sub">${fmtBytes(o.mem.total)} installed</div></div>`);
    $('#overview').innerHTML = cards.join('');
    // CSP blocks inline style attributes, so widths are set from script
    growBars($('#overview'));
    const hrs = Math.floor(o.os.uptime / 3600);
    $('#side-foot').innerHTML = `${esc(o.os.name)}<br>${esc(o.os.cores)} cores · up ${hrs < 48 ? hrs + ' h' : Math.floor(hrs / 24) + ' days'}<br>${o.admin ? '<span class="tag ok">Administrator</span>' : 'Standard user'}`;
  } catch (e) {
    toast('Could not read system info: ' + errMsg(e), true);
  }
}
$('#btn-admin').onclick = async () => {
  try { await api.relaunchAdmin(); } catch (e) { toast('Not restarted: ' + errMsg(e), true); }
};

// ---------- Smart Scan ----------
let junk = [];
let busy = false;

// Hero states: idle (floating orb), busy (ring spins, particles pulled in), done (success art + sparkles).
function heroState(state, label) {
  const w = $('#orb-wrap');
  w.classList.toggle('busy', state === 'busy');
  w.classList.toggle('done', state === 'done');
  $('#done-num').classList.toggle('hidden', state !== 'done');
  $('#btn-scan').disabled = state === 'busy';
  $('#btn-scan span').textContent = label;
}

api.onJunkProgress((p) => {
  const step = `${p.index + 1}/${p.total}`;
  $('#scan-status').textContent = p.phase === 'scan'
    ? `Looking through ${p.name}…`
    : `Cleaning ${p.name}… (${step}) · ${fmtBytes(p.freed)} freed`;
});

async function runScan() {
  if (busy) return;
  busy = true;
  heroState('busy', 'Scanning…');
  $('#junk-results').classList.add('hidden');
  $('#scan-hero').classList.remove('hidden');
  const minShow = new Promise((r) => setTimeout(r, reduceMotion ? 0 : 1200)); // let the animation be seen
  try {
    const [r] = await Promise.all([api.scanJunk(), minShow]);
    isAdmin = r.admin;
    junk = r.results.map((x) => ({ ...x, checked: x.selected && x.bytes > 0 && !(x.admin && !isAdmin) }));
    $('#scan-hero').classList.add('hidden');
    $('#junk-results').classList.remove('hidden');
    $('#junk-total').dataset.v = 0;
    renderJunk(true);
    $('#junk-scan-time').textContent = r.seconds ? `Scanned in ${r.seconds.toFixed(1)} s` : '';
  } catch (e) {
    $('#scan-status').textContent = 'Scan failed: ' + errMsg(e);
  } finally {
    busy = false;
    heroState('idle', 'Scan');
  }
}

function renderJunk(animate) {
  const groups = {};
  for (const j of junk) (groups[j.group] ||= []).push(j);
  let html = '';
  for (const [g, items] of Object.entries(groups)) {
    const total = items.reduce((s, x) => s + x.bytes, 0);
    html += `<div class="group-title">${esc(g)} · ${fmtBytes(total)}</div>`;
    for (const j of items) {
      const locked = j.admin && !isAdmin;
      const off = !j.bytes || locked;
      const note = locked ? '<span class="tag">Needs administrator</span>'
        : !j.exists ? '<span class="tag ok">Not found</span>' : '';
      html += `<label class="row ${off ? 'off' : ''}">
        <input type="checkbox" data-id="${esc(j.id)}" ${j.checked ? 'checked' : ''} ${off ? 'disabled' : ''}>
        <div><div class="title">${esc(j.name)}${note}</div><div class="desc">${esc(j.desc)}${j.files ? ` · ${j.files.toLocaleString()} files` : ''}</div></div>
        <div class="size">${fmtBytes(j.bytes)}</div></label>`;
    }
  }
  $('#junk-list').innerHTML = html;
  if (animate) stagger($('#junk-list'));
  $('#junk-list').querySelectorAll('input[type=checkbox]').forEach((cb) => {
    cb.onchange = () => { junk.find((x) => x.id === cb.dataset.id).checked = cb.checked; updateJunkTotal(); };
  });
  updateJunkTotal();
}

function updateJunkTotal() {
  const sel = junk.filter((x) => x.checked);
  const all = junk.reduce((s, x) => s + x.bytes, 0);
  countUp($('#junk-total'), sel.reduce((s, x) => s + x.bytes, 0), 700);
  $('#junk-sub').textContent = `selected to clean · ${fmtBytes(all)} found in total`;
  $('#btn-clean').disabled = !sel.length;
}

async function runClean() {
  const sel = junk.filter((x) => x.checked);
  if (!sel.length || busy) return;
  const bin = sel.some((x) => x.id === 'recycle');
  const ok = await confirmBox(
    'Clean selected items?',
    `${sel.length} categories, about ${fmtBytes(sel.reduce((s, x) => s + x.bytes, 0))}.` +
      (bin ? '\nEmptying the Recycle Bin cannot be undone.' : '') +
      '\nFiles that are in use right now are skipped.',
    'Clean', bin
  );
  if (!ok) return;
  busy = true;
  // rows sweep away before the hero comes back
  $('#junk-list').querySelectorAll('.row').forEach((r, i) => {
    if (r.querySelector('input:checked')) { r.classList.add('sweep-out'); r.style.animationDelay = Math.min(i, 20) * 25 + 'ms'; }
  });
  await new Promise((r) => setTimeout(r, reduceMotion ? 0 : 550));
  $('#junk-results').classList.add('hidden');
  $('#scan-hero').classList.remove('hidden');
  heroState('busy', 'Cleaning…');
  try {
    const r = await api.cleanJunk(sel.map((x) => x.id));
    heroState('done', 'Scan again');
    const num = $('#done-num');
    num.innerHTML = '<span class="v"></span><span class="l">freed</span>';
    countUp(num.querySelector('.v'), r.freed, 1400);
    burst($('#burst'));
    $('#scan-status').textContent = `${r.deleted.toLocaleString()} files removed` +
      (r.skipped ? ` · ${r.skipped.toLocaleString()} were in use and skipped` : '');
    loadOverview();
  } catch (e) {
    heroState('idle', 'Scan');
    $('#scan-status').textContent = 'Cleaning failed: ' + errMsg(e);
  } finally {
    busy = false;
  }
}

$('#btn-scan').onclick = runScan;
$('#btn-rescan').onclick = runScan;
$('#btn-clean').onclick = runClean;

// ---------- Large files ----------
let largeRoot = null;
let largeFiles = [];
const largeSel = new Set();

$('#large-choose').onclick = async () => {
  const p = await api.pickFolder();
  if (!p) return;
  largeRoot = p;
  $('#large-root').textContent = p;
  $('#large-reset').classList.remove('hidden');
};
$('#large-reset').onclick = () => {
  largeRoot = null;
  $('#large-root').textContent = 'your user folder';
  $('#large-reset').classList.add('hidden');
};

api.onLargeProgress((p) => {
  $('#large-status').textContent = `${p.scanned.toLocaleString()} files checked · ${p.found} found · ${p.dir}`;
});

$('#large-scan').onclick = async () => {
  const btn = $('#large-scan');
  btn.disabled = true; btn.textContent = 'Searching…';
  largeSel.clear();
  try {
    const r = await api.scanLarge({ minMB: Number($('#large-min').value), roots: largeRoot ? [largeRoot] : [] });
    largeFiles = r.files;
    $('#large-status').textContent = `${r.scanned.toLocaleString()} files checked · ${r.files.length} larger than ${$('#large-min').selectedOptions[0].text}` +
      (r.files.length ? ` · ${fmtBytes(r.files.reduce((s, f) => s + f.size, 0))} in total` : '');
    renderLarge();
  } catch (e) {
    toast('Search failed: ' + errMsg(e), true);
  } finally {
    btn.disabled = false; btn.textContent = 'Find large files';
  }
};

function renderLarge() {
  const tb = $('#large-table tbody');
  tb.innerHTML = largeFiles.map((f, i) => `<tr>
    <td class="c-check"><input type="checkbox" data-i="${i}" ${largeSel.has(f.path) ? 'checked' : ''}></td>
    <td><div class="file-cell">${iconFor(f.name, false, f.path)}<div class="file-text"><div class="name" title="${esc(f.name)}">${impBadge(f)} ${esc(f.name)}${impTags(f)}</div><div class="path" title="${esc(f.dir)}">${esc(f.dir)}</div></div></div></td>
    <td>${esc(f.kind)}</td>
    <td class="num">${fmtBytes(f.size)}</td>
    <td>${fmtDate(f.mtime)}</td>
    <td class="btn-cell"><button class="link" data-reveal="${i}">Show in folder</button></td></tr>`).join('');
  stagger(tb, 'tr', 16, 20);
  loadIcons(tb);
  $('#large-empty').classList.toggle('hidden', largeFiles.length > 0);
  $('#large-empty-text').textContent = 'No files that big here.';
  tb.querySelectorAll('input[data-i]').forEach((cb) => {
    cb.onchange = () => { const p = largeFiles[cb.dataset.i].path; cb.checked ? largeSel.add(p) : largeSel.delete(p); updateLargeSel(); };
  });
  tb.querySelectorAll('[data-reveal]').forEach((b) => { b.onclick = () => api.reveal(largeFiles[b.dataset.reveal].path); });
  updateLargeSel();
}

function updateLargeSel() {
  const size = largeFiles.filter((f) => largeSel.has(f.path)).reduce((s, f) => s + f.size, 0);
  $('#large-selected').textContent = largeSel.size ? `${largeSel.size} selected · ${fmtBytes(size)}` : 'Nothing selected';
  $('#large-trash').disabled = !largeSel.size;
  $('#large-all').checked = largeFiles.length > 0 && largeSel.size === largeFiles.length;
}

$('#large-all').onchange = (e) => {
  largeSel.clear();
  if (e.target.checked) largeFiles.forEach((f) => largeSel.add(f.path));
  renderLarge();
};

$('#large-trash').onclick = async () => {
  const important = largeFiles.filter((f) => largeSel.has(f.path) && f.level);
  const ok = await confirmBox('Move to Recycle Bin?', `${largeSel.size} files will be moved to the Recycle Bin. You can restore them from there.`, 'Move to Recycle Bin', true, { important });
  if (!ok) return;
  const r = await api.trashFiles([...largeSel]);
  const gone = new Set(r.trashed);
  largeFiles = largeFiles.filter((f) => !gone.has(f.path));
  largeSel.clear();
  renderLarge();
  toast(`${r.trashed.length} files moved to the Recycle Bin.`);
  if (r.failed.length) toast(`${r.failed.length} could not be moved: ${r.failed[0].error}`, true);
};

// ---------- Startup apps ----------
function prettyName(n) {
  return n
    .replace(/\.(lnk|url)$/i, '')
    .replace(/_[0-9A-F]{16,}$/i, '')
    .replace(/AutoLaunch$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim() || n;
}

async function loadStartup() {
  const box = $('#startup-list');
  box.innerHTML = '<div class="empty">Loading…</div>';
  try {
    const items = await api.listStartup();
    if (!items.length) { box.innerHTML = '<div class="empty">No startup apps found.</div>'; return; }
    items.sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name));
    box.innerHTML = items.map((it) => `<div class="card">
      <div><div class="title">${esc(prettyName(it.name))}<span class="tag ${it.scope === 'user' ? 'ok' : ''}">${it.scope === 'user' ? 'Just you' : 'All users'}</span></div>
      <div class="cmd" title="${esc(it.command)}">${esc(it.command)}</div></div>
      <button class="switch ${it.enabled ? 'on' : ''}" data-id="${it.id}" title="${it.enabled ? 'Starts with Windows' : 'Turned off'}"></button></div>`).join('');
    stagger(box, '.card', 25);
    box.querySelectorAll('.switch').forEach((sw) => {
      sw.onclick = async () => {
        const want = !sw.classList.contains('on');
        sw.disabled = true;
        try {
          await api.setStartup(Number(sw.dataset.id), want);
          sw.classList.toggle('on', want);
          sw.title = want ? 'Starts with Windows' : 'Turned off';
        } catch (e) { toast(errMsg(e), true); }
        sw.disabled = false;
      };
    });
  } catch (e) {
    box.innerHTML = `<div class="empty">Could not read startup apps: ${esc(errMsg(e))}</div>`;
  }
}
$('#startup-refresh').onclick = loadStartup;

// ---------- Uninstaller ----------
let apps = [];
async function loadApps() {
  $('#apps-empty').textContent = 'Loading…';
  $('#apps-empty').classList.remove('hidden');
  $('#apps-table tbody').innerHTML = '';
  try {
    apps = await api.listApps();
    renderApps();
  } catch (e) {
    $('#apps-empty').textContent = 'Could not read installed programs: ' + errMsg(e);
  }
}

function renderApps() {
  const q = $('#apps-search').value.trim().toLowerCase();
  const sort = $('#apps-sort').value;
  let list = apps.filter((a) => !q || a.name.toLowerCase().includes(q) || a.publisher.toLowerCase().includes(q));
  if (sort === 'size') list = [...list].sort((a, b) => b.size - a.size);
  if (sort === 'date') list = [...list].sort((a, b) => b.installed.localeCompare(a.installed));
  $('#apps-count').textContent = `${list.length} programs`;
  $('#apps-table tbody').innerHTML = list.map((a) => `<tr>
    <td><div class="file-cell">${a.icon ? `<img class="ficon" src="assets/file.svg" data-icon-key="${esc('path:' + a.icon)}" data-icon-path="${esc(a.icon)}" alt="">` : '<img class="ficon" src="assets/app-generic.svg" alt="">'}<div class="file-text"><div class="name" title="${esc(a.name)}">${esc(a.name)}</div><div class="path">${esc(a.version)}</div></div></div></td>
    <td>${esc(a.publisher)}</td>
    <td class="num">${a.size ? fmtBytes(a.size) : '—'}</td>
    <td>${esc(a.installed) || '—'}</td>
    <td class="btn-cell"><button class="ghost" data-id="${a.id}">Uninstall</button></td></tr>`).join('');
  loadIcons($('#apps-table tbody'));
  if (!q) stagger($('#apps-table tbody'), 'tr', 14, 25);
  $('#apps-empty').classList.toggle('hidden', list.length > 0);
  $('#apps-empty').textContent = 'No programs match.';
  $('#apps-table tbody').querySelectorAll('button[data-id]').forEach((b) => {
    b.onclick = async () => {
      const a = apps.find((x) => x.id === Number(b.dataset.id));
      const ok = await confirmBox(`Uninstall ${a.name}?`, "Sweep will open this program's own uninstaller. Follow its steps to finish.", 'Open uninstaller');
      if (!ok) return;
      try { await api.uninstallApp(a.id); toast(`Opened the uninstaller for ${a.name}. Press Refresh when it is done.`); }
      catch (e) { toast(errMsg(e), true); }
    };
  });
}
$('#apps-search').oninput = renderApps;
$('#apps-sort').onchange = renderApps;
$('#apps-refresh').onclick = loadApps;

// ---------- Space Lens ----------
const lens = { summary: null, view: null, sel: new Map(), showAll: false };
const lensShow = (which) => {
  for (const k of ['start', 'scanning', 'browse']) $('#lens-' + k).classList.toggle('hidden', k !== which);
  $('#lens-top-actions').classList.toggle('hidden', which !== 'browse');
};

async function lensStart() {
  lensShow('start');
  if (!lastOverview) await loadOverview();
  const o = lastOverview || { drives: [], home: '' };
  const cards = o.drives.map((d) => {
    const pct = d.size ? ((d.size - d.free) / d.size) * 100 : 0;
    return `<button class="lens-target" data-root="${esc(d.id + '\\')}">
      <div class="t-title">${esc(d.id)} ${esc(d.label)}</div>
      <div class="meter"><i data-pct="${pct.toFixed(1)}"></i></div>
      <div class="t-sub">${fmtBytes(d.size - d.free)} used · ${fmtBytes(d.free)} free</div></button>`;
  });
  if (o.home) cards.push(`<button class="lens-target" data-root="${esc(o.home)}"><div class="t-title">Your user folder</div><div class="t-sub">${esc(o.home)}</div></button>`);
  cards.push(`<button class="lens-target" data-root=""><div class="t-title">Choose a folder…</div><div class="t-sub">Any folder on any drive</div></button>`);
  $('#lens-targets').innerHTML = cards.join('');
  stagger($('#lens-targets'), '.lens-target', 60);
  growBars($('#lens-targets'));
  $('#lens-targets').querySelectorAll('.lens-target').forEach((b) => {
    b.onmousemove = (e) => { const r = b.getBoundingClientRect(); b.style.setProperty('--mx', e.clientX - r.left + 'px'); b.style.setProperty('--my', e.clientY - r.top + 'px'); };
    b.onclick = async () => {
      let root = b.dataset.root;
      if (!root) { root = await api.pickFolder(); if (!root) return; }
      lensScan(root);
    };
  });
}

api.onLensProgress((p) => {
  $('#lens-progress').textContent = `${p.files.toLocaleString()} files · ${fmtBytes(p.bytes)} · ${p.dirs.toLocaleString()} folders · ${Math.round(p.elapsed / 1000)} s`;
});

async function lensScan(root) {
  lensShow('scanning');
  $('#lens-progress').textContent = 'Starting…';
  try {
    lens.summary = await api.lensScan(root);
    await lensOpen(0, '');
    lensShow('browse');
  } catch (e) {
    if (!/cancel/i.test(errMsg(e))) toast('Scan failed: ' + errMsg(e), true);
    lensStart();
  }
}
$('#lens-cancel').onclick = () => api.lensCancel();
$('#lens-rescan').onclick = () => lens.summary && lensScan(lens.summary.root);
$('#lens-new').onclick = lensStart;

// dir: 'in' when opening a subfolder, 'out' when going up, '' to refresh in place.
async function lensOpen(id, dir) {
  try {
    const prev = lens.view;
    if (dir === undefined) dir = !prev ? '' : prev.crumbs.some((c) => c.id === id) ? 'out' : prev.id === id ? '' : 'in';
    lens.view = await api.lensView(id);
    lens.sel.clear();
    lens.showAll = false;
    renderLens(dir);
    $('#lens-browse .table-wrap').scrollTop = 0;
  } catch (e) { toast(errMsg(e), true); }
}

// ---------- shell icons ----------
const iconCache = new Map();
const SELF_ICON = /\.(exe|lnk|ico|url|msc|cpl|scr)$/i;
const SPECIAL_DIRS = /^(desktop|documents|downloads|music|pictures|videos|onedrive.*|favorites|contacts|links|saved games|searches|3d objects)$/i;

// Ask Windows for the real icon of each item; elements carry data-icon-key and data-icon-path.
async function loadIcons(container) {
  const els = [...container.querySelectorAll('img[data-icon-key]')];
  const need = new Map();
  for (const el of els) {
    const k = el.dataset.iconKey;
    if (iconCache.has(k)) { if (iconCache.get(k)) el.src = iconCache.get(k); }
    else need.set(k, el.dataset.iconPath);
  }
  if (!need.size) return;
  const got = await api.icons([...need].map(([key, path]) => ({ key, path }))).catch(() => ({}));
  for (const [k, url] of Object.entries(got)) iconCache.set(k, url);
  for (const el of els) { const u = iconCache.get(el.dataset.iconKey); if (u) el.src = u; }
}

function iconFor(name, isDir, fullPath) {
  let key;
  if (isDir) key = SPECIAL_DIRS.test(name) ? 'dir:' + fullPath : 'dir';
  else if (SELF_ICON.test(name)) key = 'path:' + fullPath;
  else { const m = name.match(/\.[^.\\]+$/); key = 'ext:' + (m ? m[0].toLowerCase() : ''); }
  const fallback = isDir ? 'assets/folder.svg' : 'assets/file.svg';
  return `<img class="ficon" src="${fallback}" data-icon-key="${esc(key)}" data-icon-path="${esc(fullPath)}" alt="">`;
}

const itemKey = (it) => (it.type === 'dir' ? 'd' + it.id : 'f' + it.dirId + '/' + it.name);

function renderLens(dir = '') {
  const v = lens.view;
  $('#lens-crumbs').innerHTML = v.crumbs.map((c, i) => (i ? '<span class="sep">›</span>' : '') +
    `<button data-id="${c.id}" title="${esc(c.name)}">${esc(c.name)}</button>`).join('');
  $('#lens-crumbs').querySelectorAll('button').forEach((b) => { b.onclick = () => lensOpen(Number(b.dataset.id)); });
  $('#lens-up').disabled = v.crumbs.length < 2;
  $('#lens-size').textContent = fmtBytes(v.bytes);
  $('#lens-meta').textContent = `${v.files.toLocaleString()} files` +
    (v.id === 0 && lens.summary ? ` · ${lens.summary.folders.toLocaleString()} folders · scanned in ${lens.summary.seconds.toFixed(1)} s` : '');
  $('#lens-denied').classList.toggle('hidden', !(lens.summary && lens.summary.denied && !isAdmin));

  const items = v.items;
  const shown = lens.showAll ? items : items.slice(0, 400);
  const max = items.length ? Math.max(items[0].bytes, 1) : 1;
  let html = shown.map((it, k) => {
    const dir = it.type === 'dir';
    const tags = [
      it.blocked ? `<span class="tag bad" title="${esc(it.blocked)}">Protected</span>` : '',
      impTags(it),
      it.link ? '<span class="tag dim" title="A link to another folder; its size is not counted here">Link</span>' : '',
      it.denied ? '<span class="tag" title="Windows did not let Sweep read all of it">Partly unreadable</span>' : '',
    ].join('');
    const sub = dir ? `${it.files.toLocaleString()} files` : fmtDate(it.mtime);
    const pct = v.bytes ? (it.bytes / v.bytes) * 100 : 0;
    return `<div class="lrow ${dir && !it.link ? 'dir' : ''} ${it.level ? 'imp-' + it.level : ''}" data-k="${k}" title="${dir && !it.link ? 'Open folder' : ''}">
      <input type="checkbox" data-k="${k}" ${it.blocked ? 'disabled' : ''} ${lens.sel.has(itemKey(it)) ? 'checked' : ''}>
      <div class="l-ico">${iconFor(it.name, dir, v.path.replace(/\\$/, '') + '\\' + it.name)}${impBadge(it)}</div>
      <div class="l-name"><div class="n">${esc(it.name)}</div><div class="s">${sub}${tags}</div></div>
      <div class="meter"><i data-w="${((it.bytes / max) * 100).toFixed(2)}"></i></div>
      <div class="l-size">${fmtBytes(it.bytes)}</div>
      <div class="l-pct">${pct < 0.1 ? '<0.1' : pct.toFixed(1)}%</div>
      <div class="l-act"><button class="link" data-reveal="${k}">Show</button></div></div>`;
  }).join('');
  if (items.length > shown.length) html += `<div class="lrow note"><div>${(items.length - shown.length).toLocaleString()} more items · <button class="link" id="lens-showall">Show all</button></div></div>`;
  if (v.hidden) html += `<div class="lrow note"><div>${v.hidden.count.toLocaleString()} smaller files in this folder are not listed · ${fmtBytes(v.hidden.bytes)}</div></div>`;
  if (!items.length) html = '<div class="empty">This folder is empty.</div>';
  const legend = items.some((x) => x.level)
    ? `<div class="imp-legend"><span><span class="imp-icon lvl-danger">!</span> Hard or impossible to get back</span><span><span class="imp-icon lvl-caution">!</span> Double-check before removing</span><span class="muted">Hover a mark to see why.</span></div>` : '';
  const list = $('#lens-list');
  list.innerHTML = legend + html;
  list.classList.remove('slide-in', 'slide-out', 'fade-in');
  void list.offsetWidth; // restart the animation
  list.classList.add(dir === 'in' ? 'slide-in' : dir === 'out' ? 'slide-out' : 'fade-in');
  stagger(list, '.lrow', 18, 18);
  growBars(list);
  loadIcons(list);
  if ($('#lens-showall')) $('#lens-showall').onclick = () => { lens.showAll = true; renderLens(); };
  list.querySelectorAll('.lrow[data-k]').forEach((row) => {
    const it = shown[row.dataset.k];
    row.onclick = (e) => {
      if (e.target.closest('input,button')) return;
      if (it.type === 'dir' && !it.link) lensOpen(it.id);
    };
  });
  list.querySelectorAll('input[data-k]').forEach((cb) => {
    cb.onchange = () => {
      const it = shown[cb.dataset.k];
      cb.checked ? lens.sel.set(itemKey(it), it) : lens.sel.delete(itemKey(it));
      if (cb.checked && it.level === 'danger') toast(`⚠ ${it.name}: ${it.important[0].reason}`, true);
      updateLensSel();
    };
  });
  list.querySelectorAll('[data-reveal]').forEach((b) => {
    b.onclick = () => { const { type, id, dirId, name } = shown[b.dataset.reveal]; api.lensReveal({ type, id, dirId, name }); };
  });
  updateLensSel();
}

function updateLensSel() {
  const sel = [...lens.sel.values()];
  const size = sel.reduce((s, x) => s + x.bytes, 0);
  const nImp = sel.filter((x) => x.level).length;
  $('#lens-selected').innerHTML = sel.length
    ? `${sel.length} selected · ${fmtBytes(size)}${nImp ? ` · <span class="imp-count ${sel.some((x) => x.level === 'danger') ? 'lvl-danger' : 'lvl-caution'}">⚠ ${nImp} important</span>` : ''}`
    : 'Tick folders or files to remove them';
  $('#lens-remove').disabled = !sel.length;
  $('#lens-remove').textContent = $('#lens-permanent').checked ? 'Delete permanently' : 'Move to Recycle Bin';
}
$('#lens-permanent').onchange = updateLensSel;
$('#lens-up').onclick = () => { const c = lens.view.crumbs; if (c.length > 1) lensOpen(c[c.length - 2].id); };

$('#lens-remove').onclick = async () => {
  const sel = [...lens.sel.values()];
  const permanent = $('#lens-permanent').checked;
  const size = sel.reduce((s, x) => s + x.bytes, 0);
  const names = sel.slice(0, 5).map((x) => '• ' + x.name).join('\n') + (sel.length > 5 ? `\n• and ${sel.length - 5} more` : '');
  const important = sel.filter((x) => x.level);
  const text = permanent
    ? `${names}\n\n${fmtBytes(size)} will be deleted permanently. This cannot be undone.`
    : `${names}\n\n${fmtBytes(size)} will go to the Recycle Bin. The space is freed when you empty it. Items too big for the Recycle Bin may be deleted permanently by Windows.`;
  const ok = await confirmBox(permanent ? 'Delete permanently?' : 'Move to Recycle Bin?', text, permanent ? 'Delete permanently' : 'Move to Recycle Bin', true,
    { important, typeToConfirm: permanent && important.some((x) => x.level === 'danger') });
  if (!ok) return;
  const btn = $('#lens-remove');
  btn.disabled = true; btn.textContent = 'Removing…';
  try {
    const r = await api.lensRemove(sel.map(({ type, id, dirId, name }) => ({ type, id, dirId, name })), permanent, important.length > 0);
    if (r.removed) toast(`${r.removed} item${r.removed > 1 ? 's' : ''} removed · ${fmtBytes(r.freed)}${permanent ? ' freed' : ' moved to the Recycle Bin'}`);
    for (const f of r.failed.slice(0, 3)) toast(`${f.name}: ${f.error}`, true);
    const keys = new Set(sel.map(itemKey));
    $('#lens-list').querySelectorAll('.lrow[data-k]').forEach((row) => {
      const it = (lens.showAll ? lens.view.items : lens.view.items.slice(0, 400))[row.dataset.k];
      if (it && keys.has(itemKey(it)) && !r.failed.some((f) => f.name === it.name)) row.classList.add('sweep-out');
    });
    await new Promise((res) => setTimeout(res, reduceMotion ? 0 : 450));
    await lensOpen(lens.view.id, '');
    loadOverview();
  } catch (e) { toast(errMsg(e), true); updateLensSel(); }
};

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Backspace' || e.target.closest('input,select,textarea')) return;
  if ($('#page-lens').classList.contains('active') && !$('#lens-browse').classList.contains('hidden')) $('#lens-up').click();
});

// ---------- Heavy apps ----------
let heavyBusy = false;
let heavyList = [];
async function loadHeavy() {
  if (heavyBusy) return;
  heavyBusy = true;
  try {
    heavyList = await api.listProcesses();
    renderHeavy();
  } catch (e) {
    $('#heavy-empty').textContent = 'Could not read running apps: ' + errMsg(e);
  } finally { heavyBusy = false; }
}

function renderHeavy() {
  const list = heavyList.slice(0, 60);
  const max = list.length ? Math.max(list[0].mem, 1) : 1;
  $('#heavy-table tbody').innerHTML = list.map((g, i) => `<tr>
    <td><div class="name">${esc(g.name)}${g.system ? '<span class="tag dim">Windows</span>' : ''}</div>
      <div class="path">${esc(g.exe)}.exe${g.count > 1 ? ` · ${g.count} processes` : ''}</div></td>
    <td><div class="mem-cell"><div class="meter"><i data-w="${((g.mem / max) * 100).toFixed(1)}"></i></div><span>${fmtBytes(g.mem)}</span></div></td>
    <td class="num">${g.cpu.toFixed(1)}%</td>
    <td class="btn-cell">${g.system ? '' : `<button class="ghost" data-i="${i}">Quit</button>`}</td></tr>`).join('');
  const hb = $('#heavy-table tbody');
  if (!hb.dataset.shown) { hb.dataset.shown = 1; stagger(hb, 'tr', 22, 20); growBars(hb); }
  else hb.querySelectorAll('.meter > i').forEach((el) => { el.style.width = el.dataset.w + '%'; });
  $('#heavy-empty').classList.toggle('hidden', list.length > 0);
  $('#heavy-table tbody').querySelectorAll('button[data-i]').forEach((b) => {
    b.onclick = async () => {
      const g = list[b.dataset.i];
      const ok = await confirmBox(`Quit ${g.name}?`, `${g.count > 1 ? g.count + ' processes will be closed. ' : ''}Save your work in it first.`, 'Quit');
      if (!ok) return;
      let r = await api.quitProcess(g.key, false).catch((e) => ({ ok: false, text: errMsg(e) }));
      if (!r.ok && r.needsForce) {
        const force = await confirmBox(`${g.name} did not close`, 'Force quit it? Anything unsaved in it will be lost.', 'Force quit', true);
        if (force) r = await api.quitProcess(g.key, true).catch((e) => ({ ok: false, text: errMsg(e) }));
      }
      if (r.ok) toast(`${g.name} closed.`); else if (r.text) toast(r.text.split('\n')[0], true);
      setTimeout(loadHeavy, 800);
    };
  });
}
$('#heavy-refresh').onclick = loadHeavy;
setInterval(() => {
  if ($('#page-heavy').classList.contains('active') && $('#heavy-auto').checked && $('#modal').classList.contains('hidden')) loadHeavy();
}, 5000);

// ---------- Maintenance ----------
async function loadMaint() {
  const tasks = await api.listTasks();
  $('#maint-list').innerHTML = tasks.map((t) => `<div class="mcard">
    <div class="top">
      <div><div class="title">${esc(t.name)}${t.admin ? `<span class="tag ${isAdmin ? 'ok' : ''}">${isAdmin ? 'Administrator' : 'Needs administrator'}</span>` : ''}</div>
      <div class="desc">${esc(t.desc)}</div><div id="maint-status-${t.id}"></div></div>
      <button class="primary" data-id="${t.id}" ${t.admin && !isAdmin ? 'disabled' : ''}>${t.running ? 'Running…' : 'Run'}</button>
    </div>
    <pre class="hidden" id="maint-out-${t.id}"></pre></div>`).join('');
  stagger($('#maint-list'), '.mcard', 40);
  $('#maint-list').querySelectorAll('button[data-id]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.id;
      if (id === 'explorer' && !(await confirmBox('Restart Windows Explorer?', 'The taskbar disappears for a moment and open File Explorer windows close.', 'Restart'))) return;
      b.disabled = true; b.textContent = 'Running…';
      $('#maint-out-' + id).textContent = '';
      $('#maint-status-' + id).innerHTML = '';
      try {
        const r = await api.runTask(id);
        $('#maint-status-' + id).innerHTML = r.ok ? '<span class="status-ok">✓ Finished</span>' : `<span class="status-bad">✕ Finished with errors${r.code !== undefined ? ' (code ' + r.code + ')' : ''}</span>`;
      } catch (e) {
        $('#maint-status-' + id).innerHTML = `<span class="status-bad">✕ ${esc(errMsg(e))}</span>`;
      }
      b.disabled = false; b.textContent = 'Run';
    };
  });
}
api.onTaskOutput(({ id, text }) => {
  const pre = $('#maint-out-' + id);
  if (!pre) return;
  pre.classList.remove('hidden');
  pre.textContent = (pre.textContent + text.replace(/\r(?!\n)/g, '\n')).slice(-20000);
  pre.scrollTop = pre.scrollHeight;
});

api.appInfo().then((i) => { $('#side-version').textContent = `${i.name} ${i.version}`; }).catch(() => {});

Object.assign(onFirstOpen, { lens: lensStart, heavy: loadHeavy, maint: loadMaint });
loadOverview();
