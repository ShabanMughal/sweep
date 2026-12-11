// Run PowerShell scripts safely. Arguments are passed as JSON through an
// environment variable (read as $A in the script), never spliced into code.
const { execFile } = require('child_process');

const PRELUDE =
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='Stop';" +
  "$A=$null;if($env:SWEEP_ARGS){$A=$env:SWEEP_ARGS|ConvertFrom-Json};";

function runPS(script, args) {
  const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        env: { ...process.env, SWEEP_ARGS: args ? JSON.stringify(args) : '' },
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(cleanErr(stderr) || err.message));
        resolve(stdout.trim());
      }
    );
  });
}

// Script must fill $out; result is always an array.
async function runPSJson(script, args) {
  const out = await runPS(script + ';ConvertTo-Json -InputObject @($out) -Depth 4 -Compress', args);
  if (!out) return [];
  const v = JSON.parse(out);
  return Array.isArray(v) ? v : [v];
}

function cleanErr(s) {
  return String(s || '')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\s*(\+|At line|CategoryInfo|FullyQualifiedErrorId)/.test(l))
    .join(' ')
    .trim();
}

let adminCache;
function isAdmin() {
  if (adminCache === undefined) {
    adminCache = runPS(
      '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'
    ).then((o) => o === 'True', () => false);
  }
  return adminCache;
}

module.exports = { runPS, runPSJson, isAdmin };
