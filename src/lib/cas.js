import { readSetCookies } from './cookies.js';
import { CliError, invalidArgument } from './errors.js';
import { paceRequest } from './rate-limit.js';

export const ICAS_ORIGIN = 'https://icas.jnu.edu.cn';
export const ICAS_LOGIN_URL = `${ICAS_ORIGIN}/cas/login`;

export const SERVICE_TARGETS = Object.freeze({
  jwxt: 'https://jw.jnu.edu.cn/new/index.html',
  silab: 'https://silab.jnu.edu.cn',
  jwxk: 'https://jwxk.jnu.edu.cn',
  ehall: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index',
  fee: 'https://cw.jnu.edu.cn/fee/PayList.html',
  mynet: 'https://mynet.jnu.edu.cn',
  webvpn: 'https://webvpn.jnu.edu.cn/',
  notice: 'https://www.jnu.edu.cn/tz/list.psp',
  duty: 'https://webapi4.jnu.edu.cn/jqzb/'
});

export const SERVICE_NAMES = Object.freeze(Object.keys(SERVICE_TARGETS));

const CAS_COOKIE_NAME_PATTERN = /(?:^|_)(?:CASTGC|TGC|MOD_AUTH_CAS)$/i;
export const AUTH_HOST_PATTERN = /^(?:icas|auth\d*|cas)\.jnu\.edu\.cn$/i;

export function resolveServiceTarget(service) {
  if (service === undefined || service === null || service === '') {
    return null;
  }
  const key = String(service).trim().toLowerCase();
  if (!Object.hasOwn(SERVICE_TARGETS, key)) {
    throw invalidArgument(`Unknown service "${service}".`, { supported: SERVICE_NAMES });
  }
  return SERVICE_TARGETS[key];
}

export function resolveEntryUrl(service) {
  return resolveServiceTarget(service) ?? ICAS_LOGIN_URL;
}

export function isJnuHost(host) {
  return /^(?:[a-z0-9-]+\.)*jnu\.edu\.cn$/i.test(String(host ?? '').trim());
}

export function hasCasSession(cookies = []) {
  const nowSeconds = Date.now() / 1000;
  return (cookies ?? []).some((cookie) => {
    if (!cookie || isExpired(cookie, nowSeconds)) return false;
    const domain = normalizeDomain(cookie.domain);
    const name = String(cookie.name ?? '');
    if (!isJnuHost(domain)) return false;
    if (domain === 'icas.jnu.edu.cn') {
      return /(?:^|_)(?:CASTGC|TGC)$/i.test(name) || CAS_COOKIE_NAME_PATTERN.test(name);
    }
    return domain === 'jnu.edu.cn' && /(?:^|_)(?:CASTGC|TGC)$/i.test(name);
  });
}

export function hasHostSession(cookies = [], host, { exactHost = false } = {}) {
  const normalizedHost = normalizeDomain(host);
  if (!normalizedHost) return false;
  const nowSeconds = Date.now() / 1000;
  return (cookies ?? []).some((cookie) => {
    if (!cookie || isExpired(cookie, nowSeconds)) return false;
    const rawDomain = String(cookie.domain ?? '');
    const domain = normalizeDomain(rawDomain);
    if (!domain) return false;
    if (normalizedHost !== 'icas.jnu.edu.cn') {
      if (domain === 'icas.jnu.edu.cn') return false;
      if (/(?:^|_)(?:CASTGC|TGC)$/i.test(String(cookie.name ?? ''))) return false;
    }
    if (domain === normalizedHost) return true;
    return !exactHost && rawDomain.startsWith('.') && normalizedHost.endsWith(`.${domain}`);
  });
}

/**
 * Exchange an existing unified-auth (ICAS) session for a service ticket by
 * visiting the target *.jnu.edu.cn service URL directly and following its own
 * redirects through icas.jnu.edu.cn and back. Never manually wraps `?service=`
 * or submits credentials.
 */
export async function exchangeCasTicket(jar, serviceUrl, { fetchImpl = globalThis.fetch, maxRedirects = 15 } = {}) {
  if (!serviceUrl) {
    throw invalidArgument('serviceUrl is required for CAS ticket exchange.');
  }
  await paceRequest('cas', 300);

  const parsedTarget = new URL(serviceUrl);
  const targetHost = parsedTarget.host.toLowerCase();
  const targetHostname = parsedTarget.hostname.toLowerCase();
  const icasHost = new URL(ICAS_ORIGIN).host.toLowerCase();
  let currentUrl = parsedTarget.href;

  for (let hops = 0; hops <= maxRedirects; hops += 1) {
    const parsedUrl = new URL(currentUrl);
    const currentHost = parsedUrl.hostname.toLowerCase();
    if (!isJnuHost(currentHost)) {
      return { ok: false, reason: 'disallowed-redirect-host', host: currentHost, finalUrl: currentUrl };
    }

    const cookieHeader = jar.header(currentUrl);
    let response;
    try {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          ...(cookieHeader ? { Cookie: cookieHeader } : {})
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      throw new CliError('NETWORK_ERROR', `Failed to reach ${currentHost} during CAS ticket exchange.`, {
        hint: 'Check your network connection (some JNU services require the campus network).',
        cause: error
      });
    }

    jar.store(currentUrl, readSetCookies(response.headers));

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { ok: false, reason: 'missing-redirect-location', finalUrl: currentUrl };
      }
      const nextUrl = new URL(location, currentUrl);
      if (parsedTarget.protocol === 'https:' && nextUrl.protocol === 'http:' && nextUrl.hostname.toLowerCase() === targetHostname) {
        nextUrl.protocol = 'https:';
      }
      currentUrl = nextUrl.href;
      continue;
    }

    const landedHost = parsedUrl.host.toLowerCase();
    if (landedHost === icasHost || AUTH_HOST_PATTERN.test(currentHost)) {
      return { ok: false, reason: 'cas-login-required', finalUrl: currentUrl };
    }
    if (response.status >= 200 && response.status < 400 && landedHost === targetHost) {
      if (hops === 0 && !hasHostSession(jar.cookies, targetHostname, { exactHost: true })) {
        return { ok: false, reason: 'no-cas-redirect', host: landedHost, finalUrl: currentUrl };
      }
      return { ok: true, host: landedHost, finalUrl: currentUrl, hops };
    }
    if (response.status >= 200 && response.status < 400 && landedHost !== targetHost) {
      return { ok: false, reason: 'unexpected-host', host: landedHost, finalUrl: currentUrl };
    }
    return {
      ok: false,
      reason: `unexpected-status-${response.status}`,
      status: response.status,
      finalUrl: currentUrl
    };
  }

  return { ok: false, reason: 'too-many-redirects', finalUrl: currentUrl };
}

function normalizeDomain(domain) {
  return String(domain ?? '').replace(/^\./, '').toLowerCase();
}

function isExpired(cookie, nowSeconds) {
  return typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds;
}
