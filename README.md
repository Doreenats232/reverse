# APK Studio Pro

A reverse-engineering and patching workbench for Android packages: APK, XAPK and APKS.
It is built as a React + Vite UI with an Electron shell for the portable Windows `.exe`.
The engine (streaming ZIP, binary XML, ARSC, DEX index, ELF, Capstone/Keystone WASM) runs in the UI, and heavy operations are delegated to bundled JRE tools when running on the desktop.

## What runs where

| Capability | Browser build (`dist/index.html`) | Desktop `.exe` |
|---|---|---|
| Open APK / XAPK / APKS, streaming central-directory read, lazy 600+ entry tree | Yes (File.slice) | Yes (16 MiB chunked reads through the main process) |
| Filename search and content search (worker thread) | Yes | Yes |
| Extract, replace, delete entries (overlay, undoable) | Yes | Yes |
| Manifest: decode binary XML, edit package / versions / SDK / label / permissions / icon, validated write | Yes | Yes |
| resources.arsc global string editor | Yes | Yes |
| DEX index (classes, methods, API references) | Yes | Yes |
| Smali editor, search (class / method / string), method stubbing, invoke guards | Yes, for imported smali folders | Yes, after baksmali |
| Decompile DEX (baksmali) and re-assemble into the APK (smali) | No, needs the engine | Yes |
| Native .so editor: ELF sections, segments, symbols, JNI exports, hex, strings + xrefs (arm64), Capstone disassembly, Keystone assembly, NOP / return 0 / return void | Yes | Yes |
| One-click patches: API compat scan + stubs, signature checks, root / integrity checks, package clone | Yes (smali edits in memory) | Yes, plus compiled DEX |
| Crash log helper (Java, linker, native tombstone) | Yes, no APK needed | Yes |
| Undo / redo, diff of every change, save / load project | Yes | Yes |
| Build: repack, zipalign, sign with an auto-generated keystore, split re-signing | Repack only (unsigned download) | Yes (uber-apk-signer) |
| apktool decode / rebuild | No | Yes |
| adb install and logcat viewer | No | Yes (USB or WiFi) |

Browser builds cannot compile smali or sign APKs. Those steps need the desktop engine and say so in the UI.

## Stages

1. **Engine, file tree, manifest.** ZIP central directory reader and writer, binary XML and ARSC codec, manifest editor, virtualized explorer.
2. **Smali editor, rebuild, sign.** Monaco editor with smali highlighting, cross-smali search, stubbing, baksmali / smali / uber-apk-signer pipeline, and the workspace backup before any edit.
3. **Native .so editor.** ELF parser, hex view, Capstone and Keystone WASM, function patches, and xref scanning.
4. **Patches and crash helper.** Compat scanner, signature and root patches, package clone, crash analyzer with jump-to-code.

The browser build was verified with headless Chromium: it loads with no console errors, and it opened a generated 602-entry test archive. The Java tools were not executed in this environment, because the sandbox has no Java runtime. Run the desktop build on Windows to exercise the engine.

## Development

```bash
npm install
npm run dev          # browser UI on http://localhost:5173
npm run build        # single-file dist/index.html (also what the .exe loads)
```

## Building the portable Windows .exe

Requirements: Windows 10/11 x64, Node.js 20+, internet access for the one-time tool download.

```bash
npm install -D electron electron-builder   # desktop shell (not in package.json by default)
node scripts/fetch-tools.mjs               # downloads JRE 17, apktool, baksmali/smali 2.5.2, uber-apk-signer, adb
node scripts/build-exe.mjs                 # vite build + electron-builder portable target
```

The output is `release/APK-Studio-Pro-<version>-portable.exe`, a single file. The engine is stored in `resources/tools` and extracted by the portable launcher to a temp folder at start.

To run the desktop shell without packaging:

```bash
npm run build
npx electron electron/main.cjs
```

### Engine layout (`resources/tools`)

```
jre/bin/java.exe, jre/bin/keytool.exe   Temurin 17 JRE
apktool.jar                             decode / rebuild
baksmali.jar, smali.jar                 2.5.2 fat jars (dexlib2 bundled)
uber-apk-signer.jar                     zipalign + v1 / v2 / v3 / v4 signing
platform-tools/adb.exe                  install, logcat (optional)
```

The JRE is started with `-Xmx4g`. Keystore generation uses `keytool`. The keystore is stored in `%APPDATA%\APK Studio Pro\signing`, is created on first build, and uses the password `apkstudio-local`.

## Architecture

```
electron/main.cjs      IPC: file I/O (chunked), dialogs, JRE/adb child processes with live stdout, keytool
electron/preload.cjs   window.apkStudio: the only surface the renderer sees
src/engine/
  zip.ts               streaming ZIP read (EOCD, ZIP64, central directory in 4 MiB chunks), extract, streaming writer with raw copy of untouched entries
  axml.ts              binary XML + string-pool codec; manifest edits; ARSC global pool
  dex.ts               DEX header, strings, types, methods, classes (no bytecode decoding)
  elf.ts               ELF32/64: sections, segments, symbols, JNI exports, strings, arm64 ADRP/ADD and BL xrefs
  asm.ts               Capstone + Keystone WASM loaders; byte-exact presets for NOP / return patches
  smali.ts             method stubbing, invoke / new-instance guards, package rename, API compatibility table
  crash.ts             Java / native crash analyzer
  pipeline.ts          smali → dex → repack → sign; apktool modes; browser smali import
src/state/             project context, undo/redo reducer, log store
src/workers/           content search in a Web Worker
src/ui/                panels: explorer, file, manifest/ARSC, DEX, smali, native, patches, crash, build, diff, console
scripts/               fetch-tools.mjs, build-exe.mjs
```

Project state is immutable snapshots. Original APK bytes are never modified. Changes live in an overlay of replaced / added entries, removed entries, and smali text. Undo and redo swap snapshots. On desktop, the original is streamed to `workspaces/<name>/original/` before any edit.

## Limits and honest notes

- **Huge APKs.** Reading the directory, extracting one entry, and repacking all stream in chunks. Extracting a single deflated entry into memory is capped at 1 GiB, and larger entries are rejected with a message to use the desktop app. Output above 4 GiB needs ZIP64 writing, which is not implemented.
- **Binary XML edits.** Existing attributes can be changed, and permissions can be added and removed. Adding a brand-new attribute needs a resource-ID map, so it is refused with an explanation, and apktool is the path for that.
- **Package clone.** Manifest component names, smali descriptors, and dotted strings are rewritten. Resource XML, `resources.arsc`, and JNI symbol names (`Java_<pkg>_…`) are not, so review those before installing a clone.
- **Compat patcher.** It uses a curated API table in `src/engine/smali.ts`. Extend that table for other APIs.
- **Native xrefs.** ADRP+ADD and BL references are scanned for arm64. Other architectures get disassembly and patching, without xrefs.
- **Keystone / Capstone.** Both are WASM and bundled. The .wasm files are inlined, which makes the single HTML about 17 MB.
- **Signing.** The auto-generated keystore is a local debug-grade key (`ensureKeystore` in `electron/main.cjs`). There is no in-app keystore picker yet. For a release key, point `ensureKeystore` at your `.jks`/`.p12` and its alias and password.
