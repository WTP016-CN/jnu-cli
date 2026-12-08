import { exchangeCasTicket, hasCasSession, hasHostSession } from './cas.js';
import { CookieJar, readSetCookies } from './cookies.js';
import { CliError } from './errors.js';
import { paceRequest } from './rate-limit.js';
import { loadState, saveState } from './state.js';

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) jnu-cli/0.3';
const AUTH_HTML_PATTERN = /icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn|统一身份认证|passport\/login/i;

/**
 * Run an operation against a *.jnu.edu.cn HTTP service using the saved
 * CookieJar, automatically performing direct-URL ICAS ticket exchange when
 * only CASTGC is present or when a 302/401/login-page occurs once.
 */
export async function withServiceSession(
  {
    host,
    entryUrl,
    paceKey,
    paceMs = 350,
    loginHint,
    exactHostCookie = true,
    afterCasExchange,
    emptyBodyMeansAuthExpired = false,
    state,
    fetchImpl,
    persist = true
  },
  fn
) {
  const sessionState = state ?? await loadState();
  if (!sessionState?.cookies?.length) {
    throw new CliError('LOGIN_REQUIRED', `No saved JNU session was found for ${host}.`, {
      hint: loginHint
    });
  }

  const jar = new CookieJar(sessionState.cookies);
  const activeFetch = fetchImpl ?? globalThis.fetch;
  const defaultOrigin = new URL(entryUrl).origin;
  let casExchanged = false;

  async function requestJson(method, urlOrPath, { baseUrl, referer, origin, form, body, headers = {} } = {}) {
    const targetUrl = /^https?:\/\//i.test(urlOrPath)
      ? new URL(urlOrPath).href
      : new URL(urlOrPath, baseUrl ?? defaultOrigin).href;
    const pathname = new URL(targetUrl).pathname;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const reqHeaders = {
        Accept: 'application/json, text/plain, */*',
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': DEFAULT_USER_AGENT,
        ...(referer ? { Referer: referer } : {}),
        ...(origin ? { Origin: origin } : {}),
        ...headers
      };
      const cookieHeader = jar.header(targetUrl);
      if (cookieHeader) {
        reqHeaders.Cookie = cookieHeader;
      }

      let payloadBody;
      if (form !== undefined) {
        reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(form)) {
          if (value !== undefined && value !== null) {
            params.append(key, String(value));
          }
        }
        payloadBody = params.toString();
      } else if (body !== undefined) {
        reqHeaders['Content-Type'] = 'application/json;charset=UTF-8';
        payloadBody = JSON.stringify(body);
      }

      let response;
      try {
        await paceRequest(paceKey, paceMs);
        response = await activeFetch(targetUrl, {
          method,
          headers: reqHeaders,
          body: payloadBody,
          redirect: 'manual',
          signal: AbortSignal.timeout(Number(process.env.JNU_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
        });
      } catch (cause) {
        throw new CliError('NETWORK_ERROR', `Request to ${host}${pathname} failed: ${cause?.message ?? cause}`, {
          hint: `Check network access to ${host} (campus network or JNU VPN may be required), then retry once.`,
          cause
        });
      }

      jar.store(targetUrl, readSetCookies(response.headers));

      if (response.status === 429) {
        throw new CliError('RATE_LIMITED', `${host} rate-limited this client (HTTP 429).`, {
          hint: 'Stop and wait several minutes before retrying. Do not loop.'
        });
      }

      if (response.status === 401 || (response.status >= 300 && response.status < 400)) {
        if (attempt === 0) {
          const exchange = await tryCasExchange();
          if (exchange.ok) continue;
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: {
              status: response.status,
              ...(exchange.attempted ? { reason: exchange.reason } : {})
            }
          });
        }
        throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
          hint: loginHint,
          details: { status: response.status }
        });
      }

      if (response.status === 403) {
        throw new CliError('PERMISSION_DENIED', `${host} returned HTTP 403 for ${pathname}.`, {
          hint: `Confirm this account can open ${entryUrl} in the web UI.`
        });
      }

      if (response.status < 200 || response.status >= 300) {
        throw new CliError('UPSTREAM_ERROR', `${host} returned HTTP ${response.status} for ${pathname}.`, {
          hint: 'The school system may be busy or under maintenance. Retry later, once.',
          details: { status: response.status }
        });
      }

      const text = await response.text().catch(() => '');
      try {
        return JSON.parse(text);
      } catch {
        if (AUTH_HTML_PATTERN.test(text)) {
          if (attempt === 0) {
            const exchange = await tryCasExchange();
            if (exchange.ok) continue;
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page.`, {
            hint: loginHint
          });
        }
        if (emptyBodyMeansAuthExpired && text.trim() === '') {
          if (attempt === 0) {
            const exchange = await tryCasExchange();
            if (exchange.ok) continue;
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
            hint: loginHint,
            details: { status: response.status }
          });
        }
        throw new CliError('UPSTREAM_CHANGED', `${host} returned non-JSON content for ${pathname} (HTTP ${response.status}).`, {
          hint: `The ${host} API response shape may have changed, or the service session is not active. Re-run with \`--raw\`, or capture traffic with \`jnu-cli dev capture\`, then update the parser.`,
          details: {
            status: response.status,
            snippet: text.slice(0, 200)
          }
        });
      }
    }

    throw new CliError('LOGIN_REQUIRED', `${host} session expired.`, { hint: loginHint });
  }

  async function tryCasExchange() {
    if (casExchanged || !hasCasSession(jar.cookies)) {
      return { attempted: false, ok: false, reason: 'no-cas-session' };
    }
    casExchanged = true;
    const result = await exchangeCasTicket(jar, entryUrl, { fetchImpl: activeFetch });
    if (result.ok && typeof afterCasExchange === 'function') {
      await afterCasExchange({ jar, requestJson, exchange: result });
    }
    return { attempted: true, ...result };
  }

  if (!hasHostSession(jar.cookies, host, { exactHost: exactHostCookie })) {
    if (hasCasSession(jar.cookies)) {
      const exchange = await tryCasExchange();
      if (!exchange.ok) {
        throw new CliError('LOGIN_REQUIRED', `Failed to establish ${host} session via unified authentication.`, {
          hint: loginHint,
          details: { reason: exchange.reason }
        });
      }
    } else {
      throw new CliError('LOGIN_REQUIRED', `No saved JNU session was found for ${host}.`, {
        hint: loginHint
      });
    }
  }

  try {
    return await fn({ jar, requestJson });
  } finally {
    if (persist && jar.dirty && state === undefined) {
      await saveState({
        ...sessionState,
        cookies: jar.toJSON()
      }).catch(() => {});
    }
  }
}
