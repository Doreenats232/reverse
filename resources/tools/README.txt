APK Studio Pro - bundled engine (packaged into the portable .exe)

Populate this folder with:
  jre/bin/java.exe, jre/bin/keytool.exe   Temurin JRE 17 (Windows x64)
  apktool.jar                             iBotPeaches/Apktool
  baksmali.jar, smali.jar                 smali 2.5.2 (fat jars)
  uber-apk-signer.jar                     patrickfav/uber-apk-signer (zipalign + v1-v4 signing)
  platform-tools/adb.exe                  Android platform-tools (optional, for install / logcat)

Automatic:   node scripts/fetch-tools.mjs
Manual:      download the files above, then run node scripts/build-exe.mjs

This folder is excluded from git (see .gitignore) because the binaries are large.
