import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { CliError } from './errors.js';
import { profilesDir } from './paths.js';

const CANDIDATES = {
  chrome: { id: 'chrome', label: 'Google Chrome', channel: 'chrome' },
  edge: { id: 'edge', label: 'Microsoft Edge', channel: 'msedge' },
  chromium: { id: 'chromium', label: 'Playwright Chromium', channel: undefined }
};

const PERMISSION_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EROFS']);
const PERMISSION_ERROR_PATTERN =
  /\b(?:EPERM|EACCES|EROFS)\b|operation not permitted|permission denied|access is denied|read-only file system|拒绝访问|Lock file can not be created:.*\(0x5\)/i;
const BUSY_ERROR_PATTERN = /ProcessSingleton|already in use|user data directory is already/i;
const SANDBOX_PERMISSION_HINT =
  'This usually happens when jnu-cli runs inside a restricted AI agent sandbox that blocks writes to ~/.jnu-cli (and network/GUI access). Re-run the command outside the sandbox (with unsandboxed permission) or run `jnu-cli auth login` directly in your local terminal.';

export function normalizeBrowser(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (['msedge', 'microsoft-edge'].includes(normalized)) return 'edge';
  if (['google-chrome'].includes(normalized)) return 'chrome';
  if (Object.hasOwn(CANDIDATES, normalized)) return normalized;
  throw new CliError('INVALID_ARGUMENT', `Unsupported browser "${value}". Use chrome, edge or chromium.`);
}

export function isPermissionError(error) {
  const code = String(error?.code ?? error?.cause?.code ?? '').toUpperCase();
  if (PERMISSION_ERROR_CODES.has(code)) return true;
  const message = String(error?.message ?? error ?? '');
  return PERMISSION_ERROR_PATTERN.test(message);
}

export function classifyLaunchError(error, { candidate, userDataDir } = {}) {
  const message = String(error?.message ?? error ?? '');
  const firstLine = message.split('\n')[0] || message;
  const label = candidate?.label ?? 'browser';

  if (isPermissionError(error)) {
    return new CliError(
      'PERMISSION_DENIED',
      `Cannot access or lock the jnu-cli ${label} profile directory (${userDataDir ?? profilesDir()}).`,
      {
        hint: SANDBOX_PERMISSION_HINT,
        details: {
          browser: candidate?.id ?? null,
          userDataDir: userDataDir ?? null,
          error: firstLine
        },
        cause: error
      }
    );
  }

  if (BUSY_ERROR_PATTERN.test(message)) {
    return new CliError('BROWSER_BUSY', `The jnu-cli ${label} profile is already open.`, {
      hint: 'Close the other jnu-cli browser window (or wait for the previous command to finish), then retry.',
      cause: error
    });
  }

  return null;
}

export async function ensureWritableProfileDir(userDataDir, { mkdirImpl = mkdir, openImpl = open, rmImpl = rm } = {}) {
  const probeFile = join(
    userDataDir,
    `.jnu-cli-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  let handle = null;
  try {
    await mkdirImpl(userDataDir, { recursive: true });
    handle = await openImpl(probeFile, 'wx');
  } catch (error) {
    if (isPermissionError(error)) {
      throw new CliError(
        'PERMISSION_DENIED',
        `Cannot write to the jnu-cli browser profile directory (${userDataDir}).`,
        {
          hint: SANDBOX_PERMISSION_HINT,
          details: {
            userDataDir,
            error: String(error?.message ?? error).split('\n')[0]
          },
          cause: error
        }
      );
    }
    throw error;
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
      await rmImpl(probeFile, { force: true }).catch(() => {});
    }
  }
}

export async function importPlaywright() {
  try {
    return await import('playwright');
  } catch (cause) {
    throw new CliError('BACKEND_UNAVAILABLE', 'Playwright is not installed.', {
      hint: 'Reinstall jnu-cli (`npm install --global jnu-cli`) so its playwright dependency is present.',
      cause
    });
  }
}

/**
 * Launch a persistent browser profile dedicated to jnu-cli.
 * Order: explicit option -> JNU_BROWSER -> chrome -> edge -> bundled chromium.
 */
export async function launchProfile({
  browser,
  headless = false,
  playwrightImpl,
  ensureWritableDirImpl = ensureWritableProfileDir
} = {}) {
  const { chromium } = playwrightImpl ?? await importPlaywright();
  const explicit = normalizeBrowser(browser) ?? normalizeBrowser(process.env.JNU_BROWSER);
  const order = explicit ? [explicit] : ['chrome', 'edge', 'chromium'];
  const failures = [];

  for (const id of order) {
    const candidate = CANDIDATES[id];
    const userDataDir = join(profilesDir(), id);
    await ensureWritableDirImpl(userDataDir);
    try {
      const context = await chromium.launchPersistentContext(userDataDir, {
        ...(candidate.channel ? { channel: candidate.channel } : {}),
        headless
      });
      if (!headless) {
        const page = context.pages()[0] ?? await context.newPage();
        await page.bringToFront().catch(() => {});
      }
      return { context, browser: candidate, userDataDir };
    } catch (error) {
      const classified = classifyLaunchError(error, { candidate, userDataDir });
      if (classified) throw classified;
      const message = String(error?.message ?? error);
      failures.push({ browser: id, error: message.split('\n')[0] });
    }
  }

  throw new CliError('BROWSER_UNAVAILABLE', 'No usable browser was found for jnu-cli login.', {
    hint: 'Install Google Chrome or Microsoft Edge, or run `npx playwright install chromium` and retry with `--browser chromium`.',
    details: { tried: failures }
  });
}
