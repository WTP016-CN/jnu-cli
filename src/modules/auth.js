import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { launchProfile } from '../lib/browser.js';
import {
  createJwxkSessionObserver,
  exportSession,
  extractJwxkSession,
  hydrateContextCookies,
  resolveBrowserSsoEntryUrl,
  waitForSession
} from '../lib/browser-sso.js';
import {
  ICAS_LOGIN_URL,
  exchangeCasTicket,
  hasCasSession,
  hasHostSession,
  resolveServiceTarget
} from '../lib/cas.js';
import { CliError, LOGIN_HINT } from '../lib/errors.js';
import {
  JWXT_LOGIN_URL,
  JWXT_ORIGIN,
  createClient
} from '../lib/jwxt.js';
import { profilesDir, statePath } from '../lib/paths.js';
import { deleteState, loadState } from '../lib/state.js';

export const CAS_ENTRY_URL = ICAS_LOGIN_URL;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 25 * 1000;

/**
 * Open a headed browser directly on JNU unified auth (icas.jnu.edu.cn), or
 * directly on a named `--service` URL so that site auto-redirects to CAS itself.
 * Passwords and captchas never pass through jnu-cli.
 */
export async function login({ browser, service, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const targetUrl = resolveServiceTarget(service);
  const entryUrl = targetUrl ?? ICAS_LOGIN_URL;
  if (process.env.JNU_BACKEND === 'mock') {
    return {
      loggedIn: true,
      entryUrl,
      ...(service ? { service } : {}),
      browser: 'mock',
      statePath: statePath(),
      backend: 'mock'
    };
  }
  const existing = targetUrl ? await loadState().catch(() => null) : null;
  const launched = await launchProfile({ browser, headless: false });
  const { context } = launched;
  const isJwxkService = String(service ?? '').trim().toLowerCase() === 'jwxk';
  const jwxkObserver = isJwxkService ? createJwxkSessionObserver(context) : null;
  process.stderr.write(`Opened ${launched.browser.label}. Finish JNU unified-auth login at icas.jnu.edu.cn in the window (timeout ${Math.round(timeoutMs / 1000)}s).\n`);
  try {
    if (targetUrl) {
      await hydrateContextCookies(context, existing, { excludeHost: safeHostname(targetUrl) });
    }
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const outcome = await waitForSession(context, page, { targetUrl, timeoutMs, jwxkObserver });
    if (outcome === 'closed') {
      throw new CliError('AUTH_LOGIN_INCOMPLETE', 'The browser was closed before unified authentication finished.', {
        hint: 'Run `jnu-cli auth login` again and keep the window open until it closes by itself.'
      });
    }
    if (outcome === 'timeout') {
      throw new CliError('AUTH_LOGIN_TIMEOUT', `Login did not finish within ${Math.round(timeoutMs / 1000)} seconds.`, {
        hint: 'Run `jnu-cli auth login` again (use `--timeout <seconds>` for more time).'
      });
    }
    await jwxkObserver?.flush?.();
    const jwxk = await extractJwxkSession(context, { observed: jwxkObserver?.getSession?.() });
    const saved = await exportSession(context, launched.browser.id, {
      service: service ?? null,
      targetHost: safeHostname(targetUrl),
      jwxk,
      replaceAll: !service
    });
    return {
      loggedIn: true,
      entryUrl,
      ...(service ? { service } : {}),
      browser: launched.browser.id,
      statePath: saved.file,
      cookieCount: saved.count
    };
  } finally {
    jwxkObserver?.detach?.();
    await context.close().catch(() => {});
  }
}

/**
 * Renew the unified-auth session (or service ticket) in a headless browser
 * using the saved persistent profile and hydrated session cookies. Never fills credentials.
 */
export async function refresh({ browser, service } = {}) {
  const serviceTargetUrl = resolveServiceTarget(service);
  const resolvedSso = service ? resolveBrowserSsoEntryUrl(service) : null;
  const targetUrl = resolvedSso?.ok ? resolvedSso.targetUrl : serviceTargetUrl;
  const entryUrl = targetUrl ?? ICAS_LOGIN_URL;
  if (process.env.JNU_BACKEND === 'mock') {
    return {
      loggedIn: true,
      refreshed: true,
      entryUrl,
      ...(service ? { service } : {}),
      backend: 'mock'
    };
  }
  const existing = await loadState().catch(() => null);
  const launched = await launchProfile({
    browser: browser ?? existing?.browser,
    headless: true
  });
  const { context } = launched;
  const isJwxkService = String(service ?? '').trim().toLowerCase() === 'jwxk';
  const jwxkObserver = isJwxkService ? createJwxkSessionObserver(context) : null;
  try {
    if (existing || targetUrl) {
      await hydrateContextCookies(context, existing, {
        excludeHost: targetUrl ? safeHostname(targetUrl) : null
      });
    }
    const page = context.pages()[0] ?? await context.newPage();
    const gotoResponse = await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
    const gotoStatus = typeof gotoResponse?.status === 'function' ? gotoResponse.status() : null;
    if (String(service ?? '').trim().toLowerCase() === 'jwxt' && Number.isInteger(gotoStatus) && gotoStatus >= 500) {
      throw new CliError('UPSTREAM_ERROR', `Upstream returned HTTP ${gotoStatus} while refreshing the JWXT session.`, {
        hint: 'The school system (jw.jnu.edu.cn / icas.jnu.edu.cn) is temporarily returning HTTP 5xx; your saved unified-auth session may still be valid. Retry later, once.',
        details: {
          status: gotoStatus,
          finalHost: safeHost(page.url()),
          finalPath: safePathname(page.url())
        }
      });
    }
    const waitDiagnostics = {};
    const outcome = await waitForSession(context, page, {
      targetUrl,
      timeoutMs: REFRESH_TIMEOUT_MS,
      failFastOnLoginForm: true,
      jwxkObserver,
      diagnostics: waitDiagnostics
    });
    if (outcome === 'upstream-error') {
      throw new CliError(
        'UPSTREAM_ERROR',
        Number.isInteger(waitDiagnostics.status)
          ? `Upstream returned HTTP ${waitDiagnostics.status} while refreshing the JWXT session.`
          : 'Upstream returned a server error while refreshing the JWXT session.',
        {
          hint: 'The school system (jw.jnu.edu.cn / icas.jnu.edu.cn) is temporarily returning HTTP 5xx; your saved unified-auth session may still be valid. Retry later, once.',
          details: {
            ...(Number.isInteger(waitDiagnostics.status) ? { status: waitDiagnostics.status } : {}),
            finalHost: safeHost(page.url()),
            finalPath: safePathname(page.url())
          }
        }
      );
    }
    if (outcome !== 'authenticated') {
      throw new CliError('LOGIN_REQUIRED', 'The saved unified-auth session has expired; interactive login is needed.', {
        hint: 'Run `jnu-cli auth login` and complete login in the opened browser.',
        details: { finalHost: safeHost(page.url()) }
      });
    }
    await jwxkObserver?.flush?.();
    const jwxk = await extractJwxkSession(context, { observed: jwxkObserver?.getSession?.() });
    const saved = await exportSession(context, launched.browser.id, {
      service: service ?? null,
      targetHost: safeHostname(targetUrl),
      jwxk,
      replaceAll: false
    });
    return {
      loggedIn: true,
      refreshed: true,
      entryUrl,
      ...(service ? { service } : {}),
      browser: launched.browser.id,
      cookieCount: saved.count
    };
  } finally {
    jwxkObserver?.detach?.();
    await context.close().catch(() => {});
  }
}

export async function status() {
  const state = process.env.JNU_BACKEND === 'mock'
    ? { savedAt: null }
    : await loadState();
  if (!state) {
    return { loggedIn: false, reason: 'session-missing', statePath: statePath(), hint: LOGIN_HINT };
  }
  const client = await createClient({ browserSsoImpl: null });
  if (!client.hasSession()) {
    return { loggedIn: false, reason: 'session-missing', statePath: statePath(), hint: LOGIN_HINT };
  }
  try {
    const casSession = hasCasSession(client.jar.cookies);
    const jwxtHostname = new URL(JWXT_ORIGIN).hostname;
    const hasExactJwxt = typeof client.hasJwxtSession === 'function'
      ? client.hasJwxtSession()
      : hasHostSession(client.jar.cookies, jwxtHostname, { exactHost: true });
    const tryJwxtExchange = async () => {
      if (typeof client.ensureCasSession === 'function') {
        return await client.ensureCasSession().catch(() => null);
      }
      return await exchangeCasTicket(client.jar, JWXT_LOGIN_URL, {
        fetchImpl: client.fetchImpl,
        clearTargetHostCookies: true
      }).catch(() => null);
    };

    let attemptedExchange = false;
    if (process.env.JNU_BACKEND !== 'mock' && !hasExactJwxt && casSession) {
      attemptedExchange = true;
      await tryJwxtExchange();
    }

    let result = await client.loginStatus();
    if (!result.loggedIn && process.env.JNU_BACKEND !== 'mock' && casSession && !attemptedExchange) {
      const exchanged = await tryJwxtExchange();
      if (exchanged?.ok) {
        result = await client.loginStatus();
      }
    }

    if (result.loggedIn) {
      return {
        loggedIn: true,
        reason: 'jwxt-session-active',
        ...(casSession ? { casSession: true } : {}),
        ...(state.savedAt ? { savedAt: state.savedAt } : {}),
        ...(result.userId ? { userId: result.userId } : {}),
        ...(result.userName ? { userName: result.userName } : {})
      };
    }
    if (casSession) {
      return {
        loggedIn: true,
        reason: 'icas-session-saved',
        casSession: true,
        jwxtActive: false,
        ...(state.savedAt ? { savedAt: state.savedAt } : {})
      };
    }
    return {
      loggedIn: false,
      reason: 'jwxt-session-expired',
      casSession: false,
      ...(state.savedAt ? { savedAt: state.savedAt } : {}),
      hint: LOGIN_HINT
    };
  } finally {
    await client.persist().catch(() => {});
  }
}

export async function logout() {
  const hadState = Boolean(await loadState());
  await deleteState();
  const silabState = join(dirname(statePath()), 'silab-session.json');
  await rm(silabState, { force: true }).catch(() => {});
  try {
    await rm(profilesDir(), { recursive: true, force: true });
  } catch (cause) {
    throw new CliError('AUTH_LOGOUT_FAILED', 'Could not remove the jnu-cli browser profiles.', {
      hint: 'Close any jnu-cli browser window and retry `jnu-cli auth logout`.',
      cause
    });
  }
  return { loggedOut: true, hadSession: hadState };
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function safeHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function safePathname(url) {
  try {
    return new URL(url).pathname.replace(/;[^/]*/g, '');
  } catch {
    return null;
  }
}
