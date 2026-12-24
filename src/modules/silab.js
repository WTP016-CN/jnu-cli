import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { launchProfile } from '../lib/browser.js';
import { exportSession, hydrateContextCookies } from '../lib/browser-sso.js';
import { hasCasSession, isJnuHost } from '../lib/cas.js';
import { CliError } from '../lib/errors.js';
import { cliHome, statePath as mainStatePath } from '../lib/paths.js';
import { loadState } from '../lib/state.js';

export const SILAB_URL = 'https://silab.jnu.edu.cn';
export const SILAB_LOGIN_URL = SILAB_URL;

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const SILAB_HOST = 'silab.jnu.edu.cn';

/**
 * Open SILab and save cookies after the user finishes login and closes the
 * browser. Hydrates existing unified-auth cookies from session.json first so
 * an active ICAS session can sign in without re-entering credentials, and
 * syncs cookies back to both session.json and silab-session.json.
 */
export async function login({ browser, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  if (isMockMode()) {
    return {
      saved: true,
      browser: 'mock',
      entryUrl: SILAB_LOGIN_URL,
      cookieCount: 1,
      savedAt: new Date().toISOString(),
      statePath: silabStatePath(),
      backend: 'mock',
      note: 'Mock mode: no browser was launched and no session file was written.'
    };
  }

  const statePath = silabStatePath();
  const existingMain = await loadState();
  const existingSilab = await loadSilabState();
  const launched = await launchProfile({
    browser: browser ?? process.env.JNU_BROWSER ?? existingMain?.browser ?? existingSilab?.browser,
    headless: false
  });
  const { context } = launched;
  let closed = false;
  let silabCookies = [];
  let allJnuCookies = [];

  context.once('close', () => {
    closed = true;
  });

  process.stderr.write(
    `Opened ${launched.browser.label} on ${SILAB_URL}. Complete JNU unified-auth login after redirection, ` +
    `then close the window to save the session (timeout ${Math.round(timeoutMs / 1000)}s).\n`
  );

  try {
    await context.clearCookies?.({ domain: SILAB_HOST }).catch(() => {});
    const seedCookies = mergeCookies(existingSilab?.cookies ?? [], existingMain?.cookies ?? []);
    if (seedCookies.length > 0) {
      await hydrateContextCookies(context, { cookies: seedCookies }, { excludeHost: SILAB_HOST });
    }
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(SILAB_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const deadline = Date.now() + timeoutMs;
    while (!closed && Date.now() < deadline) {
      const captured = await readContextCookies(context);
      if (captured.length > 0) {
        allJnuCookies = mergeCookies(allJnuCookies, captured.filter(isJnuCookie));
        silabCookies = mergeCookies(silabCookies, captured.filter(cookieAppliesToSilab));
      }
      if (!closed) await sleep(1000);
    }
    if (!closed) {
      throw new CliError(
        'AUTH_LOGIN_TIMEOUT',
        `SILab login did not finish within ${Math.round(timeoutMs / 1000)} seconds.`,
        {
          hint: 'Run `jnu-cli silab login` again (use `--timeout <seconds>` for more time).'
        }
      );
    }
  } finally {
    await context.close().catch(() => {});
  }

  const validSilabCookies = filterValidCookies(silabCookies);
  const validAllJnuCookies = filterValidCookies(allJnuCookies);
  if (validSilabCookies.length === 0 && !hasCasSession(validAllJnuCookies)) {
    throw new CliError(
      'AUTH_LOGIN_INCOMPLETE',
      'The SILab browser was closed before any applicable cookies were set.',
      {
        hint: 'Run `jnu-cli auth login` or `jnu-cli silab login` again and finish the JNU unified-auth login in the browser.'
      }
    );
  }

  const savedAt = new Date().toISOString();
  await saveSilabState({
    version: 1,
    savedAt,
    browser: launched.browser.id,
    cookies: validSilabCookies,
    origins: []
  });

  if (validAllJnuCookies.length > 0) {
    await exportSession(
      {
        storageState: async () => ({ cookies: validAllJnuCookies, origins: [] })
      },
      launched.browser.id,
      {
        service: 'silab',
        targetHost: SILAB_HOST,
        replaceAll: false
      }
    );
  }

  return {
    saved: true,
    browser: launched.browser.id,
    entryUrl: SILAB_LOGIN_URL,
    cookieCount: validSilabCookies.length,
    savedAt,
    statePath,
    sessionPath: mainStatePath(),
    casSession: hasCasSession(validAllJnuCookies),
    note: 'SILab authentication was not probed; `silab status` reports whether valid SILab or ICAS cookies are saved.'
  };
}

/**
 * Check locally saved SILab and unified-auth (ICAS) cookie state across
 * session.json and legacy silab-session.json. Deliberately makes no network
 * request because the real SILab status endpoint is not yet captured.
 */
export async function status() {
  const legacyPath = silabStatePath();
  const unifiedPath = mainStatePath();
  const mockSuffix = isMockMode() ? { backend: 'mock' } : {};

  const mainState = await loadState();
  const silabState = await loadSilabState();

  const validMainCookies = filterValidCookies(mainState?.cookies ?? []);
  const validSilabStateCookies = filterValidCookies(silabState?.cookies ?? []);

  const mainExactSilab = validMainCookies.filter(isExactSilabCookie);
  const legacyExactSilab = validSilabStateCookies.filter(isExactSilabCookie);
  const combinedSilab = mergeCookies(legacyExactSilab, mainExactSilab);
  const casSession = hasCasSession(validMainCookies) || hasCasSession(validSilabStateCookies);

  if (combinedSilab.length > 0) {
    const useLegacyMeta = legacyExactSilab.length > 0 && mainExactSilab.length === 0;
    const sourceState = useLegacyMeta ? silabState : mainState;
    return {
      status: 'saved',
      hasCookies: true,
      cookieCount: combinedSilab.length,
      casSession,
      statePath: useLegacyMeta ? legacyPath : unifiedPath,
      ...mockSuffix,
      ...(sourceState?.savedAt ? { savedAt: sourceState.savedAt } : {}),
      ...(sourceState?.browser ? { browser: sourceState.browser } : {})
    };
  }

  if (casSession) {
    return {
      status: 'icas-session-saved',
      hasCookies: false,
      cookieCount: 0,
      casSession: true,
      statePath: unifiedPath,
      ...mockSuffix,
      ...(mainState?.savedAt ? { savedAt: mainState.savedAt } : {}),
      ...(mainState?.browser ? { browser: mainState.browser } : {}),
      hint: 'Unified ICAS session is saved; run `jnu-cli auth refresh --service silab` (or `jnu-cli silab login`) if SILab host cookies are needed.'
    };
  }

  return {
    status: 'empty',
    hasCookies: false,
    cookieCount: 0,
    casSession: false,
    statePath: legacyPath,
    ...mockSuffix,
    hint: 'Run `jnu-cli auth login` (or `jnu-cli silab login`).'
  };
}

export function silabStatePath() {
  return join(cliHome(), 'silab-session.json');
}

async function loadSilabState() {
  try {
    const state = JSON.parse(await readFile(silabStatePath(), 'utf8'));
    return state && Array.isArray(state.cookies) ? state : null;
  } catch {
    return null;
  }
}

async function saveSilabState(state) {
  const file = silabStatePath();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  });
  return file;
}

