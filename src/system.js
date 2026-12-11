// Overview, startup apps and installed programs.
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { runPS, runPSJson, isAdmin } = require('./ps');

async function overview() {
  const [drives, admin] = await Promise.all([
    runPSJson("$out=Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,VolumeName,Size,FreeSpace").catch(() => []),
    isAdmin(),
  ]);
  const cpus = os.cpus();
  return {
    admin,
    home: os.homedir(),
    drives: drives.map((d) => ({ id: d.DeviceID, label: d.VolumeName || 'Local Disk', size: Number(d.Size), free: Number(d.FreeSpace) })),
    mem: { total: os.totalmem(), free: os.freemem() },
    os: { name: os.version(), release: os.release(), uptime: os.uptime(), cpu: cpus[0] ? cpus[0].model.trim() : '', cores: cpus.length },
  };
}

// ---------- Startup apps ----------
// Windows (Task Manager) stores on/off state under StartupApproved: an odd first byte means disabled.
const APPROVED = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\';
const STARTUP_SCRIPT = `
$out=@()
function Get-On($key,$name){ try{ $v=(Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction Stop).$name; if($v -and ($v[0] % 2) -eq 1){return $false} }catch{}; return $true }
$reg=@(
 @('user','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run','HKCU:\\${APPROVED}Run'),
 @('machine','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\${APPROVED}Run'),
 @('machine','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run','HKLM:\\${APPROVED}Run32')
)
foreach($s in $reg){
  try{ $k=Get-Item -LiteralPath $s[1] -ErrorAction Stop }catch{ continue }
  foreach($n in $k.GetValueNames()){ if(!$n){continue}
    $out+=[pscustomobject]@{name=$n;command=[string]$k.GetValue($n);scope=$s[0];kind='registry';key=$s[2];enabled=(Get-On $s[2] $n)} }
}
$folders=@(
 @('user',[Environment]::GetFolderPath('Startup'),'HKCU:\\${APPROVED}StartupFolder'),
 @('machine',[Environment]::GetFolderPath('CommonStartup'),'HKLM:\\${APPROVED}StartupFolder')
)
foreach($f in $folders){
  if(!$f[1] -or !(Test-Path -LiteralPath $f[1])){continue}
  foreach($i in Get-ChildItem -LiteralPath $f[1] -File){ if($i.Name -eq 'desktop.ini'){continue}
    $out+=[pscustomobject]@{name=$i.Name;command=$i.FullName;scope=$f[0];kind='folder';key=$f[2];enabled=(Get-On $f[2] $i.Name)} }
}`;

let startupCache = [];
async function listStartup() {
  const items = await runPSJson(STARTUP_SCRIPT);
  startupCache = items.map((it, i) => ({ id: i, ...it }));
  return startupCache;
}

async function setStartup(id, enabled) {
  const it = startupCache.find((x) => x.id === id);
  if (!it) throw new Error('Unknown startup item. Refresh the list.');
  if (it.scope === 'machine' && !(await isAdmin())) {
    throw new Error('This item is set for all users. Restart Sweep as administrator to change it.');
  }
  await runPS(`
$b=New-Object byte[] 12; $b[0]= if($A.enabled){2}else{3}
if(!(Test-Path -LiteralPath $A.key)){ New-Item -Path $A.key -Force | Out-Null }
New-ItemProperty -LiteralPath $A.key -Name $A.name -PropertyType Binary -Value $b -Force | Out-Null`,
  { key: it.key, name: it.name, enabled: !!enabled });
  it.enabled = !!enabled;
  return it;
}

// ---------- Installed programs ----------
const APPS_SCRIPT = `
$paths='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
$out=Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -and $_.UninstallString -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName -and $_.ReleaseType -notmatch 'Update|Hotfix' } |
  Select-Object DisplayName,DisplayVersion,Publisher,EstimatedSize,InstallDate,UninstallString,DisplayIcon`;

