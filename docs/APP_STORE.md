# App Store and TestFlight builds

DunneLens is open source under AGPL-3.0 (`NOTICE.md`) and is **not distributed through the App Store**. The App Store's terms of use add restrictions that the AGPL forbids, and in 2026-12 we chose the AGPL over store distribution. PyMuPDF (AGPL) and eSpeak NG (GPL) are bundled on the same terms.

On macOS DunneLens is released only as notarized Developer ID DMGs from `npm run build:release`: Apple silicon, and Intel with `--arch x64` (`docs/INTEL_MAC.md`). Its source is published as the AGPL requires.

The store builds on this page are kept for **internal testing within the team only**. Nobody outside the team gets one:

- **Mac App Store / TestFlight:** a sandboxed `.pkg` from `build.mjs --mas`, used to check that the app works inside the sandbox.
- **iPad/iPhone reader companion:** an App Store `.ipa` for TestFlight. Without the App Store the companion has no public release. People can build it themselves from source.

## Mac: `build.mjs --mas`

```bash
MAS_APP_IDENTITY=<"Apple Distribution: …" or its hash> \
MAS_INSTALLER_IDENTITY=<"3rd Party Mac Developer Installer: …"> \
MAS_PROVISION_PROFILE=/path/to/DunneLens_Mac_App_Store.provisionprofile \
node scripts/build/build.mjs --mas [--build-number N] [--skip sidecar]
```

The output is `src-tauri/target/release/bundle/mas/DunneLens_<version>_<build>_mas.pkg`. Upload it with Apple's Transporter app.

Every upload of a given version needs a higher build number. `--build-number` sets `CFBundleVersion`; without it, the version itself is used.

**What differs from the Developer ID build:**
- **App Sandbox.**
  - The app is signed with `src-tauri/entitlements.mas.plist`, which grants:
    - loopback servers and outbound network;
    - files the user picks;
    - Downloads, for "Send to tablet or phone" and the DunneNote export.
  - Every executable the app launches (node, the sidecar, `dunnelens-notebook`, `torch_shm_manager`) gets `entitlements.mas-child.plist`, which holds only `app-sandbox` and `inherit`. Apple requires exactly those two on such helpers.
  - The application and team identifiers are read from the profile at sign time. They are never committed.
- **No private macOS API.**
  - `tauri.mas.conf.json` turns off `macOSPrivateApi`, and the Cargo feature `mas` builds the window opaque, without Sidebar vibrancy. The frontend then paints its solid sidebar colour.
  - The build restores `Cargo.toml` and `Cargo.lock` after the Tauri CLI rewrites them.
  - wry still contains the `drawsBackground` key, but only uses it for transparent or custom-background windows, which this build doesn't have.
- **No single-instance plugin.** Its socket in `/tmp` is denied by the sandbox. LaunchServices already sends a second launch to the running app.
- **The library lives in the container:** `~/Library/Containers/com.dunnecorp.dunnelens/Data/Library/Application Support/com.dunnecorp.dunnelens`. Models live there too, on the boot disk, about 4–5 GB once downloaded.
  - The store build starts with an empty library (a decision made on 2026-12-02); nothing is migrated from the Developer ID app.
  - API keys must be entered again: the Developer ID app's keychain items belong to a different signature.
  - **Backlog:** a "Choose model folder" setting, using a security-scoped bookmark passed to the children as `DUNNELENS_MODEL_DIR`, so the store build can keep its models off the boot disk.
- **No hardened runtime and no notarization.** The store signs the app itself. The torch `protoc` build tools are left out of the app.

**Expected sandbox denials** (harmless):
- `process-info-listpids`: the stale-PID sweep after a crash can't see other processes.
- The sidecar's OpenSSL looking for Homebrew's `openssl.cnf`.
- WebKit's Safe Browsing lookup.

### Testing the sandbox on this Mac: `--mas-local`

A store-signed app only runs once installed from TestFlight. To test the sandbox locally, build with an Apple Development identity:

```bash
MAS_LOCAL_IDENTITY=<"Apple Development: …" or its hash> node scripts/build/build.mjs --mas-local --only sign,bundle
```

**Don't sign ad hoc:** macOS refuses an ad-hoc sandboxed app, and the process hangs before `main`. Watch for denials with `/usr/bin/log show --last 5m --predicate 'sender == "Sandbox"'`.

The test writes its container, models included, to the boot disk. Delete `~/Library/Containers/com.dunnecorp.dunnelens` afterwards.

### One-time account setup

1. Create an **Apple Distribution** certificate (Xcode → Settings → Accounts → Manage Certificates).
2. Create a **Mac App Store Connect** provisioning profile for `com.dunnecorp.dunnelens` (developer portal → Profiles). Profiles are git-ignored because they carry the team ID.
3. Add the macOS platform to the app record in App Store Connect.

## iPad/iPhone: App Store `.ipa`

```bash
APPLE_DEVELOPMENT_TEAM=<team> npx tauri ios build --target aarch64 --export-method app-store-connect
```

If the export fails with `Copy failed`, Homebrew's `rsync` is first on the PATH. Xcode's packaging step needs Apple's `/usr/bin/rsync`, so put `/usr/bin` first and re-export the archive in `src-tauri/gen/apple`:

```bash
PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH xcodebuild -exportArchive \
  -archivePath build/dunnelens_iOS.xcarchive -exportPath build/store-export \
  -exportOptionsPlist <plist: method app-store-connect, signingStyle automatic, teamID> \
  -allowProvisioningUpdates
```

`src-tauri/Info.ios.plist` declares `ITSAppUsesNonExemptEncryption = false`: the reader makes no network connections.
