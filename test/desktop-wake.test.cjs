const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const {
  ONLINE_POLL_MS,
  createWakeCoordinator,
} = require('../desktop-wake.cjs');

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

test('resume closes stale connections and notifies immediately when already online', async () => {
  const events = [];
  const wake = createWakeCoordinator({
    isOnline: () => true,
    closeConnections: async () => {
      events.push('close');
    },
    notifyResume: (reason) => events.push(`notify:${reason}`),
  });

  wake.onResume();
  await flush();
  assert.deepEqual(events, ['close', 'notify:resume']);
});

test('resume waits for net.isOnline while Wi-Fi re-associates, then notifies on the first online tick', async () => {
  let clock = 10_000;
  let online = false;
  const events = [];
  const timers = [];

  const wake = createWakeCoordinator({
    isOnline: () => online,
    closeConnections: async () => {
      events.push(`close@${clock}`);
    },
    notifyResume: (reason) => events.push(`notify:${reason}@${clock}`),
    now: () => clock,
    setTimeoutFn: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      timers.push(entry);
      return entry;
    },
    clearTimeoutFn: (entry) => {
      if (entry) entry.cleared = true;
    },
  });

  wake.onResume();
  await flush();
  assert.deepEqual(events, ['close@10000']);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, ONLINE_POLL_MS);

  // Still offline at +250ms, +500ms, +750ms, +1000ms
  for (let i = 0; i < 4; i++) {
    clock += ONLINE_POLL_MS;
    timers[timers.length - 1].fn();
  }
  assert.equal(events.length, 1);

  // Wi-Fi comes online at +1250ms -> notifies immediately
  online = true;
  clock += ONLINE_POLL_MS;
  timers[timers.length - 1].fn();
  assert.deepEqual(events, ['close@10000', 'notify:resume@11250']);
});

test('unlock-screen triggers wake after a real lock and coalesces with a recent resume', async () => {
  let clock = 100_000;
  const events = [];
  const wake = createWakeCoordinator({
    isOnline: () => true,
    closeConnections: () => events.push('close'),
    notifyResume: (reason) => events.push(`notify:${reason}`),
    now: () => clock,
  });

  // Brief <5s lock flicker is ignored
  wake.onLockScreen();
  clock += 2_000;
  wake.onUnlockScreen();
  await flush();
  assert.deepEqual(events, []);

  // Real lock >=5s triggers wake
  wake.onLockScreen();
  clock += 12_000;
  wake.onUnlockScreen();
  await flush();
  assert.deepEqual(events, ['close', 'notify:unlock-screen']);

  // Duplicate resume within 1.5s coalesce window is suppressed
  clock += 500;
  wake.onResume();
  await flush();
  assert.deepEqual(events, ['close', 'notify:unlock-screen']);
});

test('main.cjs wires desktop-wake with closeAllConnections and unlock-screen', () => {
  const main = readFileSync(join(__dirname, '..', 'main.cjs'), 'utf8');
  assert.match(main, /require\('\.\/desktop-wake\.cjs'\)/);
  assert.match(main, /closeAllConnections/);
  assert.match(main, /powerMonitor\.on\('lock-screen'/);
  assert.match(main, /powerMonitor\.on\('unlock-screen'/);
});
