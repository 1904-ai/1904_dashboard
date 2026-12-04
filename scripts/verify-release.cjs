const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { FuseV1Options, FuseVersion, getCurrentFuseWire } = require('@electron/fuses');
const { parse } = require('yaml');
const { version, productName } = require('../package.json');
const { hash, verifyUpdateAssets } = require('./release-assets.cjs');

// The Electron fuses every signed build must carry, written out here rather than read from
// release.config.cjs so that a change there cannot quietly weaken what this check accepts.
// GrantFileProtocolExtraPrivileges is not listed: the app still needs it on to load its own pages from
// app.asar (see release.config.cjs), and the launch check fails if they cannot load.
const RELEASE_FUSES = {
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  EnableCookieEncryption: true,
};
// How the binary stores a fuse: the character '1' (on) or '0' (off).
const FUSE_ON = '1'.charCodeAt(0);
const FUSE_OFF = '0'.charCodeAt(0);

// Reads the fuse wire from the packaged executable (on a Mac, from its Electron Framework). Release Mac
// builds are single-architecture (checked with lipo below), so the binary has one wire.
async function verifyFuses(executable) {
  const wire = await getCurrentFuseWire(executable);
  assert.equal(wire.version, FuseVersion.V1, `Unexpected Electron fuse wire version ${wire.version}`);
  for (const [name, on] of Object.entries(RELEASE_FUSES)) {
    const state = wire[FuseV1Options[name]];
    assert.equal(state, on ? FUSE_ON : FUSE_OFF,
      `The ${name} fuse must be ${on ? 'on' : 'off'} in the release build, found ${state === undefined ? 'no such fuse' : String.fromCharCode(state)}`);
  }
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed`);
}

function verifyWindowsSignature(path) {
  run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    $sig = Get-AuthenticodeSignature -LiteralPath $env:DESKTOP_VERIFY_PATH
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) { throw 'Expected a valid, timestamped signature' }
    $name = $sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($name -cne $env:DESKTOP_WINDOWS_PUBLISHER) { throw 'Unexpected signing publisher' }
  `], { ...process.env, DESKTOP_VERIFY_PATH: path });
}

async function verify() {
  const config = require('./release.config.cjs');
  const windows = process.platform === 'win32';
  const platform = windows ? 'win' : 'mac';
  const arch = process.arch;
  const dist = resolve(config.directories.output);
  const { name, manifestName, blockmap } = await verifyUpdateAssets(dist, platform, arch);
  const installer = join(dist, name);

  const temp = mkdtempSync(join(tmpdir(), '1904-desktop-verify-'));
  try {
    let executable;
    let resources;
    if (windows) {
      const bundle = join(dist, 'win-unpacked');
      executable = join(bundle, `${productName}.exe`);
      resources = join(bundle, 'resources');
      verifyWindowsSignature(installer);
      verifyWindowsSignature(executable);
    } else {
      run('ditto', ['-x', '-k', installer, temp]);
      const bundle = join(temp, `${productName}.app`);
      executable = join(bundle, 'Contents', 'MacOS', productName);
      resources = join(bundle, 'Contents', 'Resources');
      run('codesign', ['--verify', '--deep', '--strict', bundle]);
      const entitlements = spawnSync('codesign', ['-d', '--entitlements', ':-', bundle], { encoding: 'utf8' });
      assert.equal(entitlements.status, 0, 'codesign entitlements check failed');
      assert.ok(entitlements.stdout.includes('<key>com.apple.security.device.audio-input</key>'),
        'Signed Mac app is missing the com.apple.security.device.audio-input entitlement');
      run('xcrun', ['stapler', 'validate', bundle]);
      run('spctl', ['--assess', '--type', 'execute', bundle]);
      const binary = spawnSync('lipo', ['-archs', executable], { encoding: 'utf8' });
      assert.equal(binary.status, 0);
      assert.equal(binary.stdout.trim(), arch === 'arm64' ? 'arm64' : 'x86_64');
    }

    const update = parse(readFileSync(join(resources, 'app-update.yml'), 'utf8'));
    assert.equal(update.provider, config.publish.provider);
    assert.equal(update.owner, config.publish.owner);
    assert.equal(update.repo, config.publish.repo);
    if (windows) assert.ok(update.publisherName?.includes(process.env.DESKTOP_WINDOWS_PUBLISHER));
    await verifyFuses(executable);
    run(process.execPath, [join(__dirname, 'smoke-release.cjs'), executable]);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }

  const staged = resolve('release-output', platform, arch);
  mkdirSync(staged, { recursive: true });
  const files = [name, manifestName, blockmap];
  const checksums = [];
  for (const file of files) {
    copyFileSync(join(dist, file), join(staged, file));
    checksums.push(`${await hash(join(staged, file), 'sha256', 'hex')}  ${file}`);
  }
  writeFileSync(join(staged, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`);
  console.log(`Verified and staged ${platform}/${arch} ${version}`);
}

if (require.main === module) {
  verify().catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { RELEASE_FUSES, verifyFuses };
