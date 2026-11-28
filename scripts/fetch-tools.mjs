#!/usr/bin/env node
/**
 * Downloads the offline engine into resources/tools so the portable .exe works without installs:
 *   - Eclipse Temurin JRE 17 (Windows x64)        → resources/tools/jre
 *   - apktool.jar                  (GitHub latest)  → resources/tools/apktool.jar
 *   - baksmali.jar, smali.jar       (smali 2.5.2)    → resources/tools/*.jar  (fat jars)
 *   - uber-apk-signer.jar          (GitHub latest)  → resources/tools/uber-apk-signer.jar
 *   - Android platform-tools (adb)                  → resources/tools/platform-tools
 *
 * Usage:  node scripts/fetch-tools.mjs            (add --force to re-download)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tools = path.join(root, 'resources', 'tools');
const force = process.argv.includes('--force');
fs.mkdirSync(tools, { recursive: true });

const UA = { 'User-Agent': 'apk-studio-pro-fetch', Accept: 'application/vnd.github+json' };

async function download(url, dest) {
  process.stdout.write(`  ↓ ${path.basename(dest)} `);
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': UA['User-Agent'] } });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
  console.log(`(${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);
}

async function latestAsset(repo, match) {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: process.env.GITHUB_TOKEN ? { ...UA, Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : UA });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${repo}`);
  const json = await res.json();
  const asset = (json.assets ?? []).find((a) => match.test(a.name));
  if (!asset) throw new Error(`No matching asset in ${repo} ${json.tag_name}`);
  return asset.browser_download_url;
}

function extractZip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (process.platform === 'win32') {
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${dest}'`], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-q', '-o', zip, '-d', dest], { stdio: 'inherit' });
  }
}

async function main() {
  console.log(`Fetching engine into ${tools}`);

  const jobs = [];
  const want = (p) => force || !fs.existsSync(p);

  // 1) apktool
  const apktool = path.join(tools, 'apktool.jar');
  if (want(apktool)) jobs.push(async () => download(await latestAsset('iBotPeaches/Apktool', /^apktool_[\d.]+\.jar$/), apktool));

  // 2) uber-apk-signer (zipalign + sign, v1-v4 schemes)
  const signer = path.join(tools, 'uber-apk-signer.jar');
  if (want(signer)) jobs.push(async () => download(await latestAsset('patrickfav/uber-apk-signer', /^uber-apk-signer-[\d.]+\.jar$/), signer));

  // 3) baksmali / smali 2.5.2 fat jars (upstream Bitbucket, mirrored on Maven as thin jars only)
  const smaliBase = 'https://bitbucket.org/JesusFreke/smali/downloads';
  const bak = path.join(tools, 'baksmali.jar');
  const sm = path.join(tools, 'smali.jar');
  if (want(bak)) jobs.push(() => download(`${smaliBase}/baksmali-2.5.2.jar`, bak));
  if (want(sm)) jobs.push(() => download(`${smaliBase}/smali-2.5.2.jar`, sm));

  // 4) Android platform-tools (adb)
  const adb = path.join(tools, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  if (want(adb)) {
    jobs.push(async () => {
      const zip = path.join(tools, 'platform-tools.zip');
      await download('https://dl.google.com/android/repository/platform-tools-latest-windows.zip', zip);
      extractZip(zip, tools);
      fs.rmSync(zip, { force: true });
    });
  }

  // 5) Temurin JRE 17 for Windows x64
  const java = path.join(tools, 'jre', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (want(java)) {
    jobs.push(async () => {
      const zip = path.join(tools, 'jre.zip');
      await download('https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jre/hotspot/normal/eclipse?project=jdk', zip);
      const staging = path.join(tools, '_jre');
      fs.rmSync(staging, { recursive: true, force: true });
      extractZip(zip, staging);
      const top = fs.readdirSync(staging).find((d) => fs.existsSync(path.join(staging, d, 'bin')));
      if (!top) throw new Error('JRE archive layout not recognised.');
      fs.rmSync(path.join(tools, 'jre'), { recursive: true, force: true });
      fs.renameSync(path.join(staging, top), path.join(tools, 'jre'));
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(zip, { force: true });
    });
  }

  if (!jobs.length) {
    console.log('All engine files are present. Use --force to re-download.');
    return;
  }
  for (const job of jobs) await job();
  console.log('Done. Next: node scripts/build-exe.mjs');
}

main().catch((e) => {
  console.error(`\nFetch failed: ${e.message}`);
  console.error('Check your internet connection, or place the files in resources/tools manually (see resources/tools/README.txt).');
  process.exit(1);
});
