import { readFileSync } from 'node:fs';

import { silentBrowserSso } from './browser-sso.js';
import { exchangeCasTicket, hasCasSession, hasHostSession, isJnuHost, isLoginPageHtml } from './cas.js';
import { CookieJar, readSetCookies } from './cookies.js';
import { CliError, loginRequired, upstreamChanged } from './errors.js';
import { notCaptured } from './not-captured.js';
import { paceRequest } from './rate-limit.js';
import { loadState, saveState } from './state.js';

export const JWXT_ORIGIN = 'https://jw.jnu.edu.cn';
export const JWXT_BASE = `${JWXT_ORIGIN}/jwapp`;
export const JWXT_LOGIN_URL = `${JWXT_ORIGIN}/new/index.html`;
export const JWXT_STATUS_PATH = '/jsonp/getCurrentLocale.json';
export const JWXT_USER_INFO_PATH = '/jsonp/userDesktopInfo.json';
const JWXT_NON_AUTH_COOKIE_NAMES = new Set(['route', 'amp.locale', 'emap_lang', 'theme']);
const DEFAULT_TIMEOUT_MS = 20000;

/**
 * Thin JSON client for jw.jnu.edu.cn that replays the SPA's XHR conventions
 * using cookies captured by `jnu-cli auth login`. No browser is launched here.
 */
export class JwxtClient {
  constructor({ state, fetchImpl, persist = true, browserSsoImpl } = {}) {
    this.state = state ?? null;
    this.jar = new CookieJar(state?.cookies ?? []);
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
    this.persistEnabled = persist;
    this.browserSsoImpl = browserSsoImpl !== undefined
      ? browserSsoImpl
      : (fetchImpl === undefined && process.env.JNU_BACKEND !== 'mock' ? silentBrowserSso : null);
    this.requests = 0;
    this._casExchanged = false;
    this._browserSsoAttempted = false;
    this._activeApps = null;
    this._triedCasUrls = new Set();
  }

  hasSession() {
    return this.jar.cookies.some((cookie) => /jnu\.edu\.cn$/i.test(cookie.domain.replace(/^\./, '')));
  }

  hasHostCookies(target, { exactHost = true } = {}) {
    const host = String(target).includes('://') ? new URL(target).hostname : String(target);
    return hasHostSession(this.jar.cookies, host, { exactHost });
  }

  hasJwxtSession() {
    const authCookies = this.jar.cookies.filter(
      (cookie) => !JWXT_NON_AUTH_COOKIE_NAMES.has(String(cookie?.name ?? '').trim().toLowerCase())
    );
    return hasHostSession(authCookies, 'jw.jnu.edu.cn', { exactHost: true });
  }

