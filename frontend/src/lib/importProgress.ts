/**
 * Words for a running import (DunneCorp UI standard v3, §13): what is
 * happening, that it has not hung, and when it will likely finish, from
 * earlier imports on this computer. One function, so the sidebar, the Import
 * page and the queue say the same thing. Help: "import-progress".
 */

import { useEffect, useState } from 'react';
import type { ImportTask } from '../types/domain';

export interface ImportProgressText {
  /** The step running now ("Indexing: batch 3 of 5"). */
  step: string;
  /** Liveness: how long since the pipeline last did something. */
  heartbeat: string | null;
  /** The estimate, or why there is none. */
  estimate: string | null;
  /** The estimate in a few words, for narrow places such as the sidebar. */
  estimateShort: string | null;
  /** Gone quiet for longer than expected: worth the user's attention. */
  quiet: boolean;
  /** What to tell the user when quiet. */
  quietMessage: string | null;
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function describeImportProgress(task: ImportTask, now: number): ImportProgressText {
  const info = task.progressInfo;
  const step = info?.activityDetail || task.stageLabel || task.stageName || 'Working';
  if (!info) return { step, heartbeat: null, estimate: null, estimateShort: null, quiet: false, quietMessage: null };

  const lastMs = info.lastActivityAt ? Date.parse(info.lastActivityAt) : NaN;
  const sinceSec = Number.isFinite(lastMs) ? Math.max(0, (now - lastMs) / 1000) : null;

  let heartbeat: string | null = null;
  if (info.turn) {
    heartbeat = info.turn.state === 'paused' ? 'resume it in Settings, Sharing computers'
      : info.turn.state === 'needs_token' ? 'see Settings, Sharing computers'
      : `waiting ${formatDuration((now - Date.parse(info.turn.since)) / 1000)} so far`;
  } else if (info.waitingForModelSince) {
    const waited = (now - Date.parse(info.waitingForModelSince)) / 1000;
    heartbeat = waited >= 5 ? `waiting ${formatDuration(waited)} so far` : null;
  } else if (sinceSec !== null) {
    heartbeat = sinceSec < 5 ? 'active now' : `last activity ${formatDuration(sinceSec)} ago`;
  }

  // In line for a shared computer it is not stuck, however long that takes.
  const quiet = !info.turn && sinceSec !== null && sinceSec > info.quietAfterSec;
  const quietMessage = quiet
    ? info.waitingForModelSince
      ? `The language model has not answered for ${formatDuration(sinceSec!)}, longer than its time limit. Check that it is running, or cancel and try again.`
      : `No progress for ${formatDuration(sinceSec!)}. The import may be stuck: check the log below, or cancel and try again.`
    : null;

  const e = info.estimate;
  let estimate: string | null = null;
  let estimateShort: string | null = null;
  if (e.reason === 'no_history') {
    estimate = 'First import on this computer: no time estimate yet';
    estimateShort = 'no estimate yet';
  } else if (e.reason === 'size_unknown') {
    estimate = 'Time estimate once the file is read';
    estimateShort = null;
  } else if (typeof e.remainingSec === 'number') {
    const elapsedSinceSnapshot = info.receivedAt && !info.turn ? (now - info.receivedAt) / 1000 : 0;
    const left = e.remainingSec - elapsedSinceSnapshot;
    if (e.stageOverdue || left <= 0) {
      estimate = 'Taking longer than usual on this computer';
      estimateShort = 'longer than usual';
    } else {
      estimate = `About ${formatDuration(left)} left${info.turn ? ' after the wait' : ''}, going by ${plural(e.basisImports, 'earlier import')} here`;
      estimateShort = `about ${formatDuration(left)} left`;
    }
  }

  return { step, heartbeat, estimate, estimateShort, quiet, quietMessage };
}

/** describeImportProgress, re-evaluated every second while a task runs. */
export function useImportProgressText(task: ImportTask | null): ImportProgressText | null {
  const [now, setNow] = useState(() => Date.now());
  const running = Boolean(task && ['initializing', 'processing', 'finalizing'].includes(task.status));
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return task && running ? describeImportProgress(task, now) : null;
}

/**
 * "1 of 3 chapters has no source links yet", for a finished import whose source check did not
 * reach every chapter. Null once a later check has made up for it.
 */
export function missingSourcesText(task: Pick<ImportTask, 'sourceCheck'>): string | null {
  const check = task.sourceCheck;
  if (!check) return null;
  const missing = check.chapters - check.verified;
  if (missing <= 0) return null;
  return `${missing} of ${check.chapters} ${check.chapters === 1 ? 'chapter' : 'chapters'} ${missing === 1 ? 'has' : 'have'} no source links yet`;
}
