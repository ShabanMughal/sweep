const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const cleaner = require('./src/cleaner');
const sys = require('./src/system');
const large = require('./src/largefiles');
const lens = require('./src/spacelens');
const { runPS } = require('./src/ps');

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0e0f1f',
    title: 'Sweep',
    icon: path.join(__dirname, 'renderer', 'assets', 'app-icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Never navigate away or open new windows from the UI.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => { createWindow(); require('./src/fastscan').getHelper(); });
app.on('window-all-closed', () => app.quit());

const sender = (channel) => (data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

ipcMain.handle('system:overview', () => sys.overview());
ipcMain.handle('junk:scan', () => cleaner.scan(sender('junk:progress')));
ipcMain.handle('junk:clean', (_e, ids) => cleaner.clean(Array.isArray(ids) ? ids : [], sender('junk:progress')));
ipcMain.handle('large:scan', (_e, opts) => large.findLarge(opts, sender('large:progress')));
ipcMain.handle('large:trash', (_e, paths) => large.trash(Array.isArray(paths) ? paths : []));
ipcMain.handle('large:reveal', (_e, p) => shell.showItemInFolder(String(p)));
ipcMain.handle('startup:list', () => sys.listStartup());
ipcMain.handle('startup:set', (_e, id, enabled) => sys.setStartup(id, enabled));
ipcMain.handle('apps:list', () => sys.listApps());
ipcMain.handle('apps:uninstall', (_e, id) => sys.uninstall(id));

ipcMain.handle('lens:drives', () => sys.overview().then((o) => o.drives));
ipcMain.handle('lens:scan', (_e, root) => lens.scan(String(root), sender('lens:progress')));
ipcMain.handle('lens:cancel', () => lens.cancel());
ipcMain.handle('lens:view', (_e, id) => lens.view(Number(id)));
ipcMain.handle('lens:remove', (_e, items, permanent, confirmed) => lens.remove(Array.isArray(items) ? items : [], !!permanent, !!confirmed));
ipcMain.handle('lens:reveal', (_e, item) => { const p = lens.pathOf(item); if (p) shell.showItemInFolder(p); });
ipcMain.handle('proc:list', () => sys.listProcesses());
ipcMain.handle('proc:quit', (_e, key, force) => sys.quitProcess(String(key), !!force));
ipcMain.handle('maint:list', () => sys.listTasks());
ipcMain.handle('maint:run', (_e, id) => sys.runTask(String(id), sender('maint:output')));

// Real Windows shell icons for files and folders, cached by key (extension, or path for
// files that carry their own icon such as .exe and .lnk).
const iconCache = new Map();
ipcMain.handle('icon:get', async (_e, reqs) => {
  const out = {};
  const list = Array.isArray(reqs) ? reqs.slice(0, 500) : [];
  await Promise.all(list.map(async (r) => {
    const key = String(r && r.key), p = String(r && r.path);
    if (!iconCache.has(key)) {
      try {
        const img = await app.getFileIcon(p, { size: 'normal' });
        iconCache.set(key, img.isEmpty() ? null : img.toDataURL());
      } catch { iconCache.set(key, null); }
    }
    out[key] = iconCache.get(key);
  }));
  return out;
});
ipcMain.handle('app:info', () => ({ version: app.getVersion(), name: app.getName() }));

ipcMain.handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('app:relaunchAdmin', async () => {
  const args = process.defaultApp ? `"${app.getAppPath()}"` : '';
  await runPS(
    "if($A.args){Start-Process -FilePath $A.exe -ArgumentList $A.args -Verb RunAs}else{Start-Process -FilePath $A.exe -Verb RunAs}",
    { exe: process.execPath, args }
  );
  app.releaseSingleInstanceLock();
  app.quit();
});
