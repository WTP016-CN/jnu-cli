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
const JWXT_SSO_ENTRY_URL = `${JWXT_ORIGIN}/jwapp/sys/wdkb/*default/index.do`;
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

export async function waitForSession(
  context,
  page,
  { targetUrl = null, timeoutMs, failFastOnLoginForm = false, jwxkObserver = null, diagnostics = null } = {}
) {
  const deadline = Date.now() + timeoutMs;
  const targetHost = targetUrl ? safeHost(targetUrl) : null;
  const jwxtHost = safeHost(JWXT_ORIGIN);
  const pollIntervalMs = failFastOnLoginForm ? 800 : 1500;
  let closed = false;
  let jwxkAppPolls = 0;
  let jwxkTokenOnlyPolls = 0;
  let jwxkRootPolls = 0;
  let jwxkDomFollowed = false;
  let jwxtUpstreamErrorPolls = 0;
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
      jwxkRootPolls = 0;
    }
    if (currentHost !== jwxtHost) {
      jwxtUpstreamErrorPolls = 0;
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
          const status = typeof response.status === 'function' ? response.status() : null;
          if (failFastOnLoginForm && Number.isInteger(status) && status >= 500) {
            jwxtUpstreamErrorPolls += 1;
            if (diagnostics && typeof diagnostics === 'object') {
              diagnostics.status = status;
            }
            if (jwxtUpstreamErrorPolls >= 2) {
              return 'upstream-error';
            }
          } else {
            jwxtUpstreamErrorPolls = 0;
          }
          if (response.ok()) {
            const json = await response.json().catch(() => null);
            if (json?.hasLogin === true) return 'authenticated';
          }
        } catch {
          // keep waiting
        }
      } else if (targetHost === 'jwxk.jnu.edu.cn' && currentHost === 'jwxk.jnu.edu.cn') {
        const allCookies = await context.cookies().catch(() => []);
        const observed = jwxkObserver?.getSession?.() ?? null;
        const storage = await readJwxkStorageFromPage(page);
        const cookieMeta = readJwxkCookieHints(allCookies);
        const merged = mergeJwxkMeta(observed, storage, cookieMeta);

        if (merged?.token && merged?.studentCode) {
          return 'authenticated';
        }
        if (merged?.token && !merged.studentCode) {
          await sleep(800);
          if (closed || page.isClosed()) return 'closed';
          const freshCookies = await context.cookies().catch(() => []);
          const afterWait = mergeJwxkMeta(
            jwxkObserver?.getSession?.() ?? null,
            await readJwxkStorageFromPage(page),
            readJwxkCookieHints(freshCookies)
          );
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

        if (
          safePathname(page.url()) === '/'
          && !jwxkDomFollowed
          && !merged?.token
          && !(jwxkObserver?.hasObservedXsxkapp?.())
          && hasHostSession(allCookies, 'jwxk.jnu.edu.cn', { exactHost: true })
        ) {
          const loginPage = await isCasLoginPage(page);
          if (loginPage === false) {
            jwxkRootPolls += 1;
            if (jwxkRootPolls >= 3) {
              jwxkDomFollowed = true;
              const appLink = await findJwxkAppLinkInDom(page);
              if (appLink && typeof page.goto === 'function') {
                await page.goto(appLink, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
                continue;
              }
            }
          }
        } else if (safePathname(page.url()) !== '/') {
          jwxkRootPolls = 0;
        }

        if (isJwxkAppUrl(page.url())) {
          if (hasHostSession(allCookies, 'jwxk.jnu.edu.cn', { exactHost: true })) {
            await sleep(800);
            if (closed || page.isClosed()) return 'closed';
            if (safeHost(page.url()) === 'jwxk.jnu.edu.cn' && isJwxkAppUrl(page.url())) {
              const freshCookies = await context.cookies().catch(() => []);
              const afterWait = mergeJwxkMeta(
                jwxkObserver?.getSession?.() ?? null,
                await readJwxkStorageFromPage(page),
                readJwxkCookieHints(freshCookies)
              );
              if (afterWait?.token && afterWait?.studentCode) {
                return 'authenticated';
              }
              if (afterWait?.studentCode) {
                try {
                  const cookieToken = afterWait.token ?? readJwxkCookieHints(freshCookies)?.token ?? null;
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
      } else if (targetHost === 'pysd.jnu.edu.cn' && currentHost === 'pysd.jnu.edu.cn') {
        try {
          const pageTip = typeof page.evaluate === 'function'
            ? await page.evaluate(() => (
              typeof globalThis.PageTip === 'string' ? globalThis.PageTip.trim() : ''
            )).catch(() => '')
            : '';
          if (typeof pageTip === 'string' && pageTip.trim().length > 0) {
            // Non-empty PageTip signals an SSO or room-binding error on pysd.
          } else {
            const response = await context.request.post(
              'https://pysd.jnu.edu.cn/weoverview/overview/actInfo.do',
              {
                headers: {
                  'X-Requested-With': 'XMLHttpRequest',
                  Accept: 'application/json',
                  Referer: 'https://pysd.jnu.edu.cn/weoverview/overview/index.do'
                },
                maxRedirects: 0,
                timeout: 10000
              }
            );
            const isStatus200 = typeof response.status === 'function'
              ? response.status() === 200
              : Boolean(response.ok?.());
            if (isStatus200) {
              const json = await response.json().catch(() => null);
              if (
                json?.success === true
                && json.data !== null
                && typeof json.data === 'object'
                && !Array.isArray(json.data)
              ) {
                return 'authenticated';
              }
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

/**
 * Passive Playwright network observer for jwxk.jnu.edu.cn.
 * Makes zero extra requests; captures token + studentCode from natural browser
 * XHR/fetch traffic (`register.do`, `student/<xh>.do`, `token` header) and
 * records redacted `/xsxkapp/...` paths for zero-PII diagnostics.
 */
export function createJwxkSessionObserver(context) {
  let token = null;
  let studentCode = null;
  const observedPaths = [];
  const observedSet = new Set();
  const pending = new Set();
  let detached = false;

  const recordPath = (pathname) => {
    if (!pathname || !pathname.toLowerCase().startsWith('/xsxkapp/')) return;
    if (observedPaths.length >= 20) return;
    const redacted = redactJwxkObservedPath(pathname);
    if (!redacted || observedSet.has(redacted)) return;
    observedSet.add(redacted);
    observedPaths.push(redacted);
  };

  const onRequest = (request) => {
    try {
      const urlString = typeof request?.url === 'function' ? request.url() : '';
      const parsed = new URL(urlString);
      if (parsed.hostname.toLowerCase() !== 'jwxk.jnu.edu.cn') return;
      const pathname = parsed.pathname.replace(/;[^/]*/g, '');
      recordPath(pathname);

      const headers = typeof request.headers === 'function' ? request.headers() : null;
      const hdrToken = normalizeStoredString(readHeaderCaseInsensitive(headers, 'token'));
      if (hdrToken) token = hdrToken;

      const pathCode = extractStudentCodeFromJwxkPath(pathname);
      if (pathCode) studentCode = pathCode;
    } catch {
      // ignore malformed/transient request events
    }
  };

  const onResponse = (response) => {
    try {
      const urlString = typeof response?.url === 'function' ? response.url() : '';
      const parsed = new URL(urlString);
      if (parsed.hostname.toLowerCase() !== 'jwxk.jnu.edu.cn') return;
      const pathname = parsed.pathname.replace(/;[^/]*/g, '');
      recordPath(pathname);

      const status = typeof response.status === 'function' ? response.status() : 0;
      if (status !== 200) return;

      const isRegister = /^\/xsxkapp\/sys\/xsxkapp\/student\/register\.do$/i.test(pathname);
      const pathCode = !isRegister ? extractStudentCodeFromJwxkPath(pathname) : null;
      if (pathCode) studentCode = pathCode;
      if (!isRegister && !pathCode) return;

      const task = (async () => {
        const json = typeof response.json === 'function'
          ? await response.json().catch(() => null)
          : null;
        if (!json || typeof json !== 'object') return;
        if (json.code !== '1' && json.code !== 1) return;
        const data = json.data;
        if (!data || typeof data !== 'object') return;
        if (isRegister) {
          const freshToken = normalizeStoredString(data.token);
          const freshCode = normalizeStudentCode(
            data.number ?? data.code ?? data.studentCode ?? data.xh
          );
          if (freshToken) token = freshToken;
          if (freshCode) studentCode = freshCode;
        } else {
          const freshCode = normalizeStudentCode(
            data.code ?? data.number ?? data.studentCode ?? data.xh
          );
          if (freshCode) studentCode = freshCode;
        }
      })().catch(() => {}).finally(() => {
        pending.delete(task);
      });
      pending.add(task);
    } catch {
      // ignore malformed/transient response events
    }
  };

  if (typeof context?.on === 'function') {
    context.on('request', onRequest);
    context.on('response', onResponse);
  }

  return {
    getSession() {
      if (!token && !studentCode) return null;
      return { token, studentCode };
    },
    getObservedPaths() {
      return [...observedPaths];
    },
    hasObservedXsxkapp() {
      return observedPaths.length > 0;
    },
    async flush() {
      if (pending.size === 0) return;
      await Promise.allSettled([...pending]);
    },
    detach() {
      if (detached) return;
      detached = true;
      if (typeof context?.off === 'function') {
        context.off('request', onRequest);
        context.off('response', onResponse);
      } else if (typeof context?.removeListener === 'function') {
        context.removeListener('request', onRequest);
        context.removeListener('response', onResponse);
      }
    }
  };
}

export async function extractJwxkSession(context, { observed = null } = {}) {
  let token = normalizeStoredString(observed?.token);
  let studentCode = normalizeStudentCode(observed?.studentCode);
  let pages = [];
  try {
    pages = typeof context?.pages === 'function' ? context.pages() : [];
  } catch {
    pages = [];
  }
  for (const candidatePage of pages) {
    if (!candidatePage || (typeof candidatePage.isClosed === 'function' && candidatePage.isClosed())) continue;
    if (safeHost(candidatePage.url()) !== 'jwxk.jnu.edu.cn') continue;
    const meta = await readJwxkStorageFromPage(candidatePage);
    if (!meta) continue;
    if (!token && meta.token) token = meta.token;
    if (!studentCode && meta.studentCode) studentCode = meta.studentCode;
    if (token && studentCode) break;
  }
  if (!token || !studentCode) {
    const allCookies = typeof context?.cookies === 'function'
      ? await context.cookies().catch(() => [])
      : [];
    const cookieMeta = readJwxkCookieHints(allCookies);
    if (!token && cookieMeta?.token) token = cookieMeta.token;
    if (!studentCode && cookieMeta?.studentCode) studentCode = cookieMeta.studentCode;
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
    const normalized = normalizeDomain(cookie.domain);
    if (!isJnuHost(normalized)) continue;
    if (replaceAll && !isUnifiedAuthExportCookie(cookie, normalized)) {
      continue;
    }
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

export function resolveBrowserSsoEntryUrl(service, entryUrl = null) {
  const serviceUrl = safeResolveServiceTarget(service);
  if (!serviceUrl) return { ok: false, reason: 'invalid-service' };
  const targetHostname = safeHostname(serviceUrl);
  const normalizedService = String(service ?? '').trim().toLowerCase();
  let targetUrl = normalizedService === 'jwxt' ? JWXT_SSO_ENTRY_URL : serviceUrl;
  if (entryUrl !== null && entryUrl !== undefined && String(entryUrl).trim() !== '') {
    try {
      const parsedOverride = new URL(String(entryUrl).trim());
      if (parsedOverride.protocol !== 'https:' || parsedOverride.hostname.toLowerCase() !== targetHostname) {
        return { ok: false, reason: 'invalid-entry-url' };
      }
      targetUrl = parsedOverride.href;
    } catch {
      return { ok: false, reason: 'invalid-entry-url' };
    }
  }
  return { ok: true, targetUrl, targetHostname, normalizedService };
}

/**
 * Perform a single silent headless SSO pass for a named JNU service using the
 * already-saved ICAS session cookies (CASTGC). Never bypasses login or CAPTCHA;
 * fails closed immediately if ICAS displays a login form.
 */
export async function silentBrowserSso({
  service,
  entryUrl = null,
  state,
  browser,
  timeoutMs = 20000,
  persist = true,
  launchProfileImpl = launchProfile
} = {}) {
  if (process.env.JNU_BACKEND === 'mock' || process.env.JNU_DISABLE_BROWSER_SSO === '1') {
    return { ok: false, reason: 'browser-sso-disabled' };
  }

  const resolvedTarget = resolveBrowserSsoEntryUrl(service, entryUrl);
  if (!resolvedTarget.ok) {
    return resolvedTarget;
  }
  const { targetUrl, targetHostname, normalizedService } = resolvedTarget;

  const baseState = state ?? await loadState().catch(() => null);
  if (!hasCasSession(baseState?.cookies ?? [])) {
    return { ok: false, reason: 'no-cas-session' };
  }

  await paceRequest('browser-sso', 1000);

  let launched;
  try {
    launched = await launchProfileImpl({
      browser: browser ?? baseState?.browser,
      headless: true
    });
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === 'BROWSER_BUSY'
        ? 'browser-busy'
        : error?.code === 'PERMISSION_DENIED'
          ? 'permission-denied'
          : 'browser-unavailable',
      message: error?.message ?? String(error)
    };
  }

  const { context } = launched;
  const jwxkObserver = normalizedService === 'jwxk' ? createJwxkSessionObserver(context) : null;
  try {
    await hydrateContextCookies(context, baseState, { excludeHost: targetHostname });
    const page = context.pages()[0] ?? await context.newPage();
    const gotoResponse = await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: Math.min(timeoutMs, 15000)
    }).catch(() => null);
    const gotoStatus = typeof gotoResponse?.status === 'function' ? gotoResponse.status() : null;
    if (normalizedService === 'jwxt' && Number.isInteger(gotoStatus) && gotoStatus >= 500) {
      const currentHost = safeHost(page.url());
      const currentHostname = safeHostname(page.url());
      const onErrorOrTargetHost = !currentHostname
        || currentHostname === targetHostname
        || AUTH_HOST_PATTERN.test(currentHostname)
        || isJnuHost(currentHostname);
      if (onErrorOrTargetHost) {
        return {
          ok: false,
          reason: 'upstream-error',
          status: gotoStatus,
          finalHost: currentHost,
          finalPath: safePathname(page.url())
        };
      }
    }

    const waitDiagnostics = {};
    const outcome = await waitForSession(context, page, {
      targetUrl,
      timeoutMs,
      failFastOnLoginForm: true,
      jwxkObserver,
      diagnostics: waitDiagnostics
    });
    await jwxkObserver?.flush?.();
    if (outcome !== 'authenticated') {
      const extraDiagnostics = normalizedService === 'jwxk'
        ? await collectJwxkFailureDiagnostics(context, page, jwxkObserver)
        : null;
      return {
        ok: false,
        reason: outcome === 'login-required' ? 'cas-login-required' : outcome,
        ...(Number.isInteger(waitDiagnostics.status) ? { status: waitDiagnostics.status } : {}),
        finalHost: safeHost(page.url()),
        finalPath: safePathname(page.url()),
        ...(extraDiagnostics ?? {})
      };
    }

    const jwxk = normalizedService === 'jwxk'
      ? await extractJwxkSession(context, { observed: jwxkObserver?.getSession?.() })
      : null;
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
    jwxkObserver?.detach?.();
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

export async function readJwxkStorageFromPage(page) {
  const targets = collectJwxkEvalTargets(page);
  let token = null;
  let studentCode = null;
  for (const target of targets) {
    try {
      const raw = await target.evaluate(() => {
        const collect = (store) => {
          const out = [];
          if (!store) return out;
          try {
            for (let i = 0; i < store.length; i += 1) {
              const key = store.key(i);
              if (typeof key === 'string') {
                out.push([key, store.getItem(key)]);
              }
            }
          } catch {
            // ignore storage security errors
          }
          return out;
        };
        return {
          token: window.sessionStorage?.getItem('token') || window.localStorage?.getItem('token') || null,
          studentCode: window.sessionStorage?.getItem('studentCode') || window.localStorage?.getItem('studentCode') || null,
          studentInfo: window.sessionStorage?.getItem('studentInfo') || window.localStorage?.getItem('studentInfo') || null,
          entries: [...collect(window.sessionStorage), ...collect(window.localStorage)]
        };
      });
      const parsed = parseJwxkStorage(raw);
      if (!parsed) continue;
      if (!token && parsed.token) token = parsed.token;
      if (!studentCode && parsed.studentCode) studentCode = parsed.studentCode;
      if (token && studentCode) break;
    } catch {
      // skip detached/cross-origin frame
    }
  }
  if (!token && !studentCode) return null;
  return { token, studentCode };
}

function collectJwxkEvalTargets(page) {
  if (!page) return [];
  if (typeof page.frames === 'function') {
    const frames = [];
    try {
      for (const frame of page.frames()) {
        if (!frame || typeof frame.evaluate !== 'function') continue;
        const frameUrl = typeof frame.url === 'function' ? frame.url() : '';
        if (safeHost(frameUrl) === 'jwxk.jnu.edu.cn') {
          frames.push(frame);
        }
      }
    } catch {
      // fall through
    }
    if (frames.length > 0) return frames;
  }
  return typeof page.evaluate === 'function' ? [page] : [];
}

function parseJwxkStorage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let token = normalizeStoredString(raw.token);
  let studentCode = normalizeStudentCode(raw.studentCode);
  if (!studentCode && raw.studentInfo) {
    const fromInfo = extractFromJwxkObject(raw.studentInfo, { allowCodeFallback: true });
    if (!token && fromInfo.token) token = fromInfo.token;
    if (!studentCode && fromInfo.studentCode) studentCode = fromInfo.studentCode;
  }

  if (Array.isArray(raw.entries) && (!token || !studentCode)) {
    for (const pair of raw.entries) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const key = String(pair[0] ?? '').trim();
      const lowerKey = key.toLowerCase();
      const rawVal = pair[1];
      if (rawVal === undefined || rawVal === null) continue;
      const valText = String(rawVal).trim();
      if (!valText) continue;

      if (!token && isJwxkTokenKey(lowerKey) && !valText.startsWith('{') && !valText.startsWith('[')) {
        const candidate = normalizeStoredString(valText);
        if (candidate && candidate !== 'true' && candidate !== 'false') {
          token = candidate;
        }
      }
      if (!studentCode && isJwxkStudentCodeKey(lowerKey) && !valText.startsWith('{') && !valText.startsWith('[')) {
        const candidate = normalizeStudentCode(valText);
        if (candidate) {
          studentCode = candidate;
        }
      }
      if ((!token || !studentCode) && valText.startsWith('{')) {
        const allowCodeFallback = /student|user|info|batch|xsxk|auth|login/i.test(lowerKey);
        const extracted = extractFromJwxkObject(valText, { allowCodeFallback });
        if (!token && extracted.token) token = extracted.token;
        if (!studentCode && extracted.studentCode) studentCode = extracted.studentCode;
      }
      if (token && studentCode) break;
    }
  }

  if (!token && !studentCode) return null;
  return { token, studentCode };
}

function extractFromJwxkObject(value, { allowCodeFallback = false } = {}) {
  let obj = value;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return { token: null, studentCode: null };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { token: null, studentCode: null };
  }
  const token = normalizeStoredString(obj.token ?? obj.data?.token);
  const hasStudentSignals = allowCodeFallback
    || Array.isArray(obj.electiveBatchList)
    || Array.isArray(obj.data?.electiveBatchList)
    || Boolean(obj.campusName ?? obj.collegeName ?? obj.data?.campusName ?? obj.data?.collegeName);

  const explicitCode = normalizeStudentCode(
    obj.studentCode ?? obj.xh ?? obj.data?.studentCode ?? obj.data?.xh
  );
  const fallbackCode = hasStudentSignals
    ? normalizeStudentCode(obj.code ?? obj.number ?? obj.data?.code ?? obj.data?.number)
    : null;
  return {
    token,
    studentCode: explicitCode ?? fallbackCode
  };
}

function isJwxkTokenKey(lowerKey) {
  return lowerKey === 'token'
    || lowerKey === 'access_token'
    || lowerKey === 'accesstoken'
    || lowerKey === 'xsxktoken'
    || lowerKey === 'xktoken'
    || lowerKey.endsWith('_token')
    || lowerKey.endsWith('-token');
}

function isJwxkStudentCodeKey(lowerKey) {
  return lowerKey === 'studentcode'
    || lowerKey === 'student_code'
    || lowerKey === 'xh'
    || lowerKey === 'studentno'
    || lowerKey === 'student_no'
    || lowerKey === 'stucode';
}

function normalizeStudentCode(value) {
  const text = normalizeStoredString(value);
  if (!text) return null;
  const lower = text.toLowerCase();
  if (lower === 'true' || lower === 'false' || text.length < 4 || /\s/.test(text)) {
    return null;
  }
  return text;
}

function readJwxkCookieHints(cookies = []) {
  const nowSeconds = Date.now() / 1000;
  let token = null;
  let studentCode = null;
  for (const cookie of cookies ?? []) {
    if (!cookie || typeof cookie.name !== 'string') continue;
    if (normalizeDomain(cookie.domain) !== 'jwxk.jnu.edu.cn') continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    const lowerName = cookie.name.trim().toLowerCase();
    if (!token && isJwxkTokenKey(lowerName)) {
      const val = normalizeStoredString(cookie.value);
      if (val && val !== 'true' && val !== 'false') token = val;
    } else if (!studentCode && isJwxkStudentCodeKey(lowerName)) {
      const val = normalizeStudentCode(cookie.value);
      if (val) studentCode = val;
    }
  }
  if (!token && !studentCode) return null;
  return { token, studentCode };
}

function mergeJwxkMeta(...sources) {
  let token = null;
  let studentCode = null;
  for (const src of sources) {
    if (!src) continue;
    if (!token && src.token) token = src.token;
    if (!studentCode && src.studentCode) studentCode = src.studentCode;
  }
  if (!token && !studentCode) return null;
  return { token, studentCode };
}

async function findJwxkAppLinkInDom(page) {
  const targets = collectJwxkEvalTargets(page);
  for (const target of targets) {
    try {
      const rawHref = await target.evaluate(() => {
        const anchor = document.querySelector('a[href*="/xsxkapp/"]');
        if (anchor) {
          const href = anchor.getAttribute('href');
          if (href) return href;
        }
        const iframe = document.querySelector('iframe[src*="/xsxkapp/"]');
        if (iframe) {
          const src = iframe.getAttribute('src');
          if (src) return src;
        }
        return null;
      });
      if (!rawHref) continue;
      const base = typeof target.url === 'function' ? target.url() : page.url();
      const resolved = new URL(String(rawHref).trim(), base);
      if (
        resolved.protocol === 'https:'
        && resolved.hostname.toLowerCase() === 'jwxk.jnu.edu.cn'
        && resolved.pathname.toLowerCase().startsWith('/xsxkapp/')
      ) {
        return resolved.href;
      }
    } catch {
      // ignore evaluation errors
    }
  }
  return null;
}

export async function collectJwxkFailureDiagnostics(context, page, jwxkObserver) {
  const nowSeconds = Date.now() / 1000;
  const allCookies = typeof context?.cookies === 'function'
    ? await context.cookies().catch(() => [])
    : [];
  const cookieNameSet = new Set();
  for (const cookie of allCookies) {
    if (!cookie || typeof cookie.name !== 'string') continue;
    if (normalizeDomain(cookie.domain) !== 'jwxk.jnu.edu.cn') continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    const name = cookie.name.trim();
    if (name) cookieNameSet.add(name);
  }

  const storageKeySet = new Set();
  for (const target of collectJwxkEvalTargets(page)) {
    try {
      const keys = await target.evaluate(() => {
        const out = [];
        for (const store of [window.sessionStorage, window.localStorage]) {
          if (!store) continue;
          try {
            for (let i = 0; i < store.length; i += 1) {
              const k = store.key(i);
              if (typeof k === 'string' && k.trim()) out.push(k.trim());
            }
          } catch {
            // ignore
          }
        }
        return out;
      });
      if (Array.isArray(keys)) {
        for (const k of keys) {
          if (typeof k === 'string' && k.trim()) storageKeySet.add(k.trim());
        }
      }
    } catch {
      // ignore
    }
  }

  const cookieNames = [...cookieNameSet].sort();
  const storageKeys = [...storageKeySet].sort();
  const observedPaths = typeof jwxkObserver?.getObservedPaths === 'function'
    ? jwxkObserver.getObservedPaths()
    : [];

  return {
    ...(cookieNames.length > 0 ? { cookieNames } : {}),
    ...(storageKeys.length > 0 ? { storageKeys } : {}),
    ...(observedPaths.length > 0 ? { observedPaths } : {})
  };
}

function extractStudentCodeFromJwxkPath(pathname) {
  const match = String(pathname ?? '').match(/^\/xsxkapp\/sys\/xsxkapp\/student\/([^/]+)\.do$/i);
  if (!match) return null;
  let segment = match[1];
  try {
    segment = decodeURIComponent(segment);
  } catch {
    // keep raw segment
  }
  const lower = segment.trim().toLowerCase();
  if (!lower || lower === 'register' || lower === 'xkxf' || lower === 'index') {
    return null;
  }
  return normalizeStudentCode(segment);
}

function redactJwxkObservedPath(pathname) {
  const clean = String(pathname ?? '').split(/[?#]/)[0].replace(/;[^/]*/g, '');
  if (!clean) return null;
  return clean
    .replace(
      /^(\/xsxkapp\/sys\/xsxkapp\/student\/)(?!(?:register|xkxf|index)\.do$)[^/]+(\.do)$/i,
      '$1<id>$2'
    )
    .replace(/\d{6,}/g, '<id>');
}

function readHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return null;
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

function isUnifiedAuthExportCookie(cookie, normalizedDomain) {
  if (AUTH_HOST_PATTERN.test(normalizedDomain)) return true;
  return normalizedDomain === 'jnu.edu.cn' && hasCasSession([cookie]);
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

function safePathname(url) {
  try {
    return new URL(url).pathname.replace(/;[^/]*/g, '');
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
