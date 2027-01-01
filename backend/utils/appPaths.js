'use strict';
/**
 * Default app directories, shared by every DunneLens process.
 *
 * The Tauri shell always passes DUNNELENS_DATA_DIR / DUNNELENS_MODEL_DIR (and
 * STORAGE_DIR, DB_PATH, SETTINGS_FILE_PATH), so these defaults only apply when
 * the backend runs standalone. They match Tauri's app_local_data_dir() and the
 * sidecar's platformdirs default (sidecars/python/common.py):
 *   macOS   ~/Library/Application Support/com.dunnecorp.dunnelens
 *   Windows %LOCALAPPDATA%\com.dunnecorp.dunnelens
 *   Linux   $XDG_DATA_HOME/com.dunnecorp.dunnelens (default ~/.local/share)
 */
const os = require('os');
const path = require('path');

const APP_IDENTIFIER = 'com.dunnecorp.dunnelens';

function platformDataBase(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'win32') {
    return env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
  }
  if (platform === 'darwin') {
    return path.posix.join(home, 'Library', 'Application Support');
  }
  const xdg = env.XDG_DATA_HOME;
  return xdg && path.posix.isAbsolute(xdg) ? xdg : path.posix.join(home, '.local', 'share');
}

function defaultDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  return join(platformDataBase(platform, env, home), APP_IDENTIFIER);
}

function dataDir(env = process.env) {
  return env.DUNNELENS_DATA_DIR ? path.resolve(env.DUNNELENS_DATA_DIR) : defaultDataDir();
}

function modelDir(env = process.env) {
  return env.DUNNELENS_MODEL_DIR ? path.resolve(env.DUNNELENS_MODEL_DIR) : path.join(dataDir(env), 'models');
}

module.exports = { APP_IDENTIFIER, defaultDataDir, dataDir, modelDir };
