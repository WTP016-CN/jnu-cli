import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  classifyLaunchError,
  ensureWritableProfileDir,
  isPermissionError,
  launchProfile
} from '../src/lib/browser.js';
import { CliError, exitCodeFor } from '../src/lib/errors.js';

const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'jnu-cli-browser-test-'));

test.after(() => {
  rmSync(TEMP_ROOT, { recursive: true, force: true });
});

test('isPermissionError distinguishes sandbox/permission failures from genuine ProcessSingleton busy errors', () => {
  const winChineseSandboxError = new Error(
    'browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.\n'
    + '  - [pid=36056][err] [36056:17536:ERROR:chrome\\browser\\process_singleton_win.cc:288] Lock file can not be created: 拒绝访问。 (0x5)\n'
    + '  - [pid=36056][err] [36056:17536:ERROR:chrome\\app\\chrome_main_delegate.cc:634] Failed to create a ProcessSingleton for your profile directory.'
  );
  assert.equal(isPermissionError(winChineseSandboxError), true);

  const winEnglishSandboxError = new Error(
    'browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.\n'
    + '  - Lock file can not be created: Access is denied. (0x5)'
  );
  assert.equal(isPermissionError(winEnglishSandboxError), true);

  const winLocalized0x5Error = new Error(
    'browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.\n'
    + '  - Lock file can not be created: Zugriff verweigert (0x5)'
  );
  assert.equal(isPermissionError(winLocalized0x5Error), true);

  const epermError = Object.assign(new Error("EPERM: operation not permitted, mkdir 'C:\\Users\\demo\\.jnu-cli\\profiles\\msedge'"), {
    code: 'EPERM'
  });
  assert.equal(isPermissionError(epermError), true);

  const eaccesError = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  assert.equal(isPermissionError(eaccesError), true);

  const genuineBusyError = new Error(
    'browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory. '
    + 'This usually means that the profile is already in use by another instance of Chromium.'
  );
  assert.equal(isPermissionError(genuineBusyError), false);
});

test('classifyLaunchError maps sandboxed ProcessSingleton to PERMISSION_DENIED and real busy profile to BROWSER_BUSY', () => {
  const candidate = { id: 'chrome', label: 'Google Chrome', channel: 'chrome' };
  const userDataDir = join(TEMP_ROOT, 'profiles', 'chrome');

  const sandboxed = classifyLaunchError(
    new Error(
      'Failed to create a ProcessSingleton for your profile directory.\n'
      + 'Lock file can not be created: 拒绝访问。 (0x5)'
    ),
    { candidate, userDataDir }
  );
  assert.ok(sandboxed instanceof CliError);
  assert.equal(sandboxed.code, 'PERMISSION_DENIED');
  assert.equal(exitCodeFor(sandboxed.code), 4);
  assert.match(sandboxed.hint, /sandbox/i);
  assert.equal(sandboxed.details.userDataDir, userDataDir);

  const busy = classifyLaunchError(
    new Error('Failed to create a ProcessSingleton for your profile directory. This usually means that the profile is already in use.'),
    { candidate, userDataDir }
  );
  assert.ok(busy instanceof CliError);
  assert.equal(busy.code, 'BROWSER_BUSY');
  assert.equal(exitCodeFor(busy.code), 6);

  const missing = classifyLaunchError(
    new Error("Executable doesn't exist at /path/to/chrome"),
    { candidate, userDataDir }
  );
  assert.equal(missing, null);
});

test('ensureWritableProfileDir verifies writability cleanly and maps EPERM/EACCES to PERMISSION_DENIED', async () => {
  const writableDir = join(TEMP_ROOT, 'writable-profile');
  await ensureWritableProfileDir(writableDir);
  assert.deepEqual(readdirSync(writableDir), []);

  await assert.rejects(
    () => ensureWritableProfileDir(join(TEMP_ROOT, 'blocked-mkdir'), {
      mkdirImpl: async () => {
        throw Object.assign(new Error('EPERM: operation not permitted, mkdir'), { code: 'EPERM' });
      }
    }),
    (err) => err instanceof CliError && err.code === 'PERMISSION_DENIED' && /sandbox/i.test(err.hint)
  );

  await assert.rejects(
    () => ensureWritableProfileDir(join(TEMP_ROOT, 'blocked-open'), {
      mkdirImpl: async () => {},
      openImpl: async () => {
        throw Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' });
      }
    }),
    (err) => err instanceof CliError && err.code === 'PERMISSION_DENIED' && /sandbox/i.test(err.hint)
  );
});

test('launchProfile fails fast with PERMISSION_DENIED on sandbox errors and preserves BROWSER_BUSY / BROWSER_UNAVAILABLE', async () => {
  const previousHome = process.env.JNU_CLI_HOME;
  process.env.JNU_CLI_HOME = join(TEMP_ROOT, 'cli-home');
  try {
    let launchCalled = false;
    await assert.rejects(
      () => launchProfile({
        browser: 'chrome',
        playwrightImpl: {
          chromium: {
            launchPersistentContext: async () => {
              launchCalled = true;
              throw new Error('should not be called when directory is not writable');
            }
          }
        },
        ensureWritableDirImpl: async () => {
          throw new CliError('PERMISSION_DENIED', 'Cannot write profile dir.', { hint: 'Run outside sandbox.' });
        }
      }),
      (err) => err instanceof CliError && err.code === 'PERMISSION_DENIED'
    );
    assert.equal(launchCalled, false);

    await assert.rejects(
      () => launchProfile({
        browser: 'chrome',
        ensureWritableDirImpl: async () => {},
        playwrightImpl: {
          chromium: {
            launchPersistentContext: async () => {
              throw new Error(
                'Failed to create a ProcessSingleton for your profile directory.\n'
                + 'Lock file can not be created: 拒绝访问。 (0x5)'
              );
            }
          }
        }
      }),
      (err) => err instanceof CliError && err.code === 'PERMISSION_DENIED'
    );

    await assert.rejects(
      () => launchProfile({
        browser: 'chrome',
        ensureWritableDirImpl: async () => {},
        playwrightImpl: {
          chromium: {
            launchPersistentContext: async () => {
              throw new Error('Failed to create a ProcessSingleton for your profile directory.');
            }
          }
        }
      }),
      (err) => err instanceof CliError && err.code === 'BROWSER_BUSY'
    );

    const tried = [];
    await assert.rejects(
      () => launchProfile({
        ensureWritableDirImpl: async () => {},
        playwrightImpl: {
          chromium: {
            launchPersistentContext: async (_dir, opts) => {
              tried.push(opts.channel ?? 'chromium');
              throw new Error('Browser executable not found');
            }
          }
        }
      }),
      (err) => err instanceof CliError && err.code === 'BROWSER_UNAVAILABLE'
    );
    assert.deepEqual(tried, ['chrome', 'msedge', 'chromium']);
  } finally {
    if (previousHome === undefined) delete process.env.JNU_CLI_HOME;
    else process.env.JNU_CLI_HOME = previousHome;
  }
});