  async ensureCasSession({
    redirectUrl = null,
    requestMethod = null,
    apps = null,
    entryUrls = null,
    preferBrowser = false,
    preserveHostCookies = false,
    allowAdditionalHttp = false
  } = {}) {
    if (!hasCasSession(this.jar.cookies)) {
      return { attempted: false, ok: false, reason: 'no-cas-session' };
    }

    const effectiveApps = Array.isArray(apps)
      ? apps
      : (Array.isArray(this._activeApps) ? this._activeApps : []);
    const firstApp = effectiveApps.find((app) => typeof app === 'string' && app.trim())?.trim() || 'wdkb';
    const browserEntryUrl = `${JWXT_ORIGIN}/jwapp/sys/${firstApp}/*default/index.do`;

    let bestHttpFailure = null;
    const combinedHttpTrace = [];
    let attempted = false;

    if (!preferBrowser && (!this._casExchanged || allowAdditionalHttp)) {
      const candidates = buildJwxtCasCandidates({
        redirectUrl,
        requestMethod,
        apps: effectiveApps,
        entryUrls
      }).filter((candidate) => !this._triedCasUrls.has(candidate));

      if (candidates.length > 0) {
        this._casExchanged = true;
        for (const candidate of candidates) {
          this._triedCasUrls.add(candidate);
          attempted = true;
          const snapshot = preserveHostCookies && typeof this.jar.snapshot === 'function'
            ? this.jar.snapshot()
            : null;
          const result = await exchangeCasTicket(this.jar, candidate, {
            fetchImpl: this.fetchImpl,
            clearTargetHostCookies: !preserveHostCookies,
            targetHost: 'jw.jnu.edu.cn'
          });
          if (result.ok) {
            return { attempted: true, ...result, viaBrowser: false };
          }
          if (snapshot && typeof this.jar.restore === 'function') {
            this.jar.restore(snapshot);
          }
          if (Array.isArray(result.hopTrace)) {
            combinedHttpTrace.push(...result.hopTrace);
          }
          if (!bestHttpFailure || httpFailurePriority(result) > httpFailurePriority(bestHttpFailure)) {
            bestHttpFailure = result;
          }
          if (result.reason === 'cas-login-required' || result.reason === 'disallowed-redirect-host') {
            break;
          }
        }
      }
    }

    if (!this._browserSsoAttempted && typeof this.browserSsoImpl === 'function' && hasCasSession(this.jar.cookies)) {
      this._browserSsoAttempted = true;
      attempted = true;
      const sso = await this.browserSsoImpl({
        service: 'jwxt',
        entryUrl: browserEntryUrl,
        state: { ...(this.state ?? {}), cookies: this.jar.toJSON() },
        persist: false
      });
      if (sso?.ok && Array.isArray(sso.cookies)) {
        this.jar.cookies = sso.cookies
          .filter((cookie) => cookie && typeof cookie.name === 'string' && typeof cookie.domain === 'string')
          .map((cookie) => ({ path: '/', expires: -1, ...cookie }));
        this.jar.dirty = true;
        if (sso.state && typeof sso.state === 'object') {
          this.state = { ...(this.state ?? {}), ...sso.state, cookies: this.jar.toJSON() };
        }
        return {
          attempted: true,
          ok: true,
          viaBrowser: true,
          host: 'jw.jnu.edu.cn'
        };
      }
      return {
        attempted: true,
        ok: false,
        viaBrowser: true,
        reason: sso?.reason ?? bestHttpFailure?.reason ?? 'browser-sso-failed',
        ...buildCasFailureDiagnostics(bestHttpFailure, sso, combinedHttpTrace)
      };
    }

    if (bestHttpFailure) {
      return {
        attempted: true,
        ...bestHttpFailure,
        viaBrowser: false,
        ...buildCasFailureDiagnostics(bestHttpFailure, null, combinedHttpTrace)
      };
    }
    return {
      attempted,
      ok: false,
      reason: this._casExchanged ? 'already-exchanged' : 'cas-exchange-unavailable'
    };
  }

  async loginStatus() {
    const options = { skipAuthCheck: true, skipCaptureGuard: true };
    const userInfo = await this.send('GET', JWXT_USER_INFO_PATH, { ...options, query: { type: '' } });
    const userJson = await parseStatusResponse(userInfo.response, JWXT_USER_INFO_PATH);
    if (userJson?.hasLogin === true) return loginResult(userJson);

    const { response } = await this.send('GET', JWXT_STATUS_PATH, options);
    return loginResult(await parseStatusResponse(response, JWXT_STATUS_PATH));
  }

  async get(path, { query, menuId, referer, allowAnyCode, skipCaptureGuard, skipAuthCheck, _inEnsureRole, _retriedCas } = {}) {
    const json = await this.request('GET', path, {
      query,
      menuId,
      referer,
      allowAnyCode,
      skipCaptureGuard,
      skipAuthCheck,
      _inEnsureRole,
      _retriedCas
    });
    return unwrapData(json);
  }

  async post(path, body, { query, menuId, referer, allowAnyCode, skipCaptureGuard, skipAuthCheck, _inEnsureRole, _retriedCas } = {}) {
    const json = await this.request('POST', path, {
      query,
      body,
      menuId,
      referer,
      allowAnyCode,
      skipCaptureGuard,
      skipAuthCheck,
      _inEnsureRole,
      _retriedCas
    });
    return unwrapData(json);
  }

  async postForm(path, form, { query, menuId, referer, skipCaptureGuard, skipAuthCheck, _inEnsureRole, _retriedCas } = {}) {
    const json = await this.request('POST', path, {
      query,
      form,
      menuId,
      referer,
      skipCaptureGuard,
      skipAuthCheck,
      _inEnsureRole,
      _retriedCas
    });
    return unwrapData(json);
  }