async function readContextCookies(context) {
  try {
    return await context.cookies();
  } catch {
    return [];
  }
}

function mergeCookies(previous, current) {
  const merged = new Map();
  for (const cookie of [...previous, ...current]) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
    const rawDomain = String(cookie.domain).toLowerCase();
    merged.set(`${rawDomain}\n${cookie.path ?? '/'}\n${cookie.name}`, cookie);
  }
  return [...merged.values()];
}

function filterValidCookies(cookies = []) {
  const nowSeconds = Date.now() / 1000;
  return (cookies ?? []).filter((cookie) => {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') return false;
    if (!String(cookie.value ?? '').trim()) return false;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) return false;
    return true;
  });
}

function isJnuCookie(cookie) {
  const domain = String(cookie?.domain ?? '').replace(/^\./, '').toLowerCase();
  return Boolean(domain && isJnuHost(domain));
}

function isExactSilabCookie(cookie) {
  const domain = String(cookie?.domain ?? '').replace(/^\./, '').toLowerCase();
  return domain === SILAB_HOST;
}

function cookieAppliesToSilab(cookie) {
  const domain = String(cookie?.domain ?? '').replace(/^\./, '').toLowerCase();
  if (!domain) return false;
  if (domain === SILAB_HOST) return true;
  return String(cookie.domain).startsWith('.') && SILAB_HOST.endsWith(`.${domain}`);
}

function isMockMode() {
  return process.env.JNU_BACKEND === 'mock';
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
