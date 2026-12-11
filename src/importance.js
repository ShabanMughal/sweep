// Marks folders and files that are important, so the UI can warn before they are deleted.
// Levels: 'danger' (hard or impossible to get back) and 'caution' (think twice).
// This module only warns; hard blocks live in spacelens.js protection().
const path = require('path');
const os = require('os');

const HOME = os.homedir().toLowerCase();
const SD = (process.env.SystemDrive || 'C:').toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const H = esc(HOME);

// [regex on the full lower-case path, level, label, reason]
const DIR_RULES = [
  [/\\\.git$/, 'danger', 'Git history', 'The history of a code project. Commits that were never pushed are lost for good.'],
  [/\\\.ssh$/, 'danger', 'SSH keys', 'Keys you use to sign in to servers and GitHub. They cannot be recovered.'],
  [/\\\.gnupg$/, 'danger', 'Encryption keys', 'Your PGP keys. Anything encrypted with them can no longer be opened.'],
  [/\\\.(aws|azure|kube|docker)$|\\\.config\\gcloud$/, 'caution', 'Cloud sign-ins', 'Saved credentials for cloud tools. You would have to sign in and set them up again.'],
  [/\\(google\\chrome|microsoft\\edge|bravesoftware\\brave-browser|vivaldi|opera software\\opera stable)\\user data(\\(default|profile \d+))?$/, 'danger', 'Browser profile', 'Saved passwords, bookmarks, history and extensions that are not synced will be lost.'],
  [/\\mozilla\\firefox(\\profiles(\\[^\\]+)?)?$/, 'danger', 'Browser profile', 'Saved passwords, bookmarks, history and extensions that are not synced will be lost.'],
  [/\\microsoft\\(protect|crypto|credentials|vault|systemcertificates)$/, 'danger', 'Windows credentials', 'Windows keeps saved passwords and certificates here. Deleting it can lock you out of apps and encrypted files.'],
  [new RegExp(`^${H}\\\\appdata\\\\(local|roaming)\\\\microsoft$`), 'danger', 'Windows settings', 'Windows, Office and Teams keep your settings, sign-ins and certificates here.'],
  [new RegExp(`^${H}\\\\appdata\\\\local\\\\packages$`), 'danger', 'Store app data', 'Data for every Microsoft Store app, including WSL Linux systems.'],
  [/\\packages\\canonicalgroup[^\\]*$|\\packages\\[^\\]*(debian|kali|suse|ubuntu)[^\\]*$/, 'danger', 'WSL Linux system', 'A whole Linux system with all its files.'],
  [/\\docker\\wsl$|\\docker desktop\\vm-data$/, 'danger', 'Docker disks', 'All Docker images, containers and volumes.'],
  [new RegExp(`^${esc(SD)}\\\\programdata\\\\microsoft$`), 'danger', 'Windows data', 'Windows Defender, licensing and other system data.'],
  [new RegExp(`^${H}\\\\(saved games|documents\\\\my games)(\\\\|$)`), 'caution', 'Game saves', 'Saved game progress. Only cloud-synced games can bring it back.'],
];

// Under these folders everything counts as caution.
const UNDER_RULES = [
  [new RegExp(`^${H}\\\\onedrive( - [^\\\\]+)?\\\\`), 'caution', 'OneDrive', 'Deleting here also deletes it from OneDrive in the cloud and on your other devices.'],
  [new RegExp(`^${H}\\\\(documents|desktop|pictures|videos|music)\\\\`), 'caution', 'Personal files', 'Your own documents, photos or videos. Make sure you have a copy.'],
  [new RegExp(`^${esc(SD)}\\\\program files( \\(x86\\))?\\\\`), 'caution', 'App files', 'Part of an installed program. Removing it can break the program. Use the Uninstaller for whole apps.'],
  [new RegExp(`^${esc(SD)}\\\\programdata\\\\`), 'caution', 'App data', 'Shared app data. Removing it can break an installed program.'],
  [new RegExp(`^${H}\\\\appdata\\\\`), 'caution', 'App data', 'App settings and data. Removing it can reset or break that app.'],
];