  async send(method, path, options = {}) {
    const url = buildUrl(path, options.query);
    if (!options.skipCaptureGuard) requireCapturedEndpoints();
    if (!options.skipAuthCheck && !this.hasSession()) {
      throw loginRequired('No saved JNU session was found.');
    }

    const headers = {
      'Accept': 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest',
      'Referer': options.referer ?? JWXT_LOGIN_URL,
      'Origin': JWXT_ORIGIN,
      'moduleid': 'null',
      'menuid': options.menuId ?? 'null',
      'lastaccesstime': String(Date.now()),
      'User-Agent': 'Mozilla/5.0 (jnu-cli; +https://github.com/) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36'
    };
    const cookie = this.jar.header(url);
    if (cookie) headers.Cookie = cookie;
    let body;
    if (options.form !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      body = new URLSearchParams(
        Object.entries(options.form)
          .filter(([, value]) => value !== undefined && value !== null)
          .map(([key, value]) => [key, String(value)])
      ).toString();
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json;charset=UTF-8';
      body = JSON.stringify(options.body);
    }

    let response;
    try {
      await paceRequest('jwxt', 250);
      this.requests += 1;
      response = await this.fetchImpl(url, {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(Number(process.env.JNU_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
      });
    } catch (cause) {
      throw new CliError('NETWORK_ERROR', `Request to ${url.pathname} failed: ${cause?.message ?? cause}`, {
        hint: 'Check network access to jw.jnu.edu.cn (campus network access may be required), then retry once.',
        cause
      });
    }

    this.jar.store(url, readSetCookies(response.headers));
    return { url, response };
  }

  async _tryReactiveCasRetry(method, path, options, { redirectUrl = null } = {}) {
    if (options._retriedCas || process.env.JNU_BACKEND === 'mock' || !hasCasSession(this.jar.cookies)) {
      return { retried: false, exchange: null };
    }
    const exchange = await this.ensureCasSession({
      redirectUrl,
      requestMethod: method,
      apps: this._activeApps
    });
    if (!exchange.ok) {
      return { retried: false, exchange };
    }
    if (!options._inEnsureRole && Array.isArray(this._activeApps) && this._activeApps.length > 0) {
      await ensureJwxtRole(this, this._activeApps, { _retriedCas: true });
    }
    const json = await this.request(method, path, { ...options, _retriedCas: true });
    return { retried: true, json };
  }

  async request(method, path, options = {}) {
    const { url, response } = await this.send(method, path, options);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location') ?? '';
      const redirectUrl = resolveJnuRedirect(location, url);
      const retry = await this._tryReactiveCasRetry(method, path, options, { redirectUrl });
      if (retry.retried) return retry.json;
      throw casExchangeFailureError(
        retry.exchange,
        'JWXT redirected to unified authentication.',
        {
          status: response.status,
          location: redactLocation(location)
        }
      );
    }
    if (response.status === 401) {
      const retry = await this._tryReactiveCasRetry(method, path, options);
      if (retry.retried) return retry.json;
      throw casExchangeFailureError(
        retry.exchange,
        'JWXT rejected the saved session (HTTP 401).'
      );
    }
    if (response.status === 403) {
      throw new CliError('PERMISSION_DENIED', `JWXT returned HTTP 403 for ${url.pathname}.`, {
        hint: 'Confirm this account can open the same page in the JWXT web UI.'
      });
    }
    if (response.status === 429) {
      throw new CliError('RATE_LIMITED', 'JWXT rate-limited this client (HTTP 429).', {
        hint: 'Stop and wait several minutes before retrying. Do not loop.'
      });
    }

    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      if (response.status >= 500) {
        throw new CliError('UPSTREAM_ERROR', `JWXT returned HTTP ${response.status} for ${url.pathname}.`, {
          hint: 'The school system may be busy or under maintenance. Retry later, once.',
          details: { status: response.status }
        });
      }
      if (isAuthHtmlResponse(text)) {
        const retry = await this._tryReactiveCasRetry(method, path, options);
        if (retry.retried) return retry.json;
        throw casExchangeFailureError(
          retry.exchange,
          'JWXT returned the unified-auth login page.'
        );
      }
      throw upstreamChanged(`JWXT returned non-JSON content for ${url.pathname} (HTTP ${response.status}).`, {
        status: response.status,
        snippet: text.slice(0, 200)
      });
    }

    if (response.status >= 500) {
      throw new CliError('UPSTREAM_ERROR', `JWXT returned HTTP ${response.status} for ${url.pathname}.`, {
        hint: 'The school system may be busy or under maintenance. Retry later, once.',
        details: { status: response.status, upstreamCode: json?.code, upstreamMessage: json?.message }
      });
    }

    if (
      !options.allowAnyCode
      && json
      && typeof json === 'object'
      && 'code' in json
      && ![0, 200].includes(Number(json.code))
    ) {
      const message = String(json.message ?? json.msg ?? '');
      if (Number(json.code) === 401 || /未登录|登录超时|重新登录|token/i.test(message)) {
        const retry = await this._tryReactiveCasRetry(method, path, options);
        if (retry.retried) return retry.json;
        throw casExchangeFailureError(
          retry.exchange,
          `JWXT reported: ${message || `code ${json.code}`}`
        );
      }
      throw new CliError('UPSTREAM_ERROR', `JWXT returned code ${json.code} for ${url.pathname}: ${message || 'no message'}`, {
        hint: 'Verify the arguments (term format is YYYY-N, e.g. 2025-1 = 2025-2026 first semester). Retry at most once.',
        details: { upstreamCode: json.code, upstreamMessage: message }
      });
    }

    return json;
  }