let appsCache = [];
// DisplayIcon looks like  "C:\App\app.exe",0  ; keep only an existing .exe/.ico path.
function iconPath(v) {
  if (!v) return '';
  const p = String(v).replace(/,\s*-?\d+\s*$/, '').replace(/^"|"$/g, '').trim();
  return /\.(exe|ico|dll)$/i.test(p) && require('fs').existsSync(p) ? p : '';
}
async function listApps() {
  const raw = await runPSJson(APPS_SCRIPT);
  const seen = new Set();
  appsCache = [];
  for (const a of raw) {
    const key = (a.DisplayName + '|' + (a.DisplayVersion || '')).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const d = String(a.InstallDate || '');
    appsCache.push({
      id: appsCache.length,
      name: String(a.DisplayName).trim(),
      version: a.DisplayVersion || '',
      publisher: a.Publisher || '',
      size: Number(a.EstimatedSize) > 0 ? Number(a.EstimatedSize) * 1024 : 0,
      installed: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : '',
      uninstall: String(a.UninstallString),
      icon: iconPath(a.DisplayIcon),
    });
  }
  appsCache.sort((x, y) => x.name.localeCompare(y.name));
  return appsCache.map(({ uninstall, ...rest }) => rest);
}

// Launch the program's own uninstaller; Windows shows the UAC prompt if it needs one.
function uninstall(id) {
  const a = appsCache.find((x) => x.id === id);
  if (!a) throw new Error('Unknown program. Refresh the list.');
  let cmd = a.uninstall.trim();
  if (/^msiexec(\.exe)?\s/i.test(cmd)) {
    cmd = cmd.replace(/\s\/I\s*\{/i, ' /X{');
  } else if (!cmd.startsWith('"')) {
    const m = cmd.match(/^(.+?\.exe)(\s.*)?$/i); // quote unquoted paths that contain spaces
    if (m && m[1].includes(' ')) cmd = `"${m[1]}"${m[2] || ''}`;
  }
  const child = spawn(cmd, { shell: true, detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  return { started: true, name: a.name };
}

// ---------- Heavy apps (processes) ----------
const PROC_SCRIPT = `
$cores=[Environment]::ProcessorCount
$t0=@{}; foreach($p in Get-Process){ try{ $t0[$p.Id]=$p.TotalProcessorTime.TotalMilliseconds }catch{} }
$sw=[Diagnostics.Stopwatch]::StartNew(); Start-Sleep -Milliseconds 900; $ms=$sw.ElapsedMilliseconds
$out=foreach($p in Get-Process){
  if($p.SessionId -eq 0){continue}
  $cpu=0; try{ if($t0.ContainsKey($p.Id)){ $cpu=($p.TotalProcessorTime.TotalMilliseconds-$t0[$p.Id])/$ms/$cores*100 } }catch{}
  $desc=''; try{ $desc=$p.MainModule.FileVersionInfo.FileDescription }catch{}
  [pscustomobject]@{id=$p.Id;name=$p.ProcessName;mem=$p.WorkingSet64;cpu=[math]::Round($cpu,1);window=[bool]$p.MainWindowTitle;desc=$desc}
}`;
const NEVER_QUIT = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost',
  'dwm', 'explorer', 'fontdrvhost', 'sihost', 'ctfmon', 'taskhostw', 'runtimebroker', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'msmpeng', 'securityhealthsystray', 'securityhealthservice', 'conhost', 'dllhost',
  'applicationframehost', 'systemsettings', 'lockapp', 'widgets', 'powershell', 'audiodg', 'memory compression']);

let procCache = [];
async function listProcesses() {
  const raw = await runPSJson(PROC_SCRIPT);
  const self = path.basename(process.execPath, '.exe').toLowerCase();
  const groups = new Map();
  for (const p of raw) {
    const key = String(p.name).toLowerCase();
    if (key === self) continue;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, name: p.desc || p.name, exe: p.name, ids: [], mem: 0, cpu: 0, window: false, system: NEVER_QUIT.has(key) }));
    if (p.desc && g.name === g.exe) g.name = p.desc;
    g.ids.push(p.id); g.mem += Number(p.mem) || 0; g.cpu += Number(p.cpu) || 0; g.window ||= !!p.window;
  }
  procCache = [...groups.values()].sort((a, b) => b.mem - a.mem);
  return procCache.map(({ ids, ...g }) => ({ ...g, count: ids.length, cpu: Math.round(g.cpu * 10) / 10 }));
}

