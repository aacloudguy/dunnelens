# Model folder

Settings → Models → **Model folder** chooses where the reading models live (BGE-M3, the reranker,
Kokoro: about 4.6 GB). It exists mainly for the Mac App Store build, whose sandbox would otherwise
keep the models in its container on the boot disk; it works the same in every desktop build. The
user-facing explanation is the Help topic `model-folder` (`frontend/src/content/help.json`).

## Which folder a launch uses

The shell decides before it starts the children, and passes the folder to both as
`DUNNELENS_MODEL_DIR` (`src-tauri/src/model_folder.rs`, `resolve`):

1. `$DUNNELENS_MODEL_DIR` in the shell's environment (dev: the models on the external disk). The
   setting cannot change it, and Settings says so.
2. The saved choice, `<data dir>/model-folder.json`:
   `{ "path": <model folder>, "chosen": <folder the user picked>, "bookmark": <hex> }`.
   On macOS `bookmark` is a security-scoped bookmark of `chosen`; resolving it and calling
   `startAccessingSecurityScopedResource` is what lets the sandboxed app open the folder again.
   The children start after that and inherit the access. If the folder was renamed or moved on its
   disk, the bookmark follows it, and the shell saves the new place with a fresh bookmark
   (`remember_moved`), so Settings shows it and later launches do not depend on the old bookmark.
3. The default, `<data dir>/models`.

**A saved folder that is not there** (a disk not connected) is never created and never filled.
The shell shows a dialog before the children start: *Choose Folder…*, *Use Default Folder* (the
models must then be downloaded again) or *Try Again*. Nothing downloads in the meantime. (User
decision, 2026-12-02.)

## Choosing a folder

- **Target.** The picked folder itself when it is empty (Finder's `.DS_Store` aside) or already a
  model folder (`manifest.lock.json`); otherwise `DunneLens Models` inside it.
- **Refused:** the same folder, a folder inside the current one or containing it, and a disk
  without room for the models plus 512 MB.
- **Moving** (user decision, 2026-12-02: move, not re-download). Every file is copied as
  `<name>.dlpart`, synced and renamed; files already in the target with the same size are not
  copied again. Only when every copy succeeded is the choice saved, and only then are the old
  copies deleted (and the folders they leave empty, never the old model folder itself). If the
  copy or the save fails, the copies made so far are removed, nothing is deleted from the old
  folder, and the setting is unchanged: the folder the next launch opens always holds the models.
  (Until session 45 the old copies were deleted first, so a failed save left the setting
  pointing at a folder that had just been emptied.)
- **Downloads and moves never overlap.** Node refuses a move while a download runs (409
  `DOWNLOADING`, `settingsRoutes.js`), and once a move starts it holds downloads
  (`resourceManager.holdDownloads`, 409 `MODELS_MOVING`) until the restart; a move that fails or
  never starts releases the hold (the next status read sees the job state).
- **Restart.** The children read the folder when they start, so the page offers *Restart now*
  (`app.request_restart()`, which shuts the children down and releases the single-instance lock).
  Until then the running sidecar still points at the old folder, whose files are gone: a model it
  has not loaded yet fails to load, which is why the page asks for the restart straight away.
- **The first load after a move is slower.** The sidecar's integrity cache
  (`.integrity-cache.json`, `sidecars/python/security/integrity.py`) is keyed by absolute path and
  file identity, so every copied file is hashed against `models.json` once more on its first load.
  That is intended: the copy is verified where it now lives.
- **Use default** moves the models back to `<data dir>/models` and deletes the setting.

## Where the user chooses

- **Settings → Models** (`components/settings/ModelFolderSection.tsx`): the folder in use and
  where it comes from, *Choose…*, *Use default* (only for a chosen folder), the move's progress,
  *Restart now*, or why a move failed.
- **The start page's model step** (`components/start/StepModels.tsx`, `ModelFolderChoice`), before
  anything is downloaded. Settings cannot be reached until the models are installed, and on a
  nearly full disk they should never land in the default folder first. With nothing to move the
  choice is saved at once; after the restart DunneLens finds models already in that folder or
  downloads into it. While a change waits for the restart, *Download the models* is disabled, so
  nothing fills the old folder.
- **Known gap:** reloading the page between a finished move and the restart shows the start page
  (the running backend still checks the old, now empty folder). Its *Restart now* still works.

## How the page reaches the shell

The webview gets no new IPC permission. Node and the shell already share a private stdio channel
for the keychain (`desktop.rs`, "OS keychain bridge"); shell requests use it with their own
sentinel:

```
Node → shell (stdout)  __DUNNELENS_SHELL__ {"id":3,"op":"choose-model-folder"}
shell → Node (stdin)   {"id":3,"channel":"shell","ok":true,"dir":…,"source":"saved","defaultDir":…,"job":{…}}
```

Ops: `model-folder` (status), `choose-model-folder` (shows the picker, starts the move),
`default-model-folder`, `restart`. Errors carry `code`: `CANCELLED`, `REFUSED`, `BUSY`,
`NOT_READY`. The keychain client ignores any line with a `channel`, so the two clients never take
each other's replies (`backend/services/settings/shellClient.js`, `keychainClient.js`).

Routes (`backend/routes/settingsRoutes.js`): `GET /api/settings/model-folder`,
`POST /api/settings/model-folder {"action":"choose"|"default"}`, `POST /api/settings/restart`.
Without the shell (`npm start`, tests) GET reports the folder in use with `canChoose: false` and
the POSTs answer 409.

## Sandbox

`entitlements.mas.plist` has `files.user-selected.read-write` (the picker grants access to the
chosen folder for this run) and `files.bookmarks.app-scope` (the bookmark that brings it back at the
next launch). The children's `entitlements.mas-child.plist` only inherits.

## Verified in the sandbox (2026-12-02, `--mas-local`)

Picking an empty folder on the external disk from the start page saved it with its bookmark;
*Restart now* relaunched with it; after a relaunch Node found the models there and the sidecar
loaded BGE-M3 and embedded a book (no sandbox denials). A renamed folder was followed. With the
folder deleted the launch showed *Model folder not found*, started nothing, and *Choose Folder…*
from that dialog led to a working launch. The first load after a move re-hashed BGE-M3 over USB
in about 7 minutes.

## Tests

- Rust (`cargo test model_folder`): launch precedence, a renamed folder is followed and saved
  again, a missing folder is reported and not created, a damaged setting means the default, the target rule, refused moves, a complete move
  (the choice is saved before anything is deleted), a failed copy and a failed save that both
  keep the old models.
- Node (`f_model_folder_test.js`): the shell client, the keychain client ignoring shell replies,
  the routes with and without a shell.
