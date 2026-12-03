'use strict';

/**
 * Coordinates fast, reliable dashboard recovery after OS sleep (`resume`) or screen unlock
 * (`unlock-screen`) in 1904 Desktop:
 *
 * 1. Closes dead pre-sleep HTTP/2 and TCP keep-alive sockets (`session.closeAllConnections()`)
 *    so the renderer's next fetch / EventSource opens a fresh socket instead of hanging 8-20s.
 * 2. Waits briefly for `net.isOnline()` when Wi-Fi is still re-associating on wake, polling
 *    every 250ms (bounded to 6s) before notifying the dashboard.
 * 3. Coalesces rapid `resume` + `unlock-screen` bursts so only one clean wake refresh runs.
 */

const ONLINE_POLL_MS = 250;
const ONLINE_WAIT_MAX_MS = 6_000;
const WAKE_COALESCE_MS = 1_500;
const MIN_LOCK_DURATION_MS = 5_000;

function createWakeCoordinator({
  isOnline,
  closeConnections,
  notifyResume,
  now = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  pollMs = ONLINE_POLL_MS,
  maxWaitMs = ONLINE_WAIT_MAX_MS,
  coalesceMs = WAKE_COALESCE_MS,
  minLockMs = MIN_LOCK_DURATION_MS,
}) {
  let pendingTimer;
  let lastWakeAt = 0;
  let lockedAt = 0;
  let wakeSeq = 0;

  const cancelPending = () => {
    clearTimeoutFn(pendingTimer);
    pendingTimer = undefined;
  };

  const triggerWake = (reason = 'resume') => {
    const current = now();
    if (reason === 'unlock-screen' && lockedAt > 0 && current - lockedAt < minLockMs) {
      lockedAt = 0;
      return false;
    }
    lockedAt = 0;
    if (lastWakeAt > 0 && current - lastWakeAt < coalesceMs) return false;
    lastWakeAt = current;

    cancelPending();
    const seq = ++wakeSeq;

    const dispatchWhenReady = (startedAt) => {
      if (seq !== wakeSeq) return;
      if (isOnline()) {
        notifyResume(reason);
        return;
      }
      if (now() - startedAt >= maxWaitMs) {
        notifyResume(reason);
        return;
      }
      pendingTimer = setTimeoutFn(() => {
        pendingTimer = undefined;
        dispatchWhenReady(startedAt);
      }, pollMs);
    };

    Promise.resolve()
      .then(() => closeConnections?.())
      .catch(() => {})
      .finally(() => {
        dispatchWhenReady(now());
      });

    return true;
  };

  const onSuspend = () => {
    wakeSeq++;
    cancelPending();
  };

  const onLockScreen = () => {
    lockedAt = now();
  };

  const onUnlockScreen = () => triggerWake('unlock-screen');
  const onResume = () => triggerWake('resume');

  return {
    onSuspend,
    onResume,
    onLockScreen,
    onUnlockScreen,
    dispose: () => {
      wakeSeq++;
      cancelPending();
    },
  };
}

module.exports = {
  ONLINE_POLL_MS,
  ONLINE_WAIT_MAX_MS,
  WAKE_COALESCE_MS,
  MIN_LOCK_DURATION_MS,
  createWakeCoordinator,
};
