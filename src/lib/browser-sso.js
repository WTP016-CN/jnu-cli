import { launchProfile } from './browser.js';
import {
  AUTH_HOST_PATTERN,
  ICAS_ORIGIN,
  hasCasSession,
  hasHostSession,
  isJnuHost,
  resolveServiceTarget
} from './cas.js';
import { paceRequest } from './rate-limit.js';
import { loadState, saveState } from './state.js';

const JWXT_ORIGIN = 'https://jw.jnu.edu.cn';
const JWXT_USER_INFO_PATH = '/jsonp/userDesktopInfo.json';
const VALID_SAME_SITE = new Set(['Strict', 'Lax', 'None']);

/**
 * Inject valid non-expired *.jnu.edu.cn cookies from saved session state into
 * a Playwright BrowserContext so session cookies (expires: -1, e.g. CASTGC)
 * survive browser restarts. Optionally skips stale exact-host cookies for
 * `excludeHost` when bootstrapping a fresh service ticket.
 */
export async function hydrateContextCookies(context, state, { excludeHost = null } = {}) {
  if (!context) return 0;

  const excluded = excludeHost ? normalizeDomain(excludeHost) : null;
  if (excluded && !AUTH_HOST_PATTERN.test(excluded) && typeof context.clearCookies === 'function') {
    await context.clearCookies({ domain: excluded }).catch(() => {});
    await context.clearCookies({ domain: `.${excluded}` }).catch(() => {});
  }

  const rawCookies = Array.isArray(state?.cookies) ? state.cookies : [];
  if (rawCookies.length === 0) return 0;

  const nowSeconds = Date.now() / 1000;
  const prepared = [];

  for (const cookie of rawCookies) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
    const name = cookie.name.trim();
    const rawDomain = cookie.domain.trim();
    const normalized = normalizeDomain(rawDomain);
    if (!name || !normalized || !isJnuHost(normalized)) continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    if (excluded && !AUTH_HOST_PATTERN.test(normalized) && normalized === excluded) {
      continue;
    }

    const entry = {
      name,
      value: String(cookie.value ?? ''),
      domain: rawDomain,
      path: typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/',
      httpOnly: Boolean(cookie.httpOnly),
      secure: Boolean(cookie.secure)
    };
    if (typeof cookie.expires === 'number' && cookie.expires > 0) {
      entry.expires = cookie.expires;
    }
    if (typeof cookie.sameSite === 'string' && VALID_SAME_SITE.has(cookie.sameSite)) {
      if (cookie.sameSite !== 'None' || entry.secure) {
        entry.sameSite = cookie.sameSite;
      }
    }
    prepared.push(entry);
  }

  if (prepared.length === 0) return 0;

  try {
    await context.addCookies(prepared);
    return prepared.length;
  } catch {
    let added = 0;
    for (const entry of prepared) {
      try {
        await context.addCookies([entry]);
        added += 1;
      } catch {
        // skip individual malformed cookie without blocking CASTGC hydration
      }
    }
    return added;
  }
}

