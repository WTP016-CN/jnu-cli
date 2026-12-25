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
  info: 'https://info.jnu.edu.cn/',
  fee: 'https://cw.jnu.edu.cn/fee/PayList.html',
  mynet: 'https://mynet.jnu.edu.cn',
  webvpn: 'https://webvpn.jnu.edu.cn/',
  notice: 'https://www.jnu.edu.cn/tz/list.psp',
  duty: 'https://webapi4.jnu.edu.cn/jqzb/',
  pysd: 'https://pysd.jnu.edu.cn/weoverview/overview/index.do'
});

export const SERVICE_NAMES = Object.freeze(Object.keys(SERVICE_TARGETS));

const CAS_COOKIE_NAME_PATTERN = /(?:^|[_-])(?:CASTGC|TGC|MOD_AUTH_CAS)(?:[_-]|$)|^iPlanetDirectoryPro$/i;
export const AUTH_HOST_PATTERN = /^(?:icas|auth\d*|cas)\.jnu\.edu\.cn$/i;
const DEFAULT_CAS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const LOGIN_TITLE_PATTERN =
  /<title\b[^>]*>[^<]*(?:统一身份认证|Central Authentication Service|\bCAS\b|用户登录|单点登录|身份认证)[^<]*<\/title>/i;
const LOGIN_FORM_ACTION_PATTERN =
  /<form\b[^>]*\baction\s*=\s*["']([^"']*(?:\/cas\/login|passport\/login|casLogin|amp-auth-adapter\/login|icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn)[^"']*)["']/i;
const PASSWORD_INPUT_PATTERN = /<input\b[^>]*\btype\s*=\s*["']?password["']?(?=[\s/>])/i;
const AUTH_LOGIN_PATH_PATTERN =
  /^\/(?:$|cas\/login\b|cas_auth\/public\/casLogin\b|authserver\/login\b|login\b|passport\/login\b|amp-auth-adapter\/login\b)|\/(?:cas\/login|casLogin|passport\/login|amp-auth-adapter\/login)\b/i;
const LOGOUT_PATH_PATTERN = /(?:^|\/)logout(?:\b|[/?#._-]|$)/i;
const INLINE_SCRIPT_PATTERN = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const JS_LOCATION_ASSIGN_PATTERN =
  /(?:^|[;{}\s])(?:(?:window|top|self|document)\.)?location(?:\.href)?\s*=\s*["']([^"'\r\n]+)["']/;
const JS_LOCATION_CALL_PATTERN =
  /(?:^|[;{}\s])(?:(?:window|top|self)\.)?location\.(?:replace|assign)\(\s*["']([^"'\r\n]+)["']\s*\)/;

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
    if (!cookie || isExpired(cookie, nowSeconds) || !hasNonEmptyValue(cookie.value)) return false;
    const domain = normalizeDomain(cookie.domain);
    const name = String(cookie.name ?? '').trim();
    if (!isJnuHost(domain) || !name) return false;
    if (AUTH_HOST_PATTERN.test(domain) || domain === 'jnu.edu.cn') {
      return CAS_COOKIE_NAME_PATTERN.test(name);
    }
    return false;
  });
}

export function hasHostSession(cookies = [], host, { exactHost = false } = {}) {
  const normalizedHost = normalizeDomain(host);
  if (!normalizedHost) return false;
  const nowSeconds = Date.now() / 1000;
  const targetIsAuthHost = AUTH_HOST_PATTERN.test(normalizedHost);
  return (cookies ?? []).some((cookie) => {
    if (!cookie || isExpired(cookie, nowSeconds) || !hasNonEmptyValue(cookie.value)) return false;
    const rawDomain = String(cookie.domain ?? '').trim();
    const domain = normalizeDomain(rawDomain);
    const name = String(cookie.name ?? '').trim();
    if (!domain || !name) return false;
    if (!targetIsAuthHost) {
      if (AUTH_HOST_PATTERN.test(domain)) return false;
      if (CAS_COOKIE_NAME_PATTERN.test(name)) return false;
    }
    if (domain === normalizedHost) return true;
    return !exactHost && rawDomain.startsWith('.') && normalizedHost.endsWith(`.${domain}`);
  });
}

export function isLoginPageHtml(html) {
  const text = String(html ?? '');
  if (!text) return false;
  if (LOGIN_TITLE_PATTERN.test(text)) return true;
  const formActionMatch = text.match(LOGIN_FORM_ACTION_PATTERN);
  if (formActionMatch && !LOGOUT_PATH_PATTERN.test(formActionMatch[1])) return true;
  if (PASSWORD_INPUT_PATTERN.test(text) && /<form\b/i.test(text)) return true;

  for (const rawMetaUrl of extractMetaRefreshUrls(text)) {
    if (isAuthLoginUrl(rawMetaUrl)) return true;
  }

  for (const rawJsUrl of extractInlineJsRedirectUrls(text)) {
    if (isAuthLoginUrl(rawJsUrl)) return true;
  }

  // Handle bare JS redirect snippets (without <script> wrapper) that do not define functions/handlers.
  if (!/<script\b/i.test(text)) {
    const stripped = stripJsComments(text).trim();
    if (
      stripped.length > 0
      && stripped.length <= 4000
      && !/\b(?:addEventListener|onclick|onchange|onsubmit)\b/i.test(stripped)
      && !/\bfunction\b|=>/.test(stripped)
    ) {
      const assignMatch = stripped.match(JS_LOCATION_ASSIGN_PATTERN);
      const callMatch = stripped.match(JS_LOCATION_CALL_PATTERN);
      if (isAuthLoginUrl(assignMatch?.[1] ?? callMatch?.[1])) return true;
    }
  }

  return false;
}

export function extractHtmlRedirect(html, currentUrl) {
  const text = String(html ?? '');
  if (!text || !currentUrl) return null;
  if (PASSWORD_INPUT_PATTERN.test(text)) return null;

  for (const rawMetaUrl of extractMetaRefreshUrls(text)) {
    const candidate = resolveSafeJnuRedirect(rawMetaUrl, currentUrl);
    if (candidate) return candidate;
  }

  for (const rawJsUrl of extractInlineJsRedirectUrls(text)) {
    const candidate = resolveSafeJnuRedirect(rawJsUrl, currentUrl);
    if (candidate) return candidate;
  }

  return null;
}

/**
 * Exchange an existing unified-auth (ICAS) session for a service ticket by
 * visiting the target *.jnu.edu.cn service URL directly (or following a
 * server-returned CAS redirect URL) through icas.jnu.edu.cn and back.
 * Never manually wraps `?service=` or submits credentials.
 */
export async function exchangeCasTicket(
  jar,
  serviceUrl,
  {
    fetchImpl = globalThis.fetch,
    maxRedirects = 15,
    clearTargetHostCookies = false,
    includeBody = false,
    targetHost = null
  } = {}
) {
  if (!serviceUrl) {
    throw invalidArgument('serviceUrl is required for CAS ticket exchange.');
  }
  await paceRequest('cas', 300);

  const parsedTarget = new URL(serviceUrl);
  let expectedHost = parsedTarget.host.toLowerCase();
  let expectedHostname = parsedTarget.hostname.toLowerCase();
  let upgradeToHttps = parsedTarget.protocol === 'https:';
  if (targetHost) {
    const rawTargetHost = String(targetHost).trim();
    if (rawTargetHost.includes('://')) {
      const overrideUrl = new URL(rawTargetHost);
      expectedHost = overrideUrl.host.toLowerCase();
      expectedHostname = overrideUrl.hostname.toLowerCase();
      upgradeToHttps = upgradeToHttps || overrideUrl.protocol === 'https:';
    } else {
      expectedHost = rawTargetHost.toLowerCase();
      expectedHostname = expectedHost.split(':')[0];
      upgradeToHttps = true;
    }
  }

  const icasHost = new URL(ICAS_ORIGIN).host.toLowerCase();

  let snapshot = null;
  if (
    clearTargetHostCookies
    && typeof jar?.snapshot === 'function'
    && typeof jar?.deleteHostCookies === 'function'
  ) {
    snapshot = jar.snapshot();
    jar.deleteHostCookies(expectedHostname, { exactHost: true });
  }

  let visitedAuthHost = AUTH_HOST_PATTERN.test(parsedTarget.hostname.toLowerCase());
  const redirectUrls = [];
  const hopTrace = [];
  let currentUrl = parsedTarget.href;
  let referer = null;

  const fail = (result) => {
    if (snapshot && typeof jar?.restore === 'function') {
      jar.restore(snapshot);
    }
    return { ...result, hopTrace };
  };

  for (let hops = 0; hops <= maxRedirects; hops += 1) {
    const parsedUrl = new URL(currentUrl);
    const currentHost = parsedUrl.hostname.toLowerCase();
    hopTrace.push(`${currentHost}${parsedUrl.pathname.replace(/;[^/]*/g, '')}`);
    if (!isJnuHost(currentHost)) {
      return fail({ ok: false, reason: 'disallowed-redirect-host', host: currentHost, finalUrl: currentUrl });
    }
    if (AUTH_HOST_PATTERN.test(currentHost)) {
      visitedAuthHost = true;
    }

    const cookieHeader = jar.header(currentUrl);
    let response;
    try {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'User-Agent': DEFAULT_CAS_USER_AGENT,
          ...(referer ? { Referer: referer } : {}),
          ...(cookieHeader ? { Cookie: cookieHeader } : {})
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      if (snapshot && typeof jar?.restore === 'function') {
        jar.restore(snapshot);
      }
      throw new CliError('NETWORK_ERROR', `Failed to reach ${currentHost} during CAS ticket exchange.`, {
        hint: 'Check your network connection (some JNU services require the campus network).',
        cause: error
      });
    }

    jar.store(currentUrl, readSetCookies(response.headers));

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return fail({ ok: false, reason: 'missing-redirect-location', finalUrl: currentUrl });
      }
      const nextUrl = new URL(location, currentUrl);
      if (upgradeToHttps && nextUrl.protocol === 'http:' && isJnuHost(nextUrl.hostname)) {
        nextUrl.protocol = 'https:';
      }
      redirectUrls.push(nextUrl.href);
      referer = currentUrl;
      currentUrl = nextUrl.href;
      continue;
    }

    if (response.status >= 200 && response.status < 300) {
      const contentType = response.headers.get('content-type') ?? '';
      const isHtmlLike = !contentType || /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType);
      const bodyText = (isHtmlLike || includeBody) ? await response.text().catch(() => '') : '';

      if (isHtmlLike) {
        const htmlRedirect = extractHtmlRedirect(bodyText, currentUrl);
        if (htmlRedirect) {
          const nextUrl = new URL(htmlRedirect, currentUrl);
          if (upgradeToHttps && nextUrl.protocol === 'http:' && isJnuHost(nextUrl.hostname)) {
            nextUrl.protocol = 'https:';
          }
          if (nextUrl.href !== currentUrl) {
            redirectUrls.push(nextUrl.href);
            referer = currentUrl;
            currentUrl = nextUrl.href;
            continue;
          }
        }
      }

      const landedHost = parsedUrl.host.toLowerCase();
      if (landedHost === icasHost || AUTH_HOST_PATTERN.test(currentHost)) {
        return fail({ ok: false, reason: 'cas-login-required', finalUrl: currentUrl });
      }
      if (landedHost === expectedHost) {
        if (isHtmlLike && isLoginPageHtml(bodyText)) {
          return fail({ ok: false, reason: 'cas-login-required', finalUrl: currentUrl });
        }
        if (!visitedAuthHost) {
          return fail({ ok: false, reason: 'no-cas-redirect', host: landedHost, finalUrl: currentUrl });
        }
        return {
          ok: true,
          host: landedHost,
          finalUrl: currentUrl,
          hops,
          visitedAuthHost,
          redirectUrls,
          hopTrace,
          ...(includeBody ? { finalHtml: bodyText } : {})
        };
      }
      return fail({ ok: false, reason: 'unexpected-host', host: landedHost, finalUrl: currentUrl });
    }

    return fail({
      ok: false,
      reason: `unexpected-status-${response.status}`,
      status: response.status,
      finalUrl: currentUrl
    });
  }

  return fail({ ok: false, reason: 'too-many-redirects', finalUrl: currentUrl });
}

