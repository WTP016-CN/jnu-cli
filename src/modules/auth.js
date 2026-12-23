import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { launchProfile } from '../lib/browser.js';
import {
  ICAS_LOGIN_URL,
  ICAS_ORIGIN,
  exchangeCasTicket,
  hasCasSession,
  hasHostSession,
  isJnuHost,
  resolveServiceTarget
} from '../lib/cas.js';
import { CliError, LOGIN_HINT } from '../lib/errors.js';
import {
  JWXT_LOGIN_URL,
  JWXT_ORIGIN,
  JWXT_USER_INFO_PATH,
  createClient
} from '../lib/jwxt.js';
import { profilesDir, statePath } from '../lib/paths.js';
import { deleteState, loadState, saveState } from '../lib/state.js';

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
  const launched = await launchProfile({ browser, headless: false });
  const { context } = launched;
  process.stderr.write(`Opened ${launched.browser.label}. Finish JNU unified-auth login at icas.jnu.edu.cn in the window (timeout ${Math.round(timeoutMs / 1000)}s).\n`);
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const outcome = await waitForSession(context, page, { targetUrl, timeoutMs });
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
    const jwxk = await extractJwxkSession(context);
    const saved = await exportSession(context, launched.browser.id, { jwxk });
    return {
      loggedIn: true,
      entryUrl,
      ...(service ? { service } : {}),
      browser: launched.browser.id,
      statePath: saved.file,
      cookieCount: saved.count
    };
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Renew the unified-auth session (or service ticket) in a headless browser
 * using the saved persistent profile. Never fills credentials.
 */
