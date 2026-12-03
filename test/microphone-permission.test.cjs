const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createMicrophonePermission } = require('../microphone-permission.cjs');

const root = join(__dirname, '..');

function requestOnce(mic, stillTrusted = () => true) {
  return new Promise(resolve => mic.request(stillTrusted, resolve));
}

test('macOS granted status allows checks and grants requests without prompting', async () => {
  let prompts = 0;
  const mic = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: kind => { assert.equal(kind, 'microphone'); return 'granted'; },
      askForMediaAccess: async () => { prompts++; return true; },
    },
  });
  assert.equal(mic.check(), true);
  assert.equal(await requestOnce(mic), true);
  assert.equal(prompts, 0);
});

test('macOS not-determined fails synchronous check and prompts on request', async () => {
  let prompts = 0;
  const mic = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: () => 'not-determined',
      askForMediaAccess: async kind => { assert.equal(kind, 'microphone'); prompts++; return true; },
    },
  });
  assert.equal(mic.check(), false);
  assert.equal(await requestOnce(mic), true);
  assert.equal(prompts, 1);
});

test('macOS denied and restricted statuses fail check and deny request without prompting', async () => {
  for (const status of ['denied', 'restricted']) {
    let prompts = 0;
    const mic = createMicrophonePermission({
      platform: 'darwin',
      systemPreferences: {
        getMediaAccessStatus: () => status,
        askForMediaAccess: async () => { prompts++; return true; },
      },
    });
    assert.equal(mic.check(), false);
    assert.equal(await requestOnce(mic), false);
    assert.equal(prompts, 0);
  }
});

test('macOS prompt denial, error, or navigation revokes grant; concurrent prompts deduplicate', async () => {
  let prompts = 0;
  let resolvePrompt;
  const mic = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: () => 'not-determined',
      askForMediaAccess: () => new Promise(resolve => { prompts++; resolvePrompt = resolve; }),
    },
  });
  let trusted = true;
  const first = requestOnce(mic, () => trusted);
  const second = requestOnce(mic, () => true);
  assert.equal(prompts, 1);
  trusted = false;
  resolvePrompt(true);
  assert.equal(await first, false);
  assert.equal(await second, true);

  const denied = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: () => 'not-determined',
      askForMediaAccess: async () => false,
    },
  });
  assert.equal(await requestOnce(denied), false);

  const failing = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: () => 'not-determined',
      askForMediaAccess: async () => { throw new Error('tcc unavailable'); },
    },
  });
  assert.equal(await requestOnce(failing), false);
});

test('untrusted callers are denied immediately and non-macOS platforms allow trusted requests', async () => {
  let checked = 0;
  const mac = createMicrophonePermission({
    platform: 'darwin',
    systemPreferences: {
      getMediaAccessStatus: () => { checked++; return 'granted'; },
    },
  });
  assert.equal(await requestOnce(mac, () => false), false);
  assert.equal(checked, 0);

  const win = createMicrophonePermission({ platform: 'win32' });
  assert.equal(win.check(), true);
  assert.equal(await requestOnce(win, () => true), true);
  assert.equal(await requestOnce(win, () => false), false);
});

test('macOS packaging declares audio-input Hardened Runtime entitlements and wires main.cjs', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.build.mac.extendInfo?.NSMicrophoneUsageDescription);
  assert.ok(pkg.build.mac.entitlements, 'build.mac.entitlements must be configured');
  assert.equal(pkg.build.mac.entitlementsInherit, pkg.build.mac.entitlements);
  const plist = readFileSync(join(root, pkg.build.mac.entitlements), 'utf8');
  assert.match(plist, /<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\/>/);
  assert.match(plist, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/);

  const verifyRelease = readFileSync(join(root, 'scripts', 'verify-release.cjs'), 'utf8');
  assert.match(verifyRelease, /com\.apple\.security\.device\.audio-input/);

  const main = readFileSync(join(root, 'main.cjs'), 'utf8');
  assert.match(main, /microphonePermission\.check\(\)/);
  assert.match(main, /microphonePermission\.request\(/);
});
