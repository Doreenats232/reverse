#!/usr/bin/env node
/**
 * One-command Windows build:
 *   1. checks that the engine is present in resources/tools (run scripts/fetch-tools.mjs first),
 *   2. builds the React UI into dist/index.html (single file),
 *   3. packages a portable x64 .exe with electron-builder into release/.
 *
 * Usage:  node scripts/build-exe.mjs [--skip-tools-check]
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tools = path.join(root, 'resources', 'tools');
const skipCheck = process.argv.includes('--skip-tools-check');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

function requireFile(rel) {
  const p = path.join(tools, rel);
  if (!fs.existsSync(p)) {
    console.error(`Missing ${rel}. Run: node scripts/fetch-tools.mjs`);
    return false;
  }
  return true;
}

if (!skipCheck) {
  const needed = ['jre/bin/java.exe', 'apktool.jar', 'baksmali.jar', 'smali.jar', 'uber-apk-signer.jar', 'platform-tools/adb.exe'];
  const missing = needed.filter((f) => !requireFile(f));
  if (missing.length) {
    console.error('\nThe engine is incomplete. Fix the items above, or pass --skip-tools-check to build the UI-only shell.');
    process.exit(1);
  }
}

for (const dep of ['electron', 'electron-builder']) {
  if (!fs.existsSync(path.join(root, 'node_modules', dep, 'package.json'))) {
    console.error(`"${dep}" is not installed. Run: npm install -D electron electron-builder`);
    process.exit(1);
  }
}

console.log('\n▶ Building UI (vite build)…');
run('npx vite build');

console.log('\n▶ Packaging portable Windows exe (electron-builder)…');
run('npx electron-builder --win portable --x64 --config electron-builder.yml --publish never');

console.log('\n✔ Done. Output is in the release/ folder.');