export async function refresh({ browser, service } = {}) {
  const targetUrl = resolveServiceTarget(service);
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
  const launched = await launchProfile({ browser, headless: true });
  const { context } = launched;
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const outcome = await waitForSession(context, page, { targetUrl, timeoutMs: REFRESH_TIMEOUT_MS });
    if (outcome !== 'authenticated') {
      throw new CliError('LOGIN_REQUIRED', 'The saved unified-auth session has expired; interactive login is needed.', {
        hint: 'Run `jnu-cli auth login` and complete login in the opened browser.',
        details: { finalHost: safeHost(page.url()) }
      });
    }
    const jwxk = await extractJwxkSession(context);
    const saved = await exportSession(context, launched.browser.id, { jwxk });
    return {
      loggedIn: true,
      refreshed: true,
      entryUrl,
      ...(service ? { service } : {}),
      browser: launched.browser.id,
      cookieCount: saved.count
    };
  } finally {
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
  const client = await createClient();
  if (!client.hasSession()) {
    return { loggedIn: false, reason: 'session-missing', statePath: statePath(), hint: LOGIN_HINT };
  }
  try {
    const casSession = hasCasSession(client.jar.cookies);
    if (process.env.JNU_BACKEND !== 'mock' && !client.hasHostCookies(JWXT_ORIGIN) && casSession) {
      await exchangeCasTicket(client.jar, JWXT_LOGIN_URL, { fetchImpl: client.fetchImpl }).catch(() => null);
    }
    const result = await client.loginStatus();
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

async function waitForSession(context, page, { targetUrl = null, timeoutMs } = {}) {
  const deadline = Date.now() + timeoutMs;
  const targetHost = targetUrl ? safeHost(targetUrl) : null;
  const jwxtHost = safeHost(JWXT_ORIGIN);
  const icasHost = safeHost(ICAS_ORIGIN);
  let closed = false;
  let jwxkAppPolls = 0;
  context.once('close', () => { closed = true; });

  while (Date.now() < deadline) {
    if (closed || page.isClosed()) return 'closed';
    const currentHost = safeHost(page.url());
    if (currentHost !== 'jwxk.jnu.edu.cn') {
      jwxkAppPolls = 0;
    }
    if (!targetHost) {
      const icasCookies = await context.cookies([ICAS_ORIGIN]).catch(() => []);
      if (hasCasSession(icasCookies)) {
        await sleep(800);
        return 'authenticated';
      }
      if (currentHost && currentHost !== icasHost && isJnuHost(currentHost)) {
        const allCookies = await context.cookies().catch(() => []);
        if (hasCasSession(allCookies) || hasHostSession(allCookies, currentHost)) {
          await sleep(800);
          return 'authenticated';
        }
      }
    } else if (targetHost === jwxtHost && currentHost === jwxtHost) {
      // Only probe once the browser is back on JWXT, so we never interfere with
      // the CAS page or its captcha.
      try {
        const response = await context.request.get(`${JWXT_ORIGIN}${JWXT_USER_INFO_PATH}?_t=${Date.now()}`, {
          headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
          maxRedirects: 0,
          timeout: 10000
        });
        if (response.ok()) {
          const json = await response.json().catch(() => null);
          if (json?.hasLogin === true) return 'authenticated';
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'jwxk.jnu.edu.cn' && currentHost === 'jwxk.jnu.edu.cn') {
      const storage = await readJwxkStorageFromPage(page);
      if (storage?.token) {
        if (!storage.studentCode) {
          await sleep(800);
        }
        return 'authenticated';
      }
      if (isJwxkAppUrl(page.url())) {
        const allCookies = await context.cookies().catch(() => []);
        if (hasHostSession(allCookies, 'jwxk.jnu.edu.cn', { exactHost: true })) {
          await sleep(800);
          if (closed || page.isClosed()) return 'closed';
          if (safeHost(page.url()) === 'jwxk.jnu.edu.cn' && isJwxkAppUrl(page.url())) {
            const afterWait = await readJwxkStorageFromPage(page);
            if (afterWait?.token) {
              return 'authenticated';
            }
            if (afterWait?.studentCode) {
              try {
                const jwxkCookies = await context.cookies(['https://jwxk.jnu.edu.cn']).catch(() => []);
                const cookieToken = jwxkCookies.find((c) => c?.name === 'token' && c.value)?.value ?? null;
                const response = await context.request.get(
                  `https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/student/${encodeURIComponent(afterWait.studentCode)}.do?timestamp=${Date.now()}`,
                  {
                    headers: {
                      'X-Requested-With': 'XMLHttpRequest',
                      Accept: 'application/json',
                      Referer: 'https://jwxk.jnu.edu.cn/',
                      ...(cookieToken ? { token: cookieToken } : {})
                    },
                    maxRedirects: 0,
                    timeout: 10000
                  }
                );
                if (response.ok()) {
                  const json = await response.json().catch(() => null);
                  if (json?.code === '1') return 'authenticated';
                }
              } catch {
                // keep waiting
              }
            } else {
              const isLoginPage = await page.evaluate(() => {
                const title = document.title || '';
                const hasAuthForm = Boolean(
                  document.querySelector('form[action*="cas/login"], form[action*="icas.jnu.edu.cn"]')
                );
                return hasAuthForm || /统一身份认证|Central Authentication Service|用户登录|单点登录/i.test(title);
              }).catch(() => true);
              if (!isLoginPage) {
                jwxkAppPolls += 1;
                if (jwxkAppPolls >= 2) {
                  return 'authenticated';
                }
              }
            }
          }
        }
      }
    } else if (targetHost === 'cw.jnu.edu.cn' && currentHost === 'cw.jnu.edu.cn') {
      try {
        const response = await context.request.get(
          `https://cw.jnu.edu.cn/fee/passport/islogined?t=${Math.random()}&_=${Date.now()}`,
          {
            headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
            maxRedirects: 0,
            timeout: 10000
          }
        );
        if (response.ok()) {
          const loggedIn = await response.json().catch(() => null);
          if (loggedIn === true) return 'authenticated';
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'mynet.jnu.edu.cn' && currentHost === 'mynet.jnu.edu.cn') {
      try {
        const response = await context.request.get(
          `https://mynet.jnu.edu.cn/app/sys/menu/nav?_=${Date.now()}`,
          {
            headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
            maxRedirects: 0,
            timeout: 10000
          }
        );
        if (response.ok()) {
          const json = await response.json().catch(() => null);
          if (json?.code === 0 && Array.isArray(json?.menuList)) return 'authenticated';
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'ehall.jnu.edu.cn' && currentHost === 'ehall.jnu.edu.cn') {
      try {
        const response = await context.request.post(
          'https://ehall.jnu.edu.cn/taskcenter/api/me/apps',
          {
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json',
              Referer: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index'
            },
            maxRedirects: 0,
            timeout: 10000
          }
        );
        if (response.ok()) {
          const json = await response.json().catch(() => null);
          if (json?.success === true && json?.errno === 0 && Array.isArray(json?.entities)) {
            return 'authenticated';
          }
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'webvpn.jnu.edu.cn' && currentHost === 'webvpn.jnu.edu.cn') {
      try {
        const response = await context.request.get(
          'https://webvpn.jnu.edu.cn/user/info',
          {
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json',
              Referer: 'https://webvpn.jnu.edu.cn/'
            },
            maxRedirects: 0,
            timeout: 10000
          }
        );
        if (response.ok()) {
          const json = await response.json().catch(() => null);
          if (typeof json?.username === 'string' && json.username.trim().length > 0) {
            return 'authenticated';
          }
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'www.jnu.edu.cn' && currentHost === 'www.jnu.edu.cn') {
      try {
        const response = await context.request.get(targetUrl, {
          headers: { Accept: 'text/html,application/xhtml+xml' },
          maxRedirects: 0,
          timeout: 10000
        });
        if (response.status() === 200) {
          const html = await response.text().catch(() => '');
          if (
            /webplus-list|xnReportContent|wp_news_w/i.test(html)
            && !/<title\b[^>]*>[^<]*(?:统一身份认证|Central Authentication Service|CAS\b|用户登录|单点登录)[^<]*<\/title>/i.test(html)
          ) {
            return 'authenticated';
          }
        }
      } catch {
        // keep waiting
      }
    } else if (targetHost === 'webapi4.jnu.edu.cn' && currentHost === 'webapi4.jnu.edu.cn') {
      try {
        const response = await context.request.get('https://webapi4.jnu.edu.cn/jqzb/', {
          headers: { Accept: 'text/html,application/xhtml+xml' },
          maxRedirects: 0,
          timeout: 10000
        });
        if (response.status() === 200) {
          const html = await response.text().catch(() => '');
          if (
            /contentNav|getUnits\.php/i.test(html)
            && !/<title\b[^>]*>[^<]*(?:统一身份认证|Central Authentication Service|CAS\b|用户登录|单点登录)[^<]*<\/title>/i.test(html)
          ) {
            return 'authenticated';
          }
        }
      } catch {
        // keep waiting
      }
    } else if (currentHost === targetHost) {
      const allCookies = await context.cookies().catch(() => []);
      if (hasHostSession(allCookies, targetHost, { exactHost: true })) {
        await sleep(800);
        return 'authenticated';
      }
    }
    await sleep(1500);
  }
  return 'timeout';
}

async function exportSession(context, browserId, { jwxk = null } = {}) {
  const existing = await loadState().catch(() => null);
  const storage = await context.storageState();
  const nowSeconds = Date.now() / 1000;
  const merged = new Map();
  for (const cookie of existing?.cookies ?? []) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    if (!/(^|\.)jnu\.edu\.cn$/i.test(cookie.domain.replace(/^\./, ''))) continue;
    merged.set(cookieKey(cookie), cookie);
  }
  for (const cookie of storage.cookies) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
    if (!/(^|\.)jnu\.edu\.cn$/i.test(cookie.domain.replace(/^\./, ''))) continue;
    merged.set(cookieKey(cookie), cookie);
  }
  const cookies = [...merged.values()];
  const nextJwxk = jwxk ?? (existing?.jwxk && typeof existing.jwxk === 'object' ? existing.jwxk : undefined);
  const file = await saveState({
    browser: browserId,
    savedAt: new Date().toISOString(),
    cookies,
    origins: [],
    ...(nextJwxk ? { jwxk: nextJwxk } : {})
  });
  return { file, count: cookies.length };
}

async function extractJwxkSession(context) {
  let pages = [];
  try {
    pages = context.pages();
  } catch {
    return null;
  }
  let token = null;
  let studentCode = null;
  for (const candidatePage of pages) {
    if (!candidatePage || candidatePage.isClosed()) continue;
    if (safeHost(candidatePage.url()) !== 'jwxk.jnu.edu.cn') continue;
    const meta = await readJwxkStorageFromPage(candidatePage);
    if (!meta) continue;
    if (meta.token && meta.studentCode) {
      return {
        token: meta.token,
        studentCode: meta.studentCode,
        savedAt: new Date().toISOString()
      };
    }
    if (!token && meta.token) token = meta.token;
    if (!studentCode && meta.studentCode) studentCode = meta.studentCode;
  }
  if (!token && !studentCode) return null;
  return {
    token,
    studentCode,
    savedAt: new Date().toISOString()
  };
}

async function readJwxkStorageFromPage(page) {
  try {
    const raw = await page.evaluate(() => ({
      token: window.sessionStorage?.getItem('token') || window.localStorage?.getItem('token') || null,
      studentCode: window.sessionStorage?.getItem('studentCode') || window.localStorage?.getItem('studentCode') || null,
      studentInfo: window.sessionStorage?.getItem('studentInfo') || window.localStorage?.getItem('studentInfo') || null
    }));
    return parseJwxkStorage(raw);
  } catch {
    return null;
  }
}

function parseJwxkStorage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const token = normalizeStoredString(raw.token);
  let studentCode = normalizeStoredString(raw.studentCode);
  if (!studentCode && raw.studentInfo) {
    let info = raw.studentInfo;
    if (typeof info === 'string') {
      try {
        info = JSON.parse(info);
      } catch {
        info = null;
      }
    }
    if (info && typeof info === 'object') {
      studentCode = normalizeStoredString(
        info.code
          ?? info.number
          ?? info.studentCode
          ?? info.xh
          ?? info.data?.code
          ?? info.data?.number
          ?? info.data?.studentCode
          ?? info.data?.xh
      );
    }
  }
  if (!token && !studentCode) return null;
  return { token, studentCode };
}

function normalizeStoredString(value) {
  if (value === undefined || value === null) return null;
  let text = String(value).trim();
  if (!text) return null;
  if (
    (text.startsWith('"') && text.endsWith('"'))
    || (text.startsWith("'") && text.endsWith("'"))
  ) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') text = parsed.trim();
    } catch {
      text = text.slice(1, -1).trim();
    }
  }
  if (!text || text === 'null' || text === 'undefined') return null;
  return text;
}

function isJwxkAppUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.host.toLowerCase() === 'jwxk.jnu.edu.cn'
      && parsed.pathname.toLowerCase().startsWith('/xsxkapp/');
  } catch {
    return false;
  }
}

function cookieKey(cookie) {
  const domain = String(cookie.domain ?? '').replace(/^\./, '').toLowerCase();
  return `${cookie.name}\0${domain}\0${cookie.path ?? '/'}`;
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