  async persist() {
    if (!this.persistEnabled || !this.jar.dirty || !this.state) return;
    await saveState({ ...this.state, cookies: this.jar.toJSON() });
    this.jar.dirty = false;
  }
}

export const JNU_ENDPOINTS_CAPTURED = process.env.JNU_ENDPOINTS_CAPTURED === '1';

/**
 * Until authenticated JNU traffic is captured, real mode must not replay
 * guessed academic API paths against jw.jnu.edu.cn.
 */
export function requireCapturedEndpoints() {
  if (process.env.JNU_BACKEND === 'mock' || JNU_ENDPOINTS_CAPTURED) return;
  throw notCaptured('jw.jnu.edu.cn academic services');
}

export async function createClient(options = {}) {
  if (process.env.JNU_BACKEND === 'mock' && !options.fetchImpl) {
    return new JwxtClient({
      state: mockState(),
      fetchImpl: createMockFetch(),
      persist: false
    });
  }
  const state = options.state !== undefined ? options.state : await loadState();
  return new JwxtClient({
    state,
    fetchImpl: options.fetchImpl,
    persist: options.persist ?? (options.state === undefined),
    browserSsoImpl: options.browserSsoImpl
  });
}

export const STUDENT_ROLE_ID = '20200716150916600';
const JWXT_APPS = ['cjcx', 'wdkb'];

/**
 * JNU's academic endpoints return HTTP 403 until the browser role is set for
 * the app session. Replaying this captured call keeps HTTP queries equivalent
 * to opening the same app in the browser; it never changes account data.
 */
export async function ensureJwxtRole(client, apps = JWXT_APPS, { _retriedCas = false } = {}) {
  if (Array.isArray(apps) && apps.length > 0) {
    client._activeApps = [...apps];
  }
  for (const app of apps) {
    await client.postForm(
      `/jwapp/sys/funauthapp/api/changeAppRole/${app}/${STUDENT_ROLE_ID}.do`,
      { selectedRoleId: STUDENT_ROLE_ID },
      {
        referer: `${JWXT_ORIGIN}/jwapp/sys/${app}/*default/index.do`,
        skipCaptureGuard: true,
        skipAuthCheck: true,
        _inEnsureRole: true,
        _retriedCas
      }
    );
  }
}

/**
 * Run `fn(client)` and persist refreshed cookies afterwards, even on failure.
 */