export async function waitForSession(context, page, { targetUrl = null, timeoutMs, failFastOnLoginForm = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  const targetHost = targetUrl ? safeHost(targetUrl) : null;
  const jwxtHost = safeHost(JWXT_ORIGIN);
  const pollIntervalMs = failFastOnLoginForm ? 800 : 1500;
  let closed = false;
  let jwxkAppPolls = 0;
  let jwxkTokenOnlyPolls = 0;
  let authFormPolls = 0;
  context.once('close', () => { closed = true; });

  while (Date.now() < deadline) {
    if (closed || page.isClosed()) return 'closed';
    const currentUrl = page.url();
    const currentHost = safeHost(currentUrl);
    const currentHostname = safeHostname(currentUrl);

    if (currentHost !== 'jwxk.jnu.edu.cn') {
      jwxkAppPolls = 0;
      jwxkTokenOnlyPolls = 0;
    }

    if (!targetHost) {
      const allCookies = await context.cookies().catch(() => []);
      if (currentHostname && AUTH_HOST_PATTERN.test(currentHostname)) {
        const loginPage = await isCasLoginPage(page);
        if (loginPage === true) {
          authFormPolls += 1;
          if (failFastOnLoginForm && authFormPolls >= 2) {
            return 'login-required';
          }
        } else if (loginPage === false) {
          authFormPolls = 0;
          if (hasCasSession(allCookies)) {
            await sleep(800);
            return 'authenticated';
          }
        }
      } else if (currentHostname && isJnuHost(currentHostname)) {
        authFormPolls = 0;
        if (hasCasSession(allCookies)) {
          await sleep(800);
          return 'authenticated';
        }
      } else {
        authFormPolls = 0;
      }
    } else {
      if (failFastOnLoginForm && currentHostname && AUTH_HOST_PATTERN.test(currentHostname)) {
        const loginPage = await isCasLoginPage(page);
        if (loginPage === true) {
          authFormPolls += 1;
          if (authFormPolls >= 2) {
            return 'login-required';
          }
        } else if (loginPage === false) {
          authFormPolls = 0;
        }
      } else {
        authFormPolls = 0;
      }

      if (targetHost === jwxtHost && currentHost === jwxtHost) {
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
        if (storage?.token && storage?.studentCode) {
          return 'authenticated';
        }
        if (storage?.token && !storage.studentCode) {
          await sleep(800);
          if (closed || page.isClosed()) return 'closed';
          const afterWait = await readJwxkStorageFromPage(page);
          if (afterWait?.token && afterWait?.studentCode) {
            return 'authenticated';
          }
          jwxkTokenOnlyPolls += 1;
          if (jwxkTokenOnlyPolls >= 3) {
            return 'authenticated';
          }
        } else {
          jwxkTokenOnlyPolls = 0;
        }
        if (isJwxkAppUrl(page.url())) {
          const allCookies = await context.cookies().catch(() => []);
          if (hasHostSession(allCookies, 'jwxk.jnu.edu.cn', { exactHost: true })) {
            await sleep(800);
            if (closed || page.isClosed()) return 'closed';
            if (safeHost(page.url()) === 'jwxk.jnu.edu.cn' && isJwxkAppUrl(page.url())) {
              const afterWait = await readJwxkStorageFromPage(page);
              if (afterWait?.token && afterWait?.studentCode) {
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
                const loginPage = await isCasLoginPage(page);
                if (loginPage === false) {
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
      } else if (targetHost === 'info.jnu.edu.cn' && currentHost === 'info.jnu.edu.cn') {
        try {
          const response = await context.request.get(
            `https://info.jnu.edu.cn/init?_=${Date.now()}`,
            {
              headers: {
                'X-Requested-With': 'XMLHttpRequest',
                Accept: 'application/json',
                Referer: 'https://info.jnu.edu.cn/'
              },
              maxRedirects: 0,
              timeout: 10000
            }
          );
          if (response.status() === 200) {
            const json = await response.json().catch(() => null);
            const rawHeaders = typeof response.headers === 'function' ? response.headers() : {};
            const secretValue = Object.entries(rawHeaders ?? {}).find(
              ([key]) => key.toLowerCase() === 'secretvalue'
            )?.[1];
            const hasEncryptedData =
              typeof json?.data === 'string' && json.data.length > 0 && Boolean(secretValue);
            const hasPlainObjectData = json?.data !== null && typeof json?.data === 'object';
            if (json && typeof json === 'object' && json.code === 0 && (hasEncryptedData || hasPlainObjectData)) {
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
        const loginPage = await isCasLoginPage(page);
        if (loginPage === false && hasHostSession(allCookies, targetHost, { exactHost: true })) {
          await sleep(800);
          return 'authenticated';
        }
      }
    }

    await sleep(pollIntervalMs);
  }
  return 'timeout';
}

export async function extractJwxkSession(context) {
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

export async function exportSession(
  context,
  browserId,
  {
    service = null,
    targetHost = null,
    jwxk = null,
    replaceAll = false,
    persist = true,
    existingState = undefined
  } = {}
) {
  const storage = await context.storageState();
  const nowSeconds = Date.now() / 1000;
  const merged = new Map();
  let existing = null;

  const resolvedTargetHost = targetHost
    ? normalizeDomain(targetHost)
    : (service ? safeHostname(safeResolveServiceTarget(service)) : null);

  if (!replaceAll) {
    existing = existingState !== undefined ? existingState : await loadState().catch(() => null);
    for (const cookie of existing?.cookies ?? []) {
      if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
      if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
      const normalized = normalizeDomain(cookie.domain);
      if (!isJnuHost(normalized)) continue;
      if (resolvedTargetHost && !AUTH_HOST_PATTERN.test(normalized) && normalized === resolvedTargetHost) {
        continue;
      }
      merged.set(cookieKey(cookie), cookie);
    }
  }

  for (const cookie of storage?.cookies ?? []) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.domain !== 'string') continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    if (!isJnuHost(normalizeDomain(cookie.domain))) continue;
    merged.set(cookieKey(cookie), cookie);
  }

  const cookies = [...merged.values()];
  let nextJwxk;
  if (jwxk && typeof jwxk === 'object') {
    nextJwxk = jwxk;
  } else if (replaceAll || service === 'jwxk') {
    nextJwxk = undefined;
  } else if (existing?.jwxk && typeof existing.jwxk === 'object') {
    nextJwxk = existing.jwxk;
  }

  const nextState = {
    browser: browserId,
    savedAt: new Date().toISOString(),
    cookies,
    origins: [],
    ...(nextJwxk ? { jwxk: nextJwxk } : {})
  };
  const file = persist ? await saveState(nextState) : null;
  return {
    file,
    count: cookies.length,
    cookies,
    state: nextState,
    ...(nextJwxk ? { jwxk: nextJwxk } : {})
  };
}

/**
 * Perform a single silent headless SSO pass for a named JNU service using the
 * already-saved ICAS session cookies (CASTGC). Never bypasses login or CAPTCHA;
 * fails closed immediately if ICAS displays a login form.
 */
export async function silentBrowserSso({
  service,
  state,
  browser,
  timeoutMs = 20000,
  persist = true
} = {}) {
  if (process.env.JNU_BACKEND === 'mock' || process.env.JNU_DISABLE_BROWSER_SSO === '1') {
    return { ok: false, reason: 'browser-sso-disabled' };
  }

  const targetUrl = safeResolveServiceTarget(service);
  if (!targetUrl) {
    return { ok: false, reason: 'invalid-service' };
  }

  const baseState = state ?? await loadState().catch(() => null);
  if (!hasCasSession(baseState?.cookies ?? [])) {
    return { ok: false, reason: 'no-cas-session' };
  }

  await paceRequest('browser-sso', 1000);

  let launched;
  try {
    launched = await launchProfile({
      browser: browser ?? baseState?.browser,
      headless: true
    });
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === 'BROWSER_BUSY' ? 'browser-busy' : 'browser-unavailable',
      message: error?.message ?? String(error)
    };
  }

  const { context } = launched;
  const targetHostname = safeHostname(targetUrl);
  try {
    await hydrateContextCookies(context, baseState, { excludeHost: targetHostname });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(timeoutMs, 15000)
    }).catch(() => {});

    const outcome = await waitForSession(context, page, {
      targetUrl,
      timeoutMs,
      failFastOnLoginForm: true
    });
    if (outcome !== 'authenticated') {
      return {
        ok: false,
        reason: outcome === 'login-required' ? 'cas-login-required' : outcome,
        finalHost: safeHost(page.url())
      };
    }

    const jwxk = service === 'jwxk' ? await extractJwxkSession(context) : null;
    const exported = await exportSession(context, launched.browser.id, {
      service,
      targetHost: targetHostname,
      jwxk,
      replaceAll: false,
      persist,
      existingState: baseState
    });
    return {
      ok: true,
      host: safeHost(targetUrl),
      finalUrl: page.url(),
      cookies: exported.cookies,
      state: exported.state,
      ...(jwxk ? { jwxk } : {}),
      viaBrowser: true
    };
  } finally {
    await context.close().catch(() => {});
  }
}

async function isCasLoginPage(page) {
  try {
    return await page.evaluate(() => {
      const hasPasswordInput = Boolean(document.querySelector('input[type="password"]'));
      if (hasPasswordInput) return true;
      const hasAuthForm = Boolean(
        document.querySelector(
          'form[action*="cas/login"], form[action*="icas.jnu.edu.cn"], form[action*="auth4.jnu.edu.cn"], form[action*="casLogin"]'
        )
      );
      if (hasAuthForm) return true;
      const title = document.title || '';
      const hasLoginInputs = Boolean(
        document.querySelector('input[name="username"], input[name="lt"], input[name="execution"], #username')
      );
      return hasLoginInputs && /统一身份认证|Central Authentication Service|CAS\b|用户登录|单点登录/i.test(title);
    });
  } catch {
    return null;
  }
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
  const domain = String(cookie.domain ?? '').trim().toLowerCase();
  return `${cookie.name}\0${domain}\0${cookie.path ?? '/'}`;
}

function normalizeDomain(domain) {
  return String(domain ?? '').trim().replace(/^\./, '').toLowerCase();
}

function safeResolveServiceTarget(service) {
  try {
    return resolveServiceTarget(service);
  } catch {
    return null;
  }
}

function safeHost(url) {
  try {
    return new URL(url).host.toLowerCase();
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
