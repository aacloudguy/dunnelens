#!/usr/bin/env node
/**
 * Applies DunneLens's own pieces to the Android project `tauri android init` generates
 * (src-tauri/gen/android, not committed). Safe to run again. Run it after every init:
 *
 *   npm run android:init    (init, then this script, then the icons)
 *
 * - MainActivity.kt from src-tauri/mobile/android/: light status-bar icons over the navy
 *   toolbar band, and "Open with DunneLens" (copies a shared content:// file into the inbox).
 * - Read aloud with Android's own voice: MainActivity.kt bridges TextToSpeech to the page,
 *   and the manifest declares the TTS_SERVICE query, without which Android 11+ hides the
 *   speech engine from the app.
 * - Intent filters so Files and Share sheets offer DunneLens for a .dunnelens file. Android
 *   has no MIME type for .dunnelens, so Files reports it as application/octet-stream (or
 *   application/zip when it sniffs the content); DunneLens is offered for those, and the
 *   importer rejects a file that is not a bundle.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAIN = path.join(ROOT, 'src-tauri/gen/android/app/src/main');
if (!fs.existsSync(MAIN)) {
  console.error('patch-android: no src-tauri/gen/android yet; run `npx tauri android init --ci` first.');
  process.exit(1);
}

const activity = path.join(MAIN, 'java/com/dunnecorp/dunnelens/MainActivity.kt');
fs.copyFileSync(path.join(ROOT, 'src-tauri/mobile/android/MainActivity.kt'), activity);

const MARK = '<!-- DunneLens: Open with DunneLens (tools/mobile/patch-android.mjs) -->';
const FILTERS = `            ${MARK}
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:mimeType="application/octet-stream" />
                <data android:mimeType="application/zip" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="application/octet-stream" />
                <data android:mimeType="application/zip" />
            </intent-filter>
`;
const manifestPath = path.join(MAIN, 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
if (!manifest.includes(MARK)) {
  const at = manifest.indexOf('        </activity>');
  if (at < 0) {
    console.error('patch-android: AndroidManifest.xml has no </activity> to add the intent filters to.');
    process.exit(1);
  }
  manifest = manifest.slice(0, at) + FILTERS + manifest.slice(at);
  fs.writeFileSync(manifestPath, manifest);
}
const TTS_MARK = '<!-- DunneLens: read aloud (tools/mobile/patch-android.mjs) -->';
const TTS_QUERY = `    ${TTS_MARK}
    <queries>
        <intent>
            <action android:name="android.intent.action.TTS_SERVICE" />
        </intent>
    </queries>
`;
if (!manifest.includes(TTS_MARK)) {
  const at = manifest.indexOf('    <application');
  if (at < 0) {
    console.error('patch-android: AndroidManifest.xml has no <application> to add the speech query before.');
    process.exit(1);
  }
  manifest = manifest.slice(0, at) + TTS_QUERY + manifest.slice(at);
  fs.writeFileSync(manifestPath, manifest);
}
console.log('patch-android: MainActivity.kt, the intent filters and the speech query are in place.');