function quitProcess(key, force) {
  const g = procCache.find((x) => x.key === key);
  if (!g) throw new Error('That app is no longer running. Refresh the list.');
  if (g.system) throw new Error(`${g.name} is part of Windows and is not closed here.`);
  const args = [];
  for (const id of g.ids) args.push('/PID', String(id));
  if (force) args.push('/F', '/T');
  return new Promise((resolve) => {
    execFile('taskkill.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
      const text = (stdout + stderr).trim();
      resolve({ ok: !err, needsForce: !force && /forcefully|\/F/i.test(text), text });
    });
  });
}

// ---------- Maintenance ----------
const SD = process.env.SystemDrive || 'C:';
const TASKS = [
  { id: 'dns', name: 'Flush DNS cache', desc: 'Fixes websites that will not load after a network or DNS change.', cmd: 'ipconfig.exe', args: ['/flushdns'] },
  { id: 'explorer', name: 'Restart Windows Explorer', desc: 'Fixes a frozen taskbar, Start menu or desktop. Open File Explorer windows will close.',
    cmd: 'powershell.exe', args: ['-NoProfile', '-Command', "Stop-Process -Name explorer -Force; Start-Sleep 2; if(!(Get-Process explorer -ErrorAction SilentlyContinue)){ Start-Process explorer }; 'Explorer restarted.'"] },
  { id: 'store', name: 'Reset Microsoft Store cache', desc: 'Fixes Store downloads that are stuck. The Store opens when it is done.', cmd: 'wsreset.exe', args: [] },
  { id: 'trim', name: 'Optimize drives', admin: true, desc: 'TRIMs SSDs and defragments hard disks, like the weekly Windows task.', cmd: 'defrag.exe', args: ['/C', '/O', '/U'] },
  { id: 'components', name: 'Clean up Windows components', admin: true, desc: 'Removes old versions of updated Windows components. Can take 10 minutes or more.', cmd: 'Dism.exe', args: ['/Online', '/Cleanup-Image', '/StartComponentCleanup'] },
  { id: 'sfc', name: 'Repair system files', admin: true, desc: 'Checks Windows files and repairs damaged ones. Takes 5 to 15 minutes.', cmd: 'sfc.exe', args: ['/scannow'] },
  { id: 'chkdsk', name: `Check ${SD} for errors`, admin: true, desc: 'Looks for file system errors while Windows keeps running. Nothing is changed.', cmd: 'chkdsk.exe', args: [SD, '/scan'] },
];
const running = new Map();

function listTasks() {
  return TASKS.map(({ cmd, args, ...t }) => ({ ...t, running: running.has(t.id) }));
}

// Console tools write UTF-16 (sfc) or the OEM code page; decode either.
function decode(buf) {
  let zeros = 0;
  for (let i = 1; i < Math.min(buf.length, 200); i += 2) if (buf[i] === 0) zeros++;
  return (zeros > 20 ? buf.toString('utf16le') : buf.toString('latin1')).replace(/\u0000/g, '');
}

async function runTask(id, send) {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error('Unknown task.');
  if (running.has(id)) throw new Error('Already running.');
  if (t.admin && !(await isAdmin())) throw new Error('This task needs administrator rights. Use "Restart as administrator" on the Smart Scan page.');
  return new Promise((resolve) => {
    const p = spawn(t.cmd, t.args, { windowsHide: true });
    running.set(id, p);
    let out = '';
    const onData = (b) => { const s = decode(b); out += s; send({ id, text: s }); };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', (e) => { running.delete(id); resolve({ id, ok: false, output: e.message }); });
    p.on('close', (code) => { running.delete(id); resolve({ id, ok: code === 0, code, output: out.slice(-4000) }); });
  });
}

module.exports = { overview, listStartup, setStartup, listApps, uninstall, listProcesses, quitProcess, listTasks, runTask };