export async function withClient(fn, { apps, skipBootstrap = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  const client = await createClient({ state, fetchImpl, browserSsoImpl, persist });
  const effectiveApps = apps ?? JWXT_APPS;
  client._activeApps = [...effectiveApps];
  try {
    if (process.env.JNU_BACKEND !== 'mock' && !skipBootstrap && client.hasSession()) {
      if (!client.hasJwxtSession() && hasCasSession(client.jar.cookies)) {
        const exchange = await client.ensureCasSession({ apps: effectiveApps });
        if (!exchange.ok) {
          throw casExchangeFailureError(
            exchange,
            'Failed to establish JWXT session via unified authentication.'
          );
        }
      }
      await ensureJwxtRole(client, effectiveApps);
    }
    return await fn(client);
  } finally {
    await client.persist().catch(() => {});
  }
}

export async function resolveStudentId(client) {
  if (client._studentId) return client._studentId;
  if (!client.hasSession()) {
    throw loginRequired('No saved JNU session was found.');
  }
  let status = await client.loginStatus();
  let lastExchange = null;
  if (!status?.loggedIn && process.env.JNU_BACKEND !== 'mock' && hasCasSession(client.jar.cookies)) {
    lastExchange = await client.ensureCasSession({
      entryUrls: [JWXT_LOGIN_URL],
      preserveHostCookies: client.hasJwxtSession() && client._casExchanged,
      allowAdditionalHttp: true
    });
    if (lastExchange?.ok) {
      status = await client.loginStatus();
      if (status?.loggedIn && Array.isArray(client._activeApps) && client._activeApps.length > 0) {
        await ensureJwxtRole(client, client._activeApps, { _retriedCas: true });
      }
    }
  }
  if (!status?.loggedIn) {
    throw casExchangeFailureError(
      lastExchange,
      'JWXT session is not active.'
    );
  }
  if (!status?.userId) {
    throw upstreamChanged('userDesktopInfo.json did not return userId.');
  }
  client._studentId = String(status.userId);
  return client._studentId;
}

export function buildUrl(path, query = {}) {
  const originRelative = path === '/jsonp'
    || path.startsWith('/jsonp/')
    || path === '/jwapp'
    || path.startsWith('/jwapp/');
  const prefix = originRelative ? JWXT_ORIGIN : JWXT_BASE;
  const url = new URL(`${prefix}${path.startsWith('/') ? path : `/${path}`}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  url.searchParams.set('_t', String(Date.now()));
  return url;
}

function redactLocation(location) {
  return location.replace(/([?&](?:ticket|token|code)=)[^&]+/gi, '$1<redacted>');
}

function resolveJnuRedirect(location, baseUrl) {
  if (!location || String(location).trim() === '') return null;
  try {
    const next = new URL(location, baseUrl);
    if (!['http:', 'https:'].includes(next.protocol)) return null;
    if (!isJnuHost(next.hostname)) return null;
    return next.href;
  } catch {
    return null;
  }
}

function isAuthHtmlResponse(text) {
  return /icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn|统一身份认证/i.test(text)
    || (typeof isLoginPageHtml === 'function' && isLoginPageHtml(text));
}

function isPostOnlyJwxtRedirect(urlString, requestMethod = null) {
  if (!urlString) return false;
  try {
    const parsed = new URL(urlString);
    const service = parsed.searchParams.get('service') ?? '';
    const combined = `${parsed.pathname} ${service}`;
    if (/\/changeAppRole\//i.test(combined)) return true;
    if (requestMethod && String(requestMethod).toUpperCase() !== 'GET') {
      if (/\.do(?:$|[?#])/i.test(service) && !/\/\*default\/index\.do/i.test(service)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function buildJwxtCasCandidates({ redirectUrl = null, requestMethod = null, apps = null, entryUrls = null } = {}) {
  const candidates = [];
  const add = (candidate) => {
    if (!candidate) return;
    try {
      const parsed = new URL(candidate);
      if (!['http:', 'https:'].includes(parsed.protocol)) return;
      if (!isJnuHost(parsed.hostname)) return;
      if (!candidates.includes(parsed.href)) {
        candidates.push(parsed.href);
      }
    } catch {
      // ignore invalid URL
    }
  };

  if (Array.isArray(entryUrls) && entryUrls.length > 0) {
    for (const url of entryUrls) add(url);
    return candidates;
  }

  const effectiveApps = Array.isArray(apps) ? apps : [];
  const firstApp = effectiveApps.find((app) => typeof app === 'string' && app.trim())?.trim() || null;
  const appEntryUrl = `${JWXT_ORIGIN}/jwapp/sys/${firstApp || 'wdkb'}/*default/index.do`;

  if (redirectUrl && isPostOnlyJwxtRedirect(redirectUrl, requestMethod)) {
    add(appEntryUrl);
    add(redirectUrl);
    add(JWXT_LOGIN_URL);
    return candidates;
  }

  if (redirectUrl) {
    add(redirectUrl);
  }

  add(appEntryUrl);
  add(JWXT_LOGIN_URL);

  return candidates;
}

function isUpstreamHttpFailure(failure) {
  if (!failure || typeof failure !== 'object') return false;
  if (Number.isInteger(failure.status) && failure.status >= 500) return true;
  if (typeof failure.reason === 'string' && /^unexpected-status-5\d\d$/.test(failure.reason)) return true;
  return false;
}

function httpFailurePriority(result) {
  if (!result || typeof result !== 'object') return 0;
  const reason = String(result.reason ?? '');
  if (reason === 'cas-login-required' || reason === 'disallowed-redirect-host') return 4;
  if (isUpstreamHttpFailure(result)) return 3;
  if (reason && reason !== 'no-cas-redirect') return 2;
  return 1;
}

function isUpstreamExchangeFailure(exchange) {
  if (!exchange || exchange.ok || !exchange.attempted) return false;
  if (exchange.reason === 'upstream-error') return true;
  if (Number.isInteger(exchange.browserStatus) && exchange.browserStatus >= 500) return true;
  if (exchange.viaBrowser) {
    if (
      ['browser-sso-disabled', 'browser-unavailable', 'browser-busy', 'permission-denied'].includes(exchange.reason)
      && isUpstreamHttpFailure({ reason: exchange.httpReason, status: exchange.httpStatus })
    ) {
      return true;
    }
    return false;
  }
  return isUpstreamHttpFailure(exchange)
    || isUpstreamHttpFailure({ reason: exchange.httpReason, status: exchange.httpStatus });
}

function casExchangeFailureError(exchange, fallbackLoginMessage, extraDetails = {}) {
  const details = {
    ...extraDetails,
    ...formatExchangeFailureDetails(exchange)
  };
  if (isUpstreamExchangeFailure(exchange)) {
    const status = exchange.browserStatus
      ?? exchange.httpStatus
      ?? (Number.isInteger(exchange.status) ? exchange.status : null);
    return new CliError(
      'UPSTREAM_ERROR',
      status
        ? `JWXT or ICAS returned HTTP ${status} during unified authentication.`
        : 'JWXT or ICAS returned an upstream server error during unified authentication.',
      {
        hint: 'The school system (jw.jnu.edu.cn / icas.jnu.edu.cn) is temporarily returning HTTP 5xx; your saved login session may still be valid. Retry later, once.',
        details
      }
    );
  }
  return loginRequired(fallbackLoginMessage, Object.keys(details).length > 0 ? details : undefined);
}

function sanitizeHopTraceEntry(entry) {
  const text = String(entry ?? '').trim();
  if (!text) return null;
  const cleaned = text.split(/[?#]/)[0].replace(/;[^/]*/g, '').trim();
  return cleaned || null;
}

function sanitizeHost(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  return text.split(/[/?#]/)[0].trim() || null;
}

function sanitizePathname(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const cleaned = text.split(/[?#]/)[0].replace(/;[^/]*/g, '').trim();
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function buildCasFailureDiagnostics(httpFailure, browserFailure, combinedTrace = null) {
  const out = {};
  if (httpFailure?.reason) out.httpReason = String(httpFailure.reason);
  if (Number.isInteger(httpFailure?.status)) out.httpStatus = httpFailure.status;
  const rawTrace = Array.isArray(combinedTrace) && combinedTrace.length > 0
    ? combinedTrace
    : httpFailure?.hopTrace;
  if (Array.isArray(rawTrace) && rawTrace.length > 0) {
    const trace = rawTrace.map(sanitizeHopTraceEntry).filter(Boolean).slice(0, 20);
    if (trace.length > 0) out.httpTrace = trace;
  }
  const browserHost = sanitizeHost(browserFailure?.finalHost);
  if (browserHost) out.browserFinalHost = browserHost;
  const browserPath = sanitizePathname(browserFailure?.finalPath);
  if (browserPath) out.browserFinalPath = browserPath;
  if (Number.isInteger(browserFailure?.status)) out.browserStatus = browserFailure.status;
  return out;
}

function formatExchangeFailureDetails(exchange) {
  if (!exchange?.attempted) return {};
  return {
    ...(exchange.reason ? { reason: exchange.reason } : {}),
    ...(exchange.httpReason ? { httpReason: exchange.httpReason } : {}),
    ...(Number.isInteger(exchange.httpStatus) ? { httpStatus: exchange.httpStatus } : {}),
    ...(Array.isArray(exchange.httpTrace) && exchange.httpTrace.length > 0 ? { httpTrace: exchange.httpTrace } : {}),
    ...(exchange.browserFinalHost ? { browserFinalHost: exchange.browserFinalHost } : {}),
    ...(exchange.browserFinalPath ? { browserFinalPath: exchange.browserFinalPath } : {}),
    ...(Number.isInteger(exchange.browserStatus) ? { browserStatus: exchange.browserStatus } : {})
  };
}

function unwrapData(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return json;
  if (Object.hasOwn(json, 'datas')) return json.datas;
  if (Object.hasOwn(json, 'data')) return json.data;
  return json;
}

function loginResult(json) {
  return {
    loggedIn: json?.hasLogin === true,
    userId: json?.userId ?? null,
    userName: json?.userName ?? null
  };
}

async function parseLoginResponse(response, path) {
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') ?? '';
    throw loginRequired('JWXT redirected to unified authentication.', {
      status: response.status,
      location: redactLocation(location)
    });
  }
  if (response.status === 401) {
    throw loginRequired('JWXT rejected the saved session (HTTP 401).');
  }
  if (response.status < 200 || response.status >= 300) {
    throw new CliError('UPSTREAM_ERROR', `JWXT returned HTTP ${response.status} for ${path}.`, {
      hint: 'The school system may be busy or under maintenance. Retry later, once.',
      details: { status: response.status }
    });
  }
  const text = await response.text().catch(() => '');
  try {
    return JSON.parse(text);
  } catch {
    if (/icas\.jnu\.edu\.cn|auth4\.jnu\.edu\.cn|统一身份认证/i.test(text)) {
      throw loginRequired('JWXT returned the unified-auth login page.');
    }
    throw upstreamChanged(`JWXT returned non-JSON content for ${path} (HTTP ${response.status}).`, {
      status: response.status,
      snippet: text.slice(0, 200)
    });
  }
}

async function parseStatusResponse(response, path) {
  try {
    return await parseLoginResponse(response, path);
  } catch (error) {
    if (error?.code !== 'LOGIN_REQUIRED') throw error;
    return null;
  }
}

// ---------------------------------------------------------------------------
// Mock backend (JNU_BACKEND=mock). Fixture file maps "METHOD /path" or
// "METHOD /path?key=value" (without _t) to either a JSON body or
// { "$status": 302, "$headers": {...}, "$body": ... }.
// ---------------------------------------------------------------------------

function mockState() {
  if (process.env.JNU_MOCK_LOGGED_OUT === '1') {
    return { cookies: [] };
  }
  return {
    browser: 'mock',
    cookies: [{ name: 'JSESSIONID', value: 'mock', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }]
  };
}

function createMockFetch() {
  const file = process.env.JNU_MOCK_FILE;
  const routes = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return async (url, init = {}) => {
    const target = new URL(url);
    target.searchParams.delete('_t');
    const paths = new Set([target.pathname]);
    if (target.pathname.startsWith('/jwapp/')) {
      paths.add(target.pathname.slice('/jwapp'.length));
    }
    const method = (init.method ?? 'GET').toUpperCase();
    const search = target.searchParams.toString();
    const candidates = [...paths].flatMap((path) => [
      ...(search ? [`${method} ${path}?${search}`] : []),
      `${method} ${path}`
    ]);
    const key = candidates.find((candidate) => Object.hasOwn(routes, candidate));
    if (!key) {
      return new Response(JSON.stringify({ code: 404, message: `mock route missing: ${candidates[0]}` }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });
    }
    const route = routes[key];
    if (route && typeof route === 'object' && '$status' in route) {
      const body = route.$body === undefined ? '' : (typeof route.$body === 'string' ? route.$body : JSON.stringify(route.$body));
      return new Response(route.$status >= 300 && route.$status < 400 ? null : body, {
        status: route.$status,
        headers: route.$headers ?? {}
      });
    }
    return new Response(JSON.stringify(route), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
}
