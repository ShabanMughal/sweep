# Sweep

A Windows cleaner built with Electron.

## Features

- **Smart Scan**: finds and removes junk.
  - User and Windows temp files (anything changed in the last 24 hours is kept)
  - Windows Update downloads, Delivery Optimization cache, old CBS/DISM logs
  - Crash dumps and error reports, thumbnail and icon cache, INetCache
  - Chrome, Edge, Brave and Firefox caches (logins and history are kept)
  - npm, pip and Yarn caches (opt-in)
  - Recycle Bin
- **Space Lens**: scans a drive or folder into a size tree (about 12 s for a full C: drive with 1 million files). You can open any folder to see what's inside, ranked by size, then tick folders or files and send them to the Recycle Bin or delete them permanently. Drive roots, Windows and profile folders are protected, and app folders show a warning.
- **Large Files**: lists files above a size you choose in your user folder or any folder you pick. Removed files go to the Recycle Bin.
- **Startup Apps**: turns registry and Startup-folder entries on and off with the same `StartupApproved` flags Task Manager uses.
- **Heavy Apps**: shows running apps grouped by program, with memory and processor use, updated every 5 s. Quit closes an app normally; Force quit is offered only if it doesn't respond. Windows processes can't be closed here.
- **Uninstaller**: lists installed programs and runs each one's own uninstaller.
- **Maintenance**: one-click tools: flush DNS, restart Explorer, reset the Store cache, optimize drives, clean up Windows components, repair system files and check the disk. Their output streams live into the page.
- **Overview**: shows free disk space and memory, and can restart the app as administrator.

## Speed

Scanning is done by `native/FastScan.cs`, a small multi-threaded scanner. It reads file sizes straight from directory listings with `FindFirstFileEx`, so there is no per-file stat. It is compiled on first launch with the C# compiler built into Windows (.NET Framework 4.x) and cached in `%LOCALAPPDATA%\Sweep`. If that compiler is missing, Sweep falls back to the slower Node scanner.

| | Node walker | Native scanner |
| --- | --- | --- |
| Smart Scan | 29 s | 3.5 s |
| Large Files (user folder) | 31 s | 2 s |
| Whole C: drive tree | n/a | 12 to 25 s |

Cleaning deletes up to 32 files in parallel.

## Safety

- Scanning never changes anything. Cleaning happens only after you confirm.
- Symlinks and junctions are never followed, so cleaning stays inside each cache folder.
- Files that are in use are skipped, not forced.
- Folders that need admin rights show "Needs administrator" until you restart Sweep elevated.

## Run

```
npm install
node node_modules/electron/install.js   # only if npm blocked Electron's download step
npm start
```

## Build an installer

```
npm run dist      # creates dist/Sweep Setup x.y.z.exe
```

## Layout

| File | What it does |
| --- | --- |
| `main.js` | Window and IPC handlers |
| `preload.js` | The `window.sweep` API the UI uses |
| `native/FastScan.cs` | Native parallel scanner (tree, large, sums and files modes) |
| `src/fastscan.js` | Compiles and runs the native scanner |
| `src/spacelens.js` | Space Lens tree, folder views, protection rules and deletion |
| `src/cleaner.js` | Junk categories, scanning and cleaning |
| `src/largefiles.js` | Large-file search and moving files to the Recycle Bin |
| `src/system.js` | Overview, startup apps, installed programs, heavy apps and maintenance tasks |
| `src/ps.js` | Runs PowerShell, passing arguments as JSON |
| `src/walk.js` | Directory walker that never follows links |
| `renderer/` | UI (HTML, CSS and plain JS) |

To add a junk category, add an entry to `CATEGORIES` in `src/cleaner.js`.