function extractMetaRefreshUrls(html) {
  const urls = [];
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    if (!/\bhttp-equiv\s*=\s*["']?refresh["']?/i.test(tag)) continue;
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '';
    const urlMatch = content.match(/;\s*url\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    const raw = urlMatch?.[1] ?? urlMatch?.[2] ?? urlMatch?.[3];
    if (raw) urls.push(raw);
  }
  return urls;
}

function extractInlineJsRedirectUrls(html) {
  const urls = [];
  INLINE_SCRIPT_PATTERN.lastIndex = 0;
  let match;
  while ((match = INLINE_SCRIPT_PATTERN.exec(html)) !== null) {
    const rawScript = match[1] ?? '';
    const stripped = stripJsComments(rawScript).trim();
    if (!stripped || stripped.length > 4000) continue;
    if (/\b(?:addEventListener|onclick|onchange|onsubmit)\b/i.test(stripped)) continue;
    if (/\bfunction\b|=>/.test(stripped)) continue;

    const assignMatch = stripped.match(JS_LOCATION_ASSIGN_PATTERN);
    const callMatch = stripped.match(JS_LOCATION_CALL_PATTERN);
    const raw = assignMatch?.[1] ?? callMatch?.[1];
    if (raw) urls.push(raw);
  }
  return urls;
}

function isAuthLoginUrl(rawTarget) {
  if (!rawTarget) return false;
  const decoded = decodeHtmlEntities(String(rawTarget).trim());
  if (!decoded) return false;
  try {
    const resolved = new URL(decoded, 'https://jnu.edu.cn');
    if (!['http:', 'https:'].includes(resolved.protocol)) return false;
    const host = resolved.hostname.toLowerCase();
    const pathname = resolved.pathname;
    if (LOGOUT_PATH_PATTERN.test(pathname)) return false;
    if (AUTH_HOST_PATTERN.test(host)) {
      return AUTH_LOGIN_PATH_PATTERN.test(pathname);
    }
    if (isJnuHost(host)) {
      return /\/(?:amp-auth-adapter\/login|passport\/login|cas\/login)\b/i.test(pathname);
    }
    return false;
  } catch {
    return false;
  }
}

function resolveSafeJnuRedirect(rawTarget, currentUrl) {
  if (!rawTarget) return null;
  const decoded = decodeHtmlEntities(String(rawTarget).trim());
  if (!decoded || decoded.startsWith('#') || /^(?:javascript|data|mailto):/i.test(decoded)) {
    return null;
  }
  try {
    const resolved = new URL(decoded, currentUrl);
    if (!['http:', 'https:'].includes(resolved.protocol)) return null;
    if (!isJnuHost(resolved.hostname)) return null;
    if (LOGOUT_PATH_PATTERN.test(resolved.pathname)) return null;
    if (resolved.href === new URL(currentUrl).href) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function stripJsComments(source) {
  return String(source)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\r\n]*/g, '$1');
}

function normalizeDomain(domain) {
  return String(domain ?? '').trim().replace(/^\./, '').toLowerCase();
}

function hasNonEmptyValue(value) {
  const text = String(value ?? '').trim();
  return Boolean(text && text !== '""' && text !== "''");
}

function isExpired(cookie, nowSeconds) {
  return typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds;
}
