'use strict';

/**
 * Exits the backend when the Tauri shell that launched it is gone.
 *
 * On Unix the shell starts each child as its own process-group leader, so a
 * Ctrl+C in the terminal no longer reaches the child, and a shell that dies
 * without running its shutdown (SIGKILL, crash) would leave this process
 * orphaned. The shell passes its PID in DUNNELENS_SUPERVISOR_PID; once the
 * shell exits, this process is re-parented and `process.ppid` stops matching.
 *
 * Does nothing when the variable is unset (`npm start`, tests) or on Windows,
 * where the shell stops children with `taskkill /T` instead.
 */

const SUPERVISOR_PID_ENV = 'DUNNELENS_SUPERVISOR_PID';
const DEFAULT_INTERVAL_MS = 2000;

/**
 * @param {object} [opts]
 * @param {() => void} opts.onOrphaned       Called once when the shell is gone.
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {() => number} [opts.getPpid]      Current parent PID (injectable for tests).
 * @param {string} [opts.platform]
 * @param {number} [opts.intervalMs]
 * @returns {NodeJS.Timeout | null} The polling timer, or null when inactive.
 */
function startParentWatchdog({
  onOrphaned,
  env = process.env,
  getPpid = () => process.ppid,
  platform = process.platform,
  intervalMs = DEFAULT_INTERVAL_MS,
} = {}) {
  if (platform === 'win32' || typeof onOrphaned !== 'function') return null;
  const expected = Number.parseInt(env[SUPERVISOR_PID_ENV] || '', 10);
  if (!Number.isInteger(expected) || expected <= 1) return null;

  let fired = false;
  const check = () => {
    if (fired || getPpid() === expected) return;
    fired = true;
    clearInterval(timer);
    onOrphaned();
  };
  const timer = setInterval(check, intervalMs);
  // Never keep the process alive just for the watchdog.
  if (typeof timer.unref === 'function') timer.unref();
  // The shell may already be gone by the time we start.
  check();
  return timer;
}

module.exports = { startParentWatchdog, SUPERVISOR_PID_ENV };
