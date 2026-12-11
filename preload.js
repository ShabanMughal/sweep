const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const h = (_e, data) => cb(data);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('sweep', {
  overview: () => ipcRenderer.invoke('system:overview'),
  scanJunk: () => ipcRenderer.invoke('junk:scan'),
  cleanJunk: (ids) => ipcRenderer.invoke('junk:clean', ids),
  onJunkProgress: listen('junk:progress'),
  scanLarge: (opts) => ipcRenderer.invoke('large:scan', opts),
  trashFiles: (paths) => ipcRenderer.invoke('large:trash', paths),
  reveal: (p) => ipcRenderer.invoke('large:reveal', p),
  onLargeProgress: listen('large:progress'),
  listStartup: () => ipcRenderer.invoke('startup:list'),
  setStartup: (id, enabled) => ipcRenderer.invoke('startup:set', id, enabled),
  listApps: () => ipcRenderer.invoke('apps:list'),
  uninstallApp: (id) => ipcRenderer.invoke('apps:uninstall', id),
  lensDrives: () => ipcRenderer.invoke('lens:drives'),
  lensScan: (root) => ipcRenderer.invoke('lens:scan', root),
  lensCancel: () => ipcRenderer.invoke('lens:cancel'),
  lensView: (id) => ipcRenderer.invoke('lens:view', id),
  lensRemove: (items, permanent, confirmed) => ipcRenderer.invoke('lens:remove', items, permanent, confirmed),
  lensReveal: (item) => ipcRenderer.invoke('lens:reveal', item),
  onLensProgress: listen('lens:progress'),
  listProcesses: () => ipcRenderer.invoke('proc:list'),
  quitProcess: (key, force) => ipcRenderer.invoke('proc:quit', key, force),
  listTasks: () => ipcRenderer.invoke('maint:list'),
  runTask: (id) => ipcRenderer.invoke('maint:run', id),
  onTaskOutput: listen('maint:output'),
  icons: (reqs) => ipcRenderer.invoke('icon:get', reqs),
  appInfo: () => ipcRenderer.invoke('app:info'),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  relaunchAdmin: () => ipcRenderer.invoke('app:relaunchAdmin'),
});