const FILE_RULES = [
  [/\.(kdbx|kdb|1pux|opvault|psafe3)$/, 'danger', 'Password database', 'A password manager vault. Without a backup, every password in it is gone.'],
  [/(^|\\)wallet\.dat$|\.wallet$/, 'danger', 'Crypto wallet', 'Losing a wallet file without its recovery phrase means losing the funds.'],
  [/\.(pem|key|ppk|pfx|p12|jks|keystore|asc|gpg)$|(^|\\)id_(rsa|ed25519|ecdsa|dsa)$/, 'danger', 'Key or certificate', 'Private keys cannot be recreated. Anything that uses them stops working.'],
  [/\.pst$/, 'danger', 'Outlook archive', 'An Outlook mail archive. Mail in it may not exist anywhere else.'],
  [/\.ost$/, 'caution', 'Outlook mailbox', 'Outlook can usually download it again, but mail that was never synced is lost.'],
  [/\.(vhdx|vhd|vmdk|vdi|qcow2)$/, 'caution', 'Virtual disk', 'May contain a whole virtual machine or WSL Linux system.'],
  [/(^|\\)\.env(\.[a-z]+)?$/, 'caution', 'Secrets file', 'Project settings and passwords. Often not stored anywhere else.'],
];

function match(rules, p) {
  for (const [re, level, label, reason] of rules) if (re.test(p)) return { level, label, reason };
  return null;
}

/** Importance of one path: null or { level, label, reason }. */
// Temp, cache and log folders are safe to clear, so the broad "under" warnings skip them.
const SAFE_SEGMENT = /\\(te?mp|[^\\]*cache[^\\]*|crashdumps|logs?|inetcache)(\\|$)/;

function classify(fullPath, isDir) {
  const p = path.resolve(fullPath).replace(/[\\/]+$/, '').toLowerCase();
  const specific = isDir ? match(DIR_RULES, p) : match(FILE_RULES, p);
  if (specific) return specific;
  return SAFE_SEGMENT.test(p) ? null : match(UNDER_RULES, p);
}

// Folders whose presence makes every folder above them important too ("contains ...").
// Only these names are checked, so marking a big tree stays fast.
const MARKER_NAMES = new Set(['.git', '.ssh', '.gnupg', 'user data', 'profiles', 'packages', 'wsl', 'vm-data']);

/** Kind of important marker a folder is, or null. */
function markerKind(fullPath, name) {
  const n = name.toLowerCase();
  if (!MARKER_NAMES.has(n)) return null;
  if (n === '.git') return 'Git project';
  const r = classify(fullPath, true);
  return r && r.level === 'danger' ? r.label : null;
}

const isSafe = (fullPath) => SAFE_SEGMENT.test(path.resolve(fullPath).toLowerCase());

/** "Contains ..." warning from marker counts ({ kind: count }); none for temp/cache folders. */
function containsNote(counts, fullPath) {
  if (!counts || (fullPath && isSafe(fullPath))) return null;
  const parts = Object.entries(counts).map(([kind, n]) =>
    kind === 'Git project' ? `${n.toLocaleString()} Git ${n === 1 ? 'project' : 'projects'}` : (n > 1 ? `${n} × ${kind}` : kind));
  const danger = Object.keys(counts).some((k) => k !== 'Git project');
  return {
    level: danger ? 'danger' : 'caution',
    label: 'Contains ' + parts.join(', '),
    reason: `Inside this folder: ${parts.join(', ')}. Deleting the folder deletes them too.`,
  };
}

const RANK = { danger: 2, caution: 1 };
/** The more serious of two importance results. */
function worst(a, b) {
  if (!a) return b;
  if (!b) return a;
  return RANK[b.level] > RANK[a.level] ? b : a;
}

module.exports = { classify, markerKind, containsNote, worst, isSafe };
