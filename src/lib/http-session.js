import { silentBrowserSso } from './browser-sso.js';
import {
  AUTH_HOST_PATTERN,
  exchangeCasTicket,
  extractHtmlRedirect,
  hasCasSession,
  hasHostSession,
  isLoginPageHtml
} from './cas.js';
import { CookieJar, readSetCookies } from './cookies.js';
import { CliError } from './errors.js';
import { paceRequest } from './rate-limit.js';
import { loadState, saveState } from './state.js';

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) jnu-cli/0.3';
const AUTH_HTML_PATTERN = /icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn|统一身份认证|passport\/login/i;

function isAuthHtmlPage(html, currentUrl) {
  if (isLoginPageHtml(html)) return true;
  const redirect = extractHtmlRedirect(html, currentUrl);
  if (!redirect) return false;
  try {
    const next = new URL(redirect, currentUrl);
    return AUTH_HOST_PATTERN.test(next.hostname) || /\/cas(?:\/|$)|passport\/login/i.test(next.pathname);
  } catch {
    return false;
  }
}

/**
 * Run an operation against a *.jnu.edu.cn HTTP service using the saved
 * CookieJar, automatically performing direct-URL ICAS ticket exchange (and
 * optional one-shot silent headless SSO fallback for JS/SPA services) when
 * only CASTGC is present or when a 302/401/login-page/auth-expired JSON occurs.
 */
export async function withServiceSession(
  {
    host,
    entryUrl,
    service = null,
    paceKey,
    paceMs = 350,
    loginHint,
    exactHostCookie = true,
    afterCasExchange,
    emptyBodyMeansAuthExpired = false,
    isAuthExpiredJson = null,
    state,
    fetchImpl,
    browserSsoImpl,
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

  const workingState = { ...sessionState };
  let stateDirty = false;
  const jar = new CookieJar(sessionState.cookies);
  const activeFetch = fetchImpl ?? globalThis.fetch;
  const activeBrowserSso = browserSsoImpl !== undefined
    ? browserSsoImpl
    : (fetchImpl === undefined && process.env.JNU_BACKEND !== 'mock' && service ? silentBrowserSso : null);
  const defaultOrigin = new URL(entryUrl).origin;
  let casExchanged = false;
  let browserSsoAttempted = false;

  function updateState(patch) {
    if (!patch || typeof patch !== 'object') return workingState;
    Object.assign(workingState, patch);
    stateDirty = true;
    return workingState;
  }

  async function requestJson(
    method,
    urlOrPath,
    { baseUrl, referer, origin, form, body, headers = {}, retryOnCas = true, includeMeta = false } = {}
  ) {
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
        ...resolveHeaders(headers, { attempt, state: workingState })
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
          hint: `Check network access to ${host} (campus network access may be required), then retry once.`,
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
        if (attempt === 0 && retryOnCas) {
          const exchange = await tryCasExchange();
          if (exchange.ok) continue;
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange, { status: response.status })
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
      let parsed;
      let jsonOk = false;
      try {
        parsed = JSON.parse(text);
        jsonOk = true;
      } catch {
        jsonOk = false;
      }

      if (jsonOk) {
        if (
          attempt === 0
          && retryOnCas
          && typeof isAuthExpiredJson === 'function'
          && isAuthExpiredJson(parsed, { pathname, status: response.status })
        ) {
          const exchange = await tryCasExchange();
          if (exchange.ok) continue;
        }
        return includeMeta
          ? {
              data: parsed,
              headers: normalizeResponseHeaders(response.headers),
              status: response.status
            }
          : parsed;
      }

      if (AUTH_HTML_PATTERN.test(text) || isAuthHtmlPage(text, targetUrl)) {
        let exchange = null;
        if (attempt === 0 && retryOnCas) {
          exchange = await tryCasExchange();
          if (exchange.ok) continue;
        }
        const details = formatExchangeFailureDetails(exchange);
        throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page.`, {
          hint: loginHint,
          ...(Object.keys(details).length > 0 ? { details } : {})
        });
      }
      if (emptyBodyMeansAuthExpired && text.trim() === '') {
        let exchange = null;
        if (attempt === 0 && retryOnCas) {
          exchange = await tryCasExchange();
          if (exchange.ok) continue;
        }
        throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
          hint: loginHint,
          details: formatExchangeFailureDetails(exchange, { status: response.status })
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

    throw new CliError('LOGIN_REQUIRED', `${host} session expired.`, { hint: loginHint });
  }

  async function requestHtml(urlOrPath, { baseUrl, referer, headers = {}, maxRedirects = 6, retryOnCas = true } = {}) {
    const initialUrl = /^https?:\/\//i.test(urlOrPath)
      ? new URL(urlOrPath).href
      : new URL(urlOrPath, baseUrl ?? defaultOrigin).href;
    const expectedHost = new URL(defaultOrigin).hostname.toLowerCase();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let currentUrl = initialUrl;
      let retryWithCas = false;

      for (let hops = 0; hops <= maxRedirects; hops += 1) {
        const parsedUrl = new URL(currentUrl);
        const pathname = parsedUrl.pathname;
        const reqHeaders = {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'User-Agent': DEFAULT_USER_AGENT,
          ...(referer ? { Referer: referer } : {}),
          ...resolveHeaders(headers, { attempt, state: workingState })
        };
        const cookieHeader = jar.header(currentUrl);
        if (cookieHeader) {
          reqHeaders.Cookie = cookieHeader;
        }

        let response;
        try {
          await paceRequest(paceKey, paceMs);
          response = await activeFetch(currentUrl, {
            method: 'GET',
            headers: reqHeaders,
            redirect: 'manual',
            signal: AbortSignal.timeout(Number(process.env.JNU_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
          });
        } catch (cause) {
          throw new CliError('NETWORK_ERROR', `Request to ${host}${pathname} failed: ${cause?.message ?? cause}`, {
            hint: `Check network access to ${host} (campus network access may be required), then retry once.`,
            cause
          });
        }

        jar.store(currentUrl, readSetCookies(response.headers));

        if (response.status === 429) {
          throw new CliError('RATE_LIMITED', `${host} rate-limited this client (HTTP 429).`, {
            hint: 'Stop and wait several minutes before retrying. Do not loop.'
          });
        }

        if (response.status === 401) {
          let exchange = null;
          if (attempt === 0 && retryOnCas) {
            exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange, { status: response.status })
          });
        }

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) {
            throw new CliError('UPSTREAM_CHANGED', `${host} returned HTTP ${response.status} without a Location header.`, {
              hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
            });
          }
          const nextUrl = new URL(location, currentUrl);
          const nextHost = nextUrl.hostname.toLowerCase();
          if (AUTH_HOST_PATTERN.test(nextHost)) {
            if (attempt === 0 && retryOnCas) {
              const exchange = await tryCasExchange();
              if (exchange.ok) {
                retryWithCas = true;
                break;
              }
              throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
                hint: loginHint,
                details: formatExchangeFailureDetails(exchange, { status: response.status })
              });
            }
            throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
              hint: loginHint,
              details: { status: response.status }
            });
          }
          if (nextHost !== expectedHost) {
            throw new CliError('UPSTREAM_CHANGED', `${host} redirected unexpectedly to ${nextHost}.`, {
              hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
            });
          }
          if (parsedUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
            nextUrl.protocol = 'https:';
          }
          currentUrl = nextUrl.href;
          continue;
        }

        if (response.status === 403) {
          throw new CliError('PERMISSION_DENIED', `${host} returned HTTP 403 for ${pathname}.`, {
            hint: `Confirm this account can open ${entryUrl} in the web UI.`
          });
        }

        if (response.status < 200 || response.status >= 300) {
          throw new CliError('UPSTREAM_ERROR', `${host} returned HTTP ${response.status} for ${pathname}.`, {
            hint: 'The school system may be busy or the requested page does not exist.',
            details: { status: response.status }
          });
        }

        const html = await response.text().catch(() => '');
        if (isAuthHtmlPage(html, currentUrl)) {
          let exchange = null;
          if (attempt === 0 && retryOnCas) {
            exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          const details = formatExchangeFailureDetails(exchange);
          throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page.`, {
            hint: loginHint,
            ...(Object.keys(details).length > 0 ? { details } : {})
          });
        }
        if (emptyBodyMeansAuthExpired && html.trim() === '') {
          let exchange = null;
          if (attempt === 0 && retryOnCas) {
            exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange, { status: response.status })
          });
        }
        return { html, url: currentUrl, status: response.status };
      }

      if (retryWithCas) continue;
      throw new CliError('UPSTREAM_CHANGED', `${host} exceeded redirect limit for ${initialUrl}.`, {
        hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
      });
    }

    throw new CliError('LOGIN_REQUIRED', `${host} session expired.`, { hint: loginHint });
  }

  async function requestBinary(
    urlOrPath,
    { baseUrl, referer, headers = {}, maxRedirects = 6, maxBytes = 50 * 1024 * 1024, retryOnCas = true } = {}
  ) {
    const initialUrl = /^https?:\/\//i.test(urlOrPath)
      ? new URL(urlOrPath).href
      : new URL(urlOrPath, baseUrl ?? defaultOrigin).href;
    const expectedHost = new URL(defaultOrigin).hostname.toLowerCase();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let currentUrl = initialUrl;
      let retryWithCas = false;

      for (let hops = 0; hops <= maxRedirects; hops += 1) {
        const parsedUrl = new URL(currentUrl);
        const pathname = parsedUrl.pathname;
        const reqHeaders = {
          Accept: '*/*',
          'User-Agent': DEFAULT_USER_AGENT,
          ...(referer ? { Referer: referer } : {}),
          ...resolveHeaders(headers, { attempt, state: workingState })
        };
        const cookieHeader = jar.header(currentUrl);
        if (cookieHeader) {
          reqHeaders.Cookie = cookieHeader;
        }

        let response;
        try {
          await paceRequest(paceKey, paceMs);
          response = await activeFetch(currentUrl, {
            method: 'GET',
            headers: reqHeaders,
            redirect: 'manual',
            signal: AbortSignal.timeout(Number(process.env.JNU_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
          });
        } catch (cause) {
          throw new CliError('NETWORK_ERROR', `Request to ${host}${pathname} failed: ${cause?.message ?? cause}`, {
            hint: `Check network access to ${host} (campus network access may be required), then retry once.`,
            cause
          });
        }

        jar.store(currentUrl, readSetCookies(response.headers));

        if (response.status === 429) {
          throw new CliError('RATE_LIMITED', `${host} rate-limited this client (HTTP 429).`, {
            hint: 'Stop and wait several minutes before retrying. Do not loop.'
          });
        }

        if (response.status === 401) {
          let exchange = null;
          if (attempt === 0 && retryOnCas) {
            exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange, { status: response.status })
          });
        }

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) {
            throw new CliError('UPSTREAM_CHANGED', `${host} returned HTTP ${response.status} without a Location header.`, {
              hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
            });
          }
          const nextUrl = new URL(location, currentUrl);
          const nextHost = nextUrl.hostname.toLowerCase();
          if (AUTH_HOST_PATTERN.test(nextHost)) {
            if (attempt === 0 && retryOnCas) {
              const exchange = await tryCasExchange();
              if (exchange.ok) {
                retryWithCas = true;
                break;
              }
              throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
                hint: loginHint,
                details: formatExchangeFailureDetails(exchange, { status: response.status })
              });
            }
            throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
              hint: loginHint,
              details: { status: response.status }
            });
          }
          if (nextHost !== expectedHost) {
            throw new CliError('UPSTREAM_CHANGED', `${host} redirected unexpectedly to ${nextHost}.`, {
              hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
            });
          }
          if (parsedUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
            nextUrl.protocol = 'https:';
          }
          currentUrl = nextUrl.href;
          continue;
        }

        if (response.status === 403) {
          throw new CliError('PERMISSION_DENIED', `${host} returned HTTP 403 for ${pathname}.`, {
            hint: `Confirm this account can open ${entryUrl} in the web UI.`
          });
        }

        if (response.status < 200 || response.status >= 300) {
          throw new CliError('UPSTREAM_ERROR', `${host} returned HTTP ${response.status} for ${pathname}.`, {
            hint: 'The school system may be busy or the requested file does not exist.',
            details: { status: response.status }
          });
        }

        const contentLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          throw new CliError('UPSTREAM_ERROR', `File at ${host}${pathname} exceeds maximum download size (${maxBytes} bytes).`, {
            details: { contentLength, maxBytes }
          });
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > maxBytes) {
          throw new CliError('UPSTREAM_ERROR', `File at ${host}${pathname} exceeds maximum download size (${maxBytes} bytes).`, {
            details: { bytes: buffer.length, maxBytes }
          });
        }

        const contentType = response.headers.get('content-type') ?? '';
        const isHtml = /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType);
        if (isHtml) {
          const snippet = buffer.subarray(0, 8192).toString('utf8');
          if (isAuthHtmlPage(snippet, currentUrl)) {
            let exchange = null;
            if (attempt === 0 && retryOnCas) {
              exchange = await tryCasExchange();
              if (exchange.ok) {
                retryWithCas = true;
                break;
              }
            }
            const details = formatExchangeFailureDetails(exchange);
            throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page instead of the file.`, {
              hint: loginHint,
              ...(Object.keys(details).length > 0 ? { details } : {})
            });
          }
        }

        if (emptyBodyMeansAuthExpired && buffer.length === 0) {
          let exchange = null;
          if (attempt === 0 && retryOnCas) {
            exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange, { status: response.status })
          });
        }

        const contentDisposition = response.headers.get('content-disposition') ?? '';
        return {
          buffer,
          url: currentUrl,
          status: response.status,
          contentType: contentType ? contentType.split(';')[0].trim() : null,
          fileName: parseContentDispositionFilename(contentDisposition)
        };
      }

      if (retryWithCas) continue;
      throw new CliError('UPSTREAM_CHANGED', `${host} exceeded redirect limit for ${initialUrl}.`, {
        hint: `Capture current traffic for ${host} with \`jnu-cli dev capture\`.`
      });
    }

    throw new CliError('LOGIN_REQUIRED', `${host} session expired.`, { hint: loginHint });
  }

  function restoreWorkingState(snapshot, prevDirty) {
    for (const key of Object.keys(workingState)) {
      if (!Object.hasOwn(snapshot, key)) delete workingState[key];
    }
    Object.assign(workingState, snapshot);
    stateDirty = prevDirty;
  }

  async function tryBrowserSsoFallback() {
    if (browserSsoAttempted) {
      return { attempted: false, ok: false, reason: 'already-exchanged' };
    }
    if (!activeBrowserSso || !service) {
      return { attempted: false, ok: false, reason: 'browser-sso-unavailable' };
    }
    if (!hasCasSession(jar.cookies)) {
      return { attempted: false, ok: false, reason: 'no-cas-session' };
    }
    browserSsoAttempted = true;
    const beforeBrowserSnapshot = jar.snapshot();
    const beforeStateSnapshot = { ...workingState };
    const beforeStateDirty = stateDirty;
    const sso = await activeBrowserSso({
      service,
      state: { ...workingState, cookies: jar.toJSON() },
      persist: false
    });
    if (!sso?.ok) {
      return {
        attempted: true,
        ok: false,
        reason: sso?.reason ?? 'browser-sso-failed',
        ...(sso?.finalHost ? { finalHost: sso.finalHost, browserFinalHost: sso.finalHost } : {}),
        ...(sso?.finalPath ? { finalPath: sso.finalPath, browserFinalPath: sso.finalPath } : {}),
        ...(Array.isArray(sso?.cookieNames) ? { browserCookieNames: sso.cookieNames } : {}),
        ...(Array.isArray(sso?.storageKeys) ? { browserStorageKeys: sso.storageKeys } : {}),
        ...(Array.isArray(sso?.observedPaths) ? { browserObservedPaths: sso.observedPaths } : {}),
        viaBrowser: true
      };
    }
    if (Array.isArray(sso.cookies)) {
      jar.replaceCookies(sso.cookies);
    }
    if (sso.jwxk && typeof sso.jwxk === 'object') {
      updateState({ jwxk: sso.jwxk });
    }
    const result = { attempted: true, ...sso, ok: true, viaBrowser: true };
    if (typeof afterCasExchange === 'function') {
      try {
        await afterCasExchange({
          jar,
          requestJson,
          requestHtml,
          requestBinary,
          state: workingState,
          updateState,
          exchange: result,
          viaBrowser: true
        });
      } catch (error) {
        jar.restore(beforeBrowserSnapshot);
        restoreWorkingState(beforeStateSnapshot, beforeStateDirty);
        throw error;
      }
    }
    return result;
  }

  async function tryCasExchange({ preferBrowser = false } = {}) {
    if (!hasCasSession(jar.cookies)) {
      return { attempted: false, ok: false, reason: 'no-cas-session' };
    }

    if (preferBrowser) {
      return tryBrowserSsoFallback();
    }

    let httpResult = null;
    if (!casExchanged) {
      casExchanged = true;
      const beforeHttpSnapshot = jar.snapshot();
      const beforeStateSnapshot = { ...workingState };
      const beforeStateDirty = stateDirty;
      httpResult = await exchangeCasTicket(jar, entryUrl, {
        fetchImpl: activeFetch,
        clearTargetHostCookies: true,
        includeBody: true
      });
      if (httpResult.ok) {
        if (typeof afterCasExchange === 'function') {
          try {
            await afterCasExchange({
              jar,
              requestJson,
              requestHtml,
              requestBinary,
              state: workingState,
              updateState,
              exchange: httpResult,
              viaBrowser: false
            });
            return { attempted: true, ...httpResult, viaBrowser: false };
          } catch (error) {
            jar.restore(beforeHttpSnapshot);
            restoreWorkingState(beforeStateSnapshot, beforeStateDirty);
            if (
              error instanceof CliError
              && error.code === 'LOGIN_REQUIRED'
              && !browserSsoAttempted
              && activeBrowserSso
              && service
            ) {
              const fallback = await tryBrowserSsoFallback();
              if (fallback.ok) return fallback;
              const mergedDetails = formatExchangeFailureDetails(
                {
                  attempted: true,
                  reason: fallback.reason,
                  httpReason: 'after-cas-exchange-failed',
                  ...(Array.isArray(httpResult.hopTrace) ? { httpTrace: httpResult.hopTrace } : {}),
                  ...(fallback.browserFinalHost ? { browserFinalHost: fallback.browserFinalHost } : {}),
                  ...(fallback.browserFinalPath ? { browserFinalPath: fallback.browserFinalPath } : {}),
                  ...(Array.isArray(fallback.browserCookieNames) ? { browserCookieNames: fallback.browserCookieNames } : {}),
                  ...(Array.isArray(fallback.browserStorageKeys) ? { browserStorageKeys: fallback.browserStorageKeys } : {}),
                  ...(Array.isArray(fallback.browserObservedPaths) ? { browserObservedPaths: fallback.browserObservedPaths } : {})
                },
                error.details && typeof error.details === 'object' ? error.details : {}
              );
              error.details = mergedDetails;
            }
            throw error;
          }
        }
        return { attempted: true, ...httpResult, viaBrowser: false };
      }
    }

    if (!browserSsoAttempted && activeBrowserSso && service) {
      const fallback = await tryBrowserSsoFallback();
      if (fallback.ok) return fallback;
      if (httpResult) {
        return {
          attempted: true,
          ...httpResult,
          reason: fallback.reason ?? httpResult.reason,
          httpReason: httpResult.reason,
          ...(httpResult.status !== undefined ? { httpStatus: httpResult.status } : {}),
          ...(Array.isArray(httpResult.hopTrace) ? { httpTrace: httpResult.hopTrace } : {}),
          ...(fallback.browserFinalHost ? { browserFinalHost: fallback.browserFinalHost } : {}),
          ...(fallback.browserFinalPath ? { browserFinalPath: fallback.browserFinalPath } : {}),
          ...(Array.isArray(fallback.browserCookieNames) ? { browserCookieNames: fallback.browserCookieNames } : {}),
          ...(Array.isArray(fallback.browserStorageKeys) ? { browserStorageKeys: fallback.browserStorageKeys } : {}),
          ...(Array.isArray(fallback.browserObservedPaths) ? { browserObservedPaths: fallback.browserObservedPaths } : {}),
          browserSsoReason: fallback.reason
        };
      }
      return fallback;
    }

    if (httpResult) {
      return {
        attempted: true,
        ...httpResult,
        httpReason: httpResult.reason,
        ...(httpResult.status !== undefined ? { httpStatus: httpResult.status } : {}),
        ...(Array.isArray(httpResult.hopTrace) ? { httpTrace: httpResult.hopTrace } : {})
      };
    }
    return { attempted: false, ok: false, reason: 'already-exchanged' };
  }

  try {
    if (!hasHostSession(jar.cookies, host, { exactHost: exactHostCookie })) {
      if (hasCasSession(jar.cookies)) {
        const exchange = await tryCasExchange();
        if (!exchange.ok) {
          throw new CliError('LOGIN_REQUIRED', `Failed to establish ${host} session via unified authentication.`, {
            hint: loginHint,
            details: formatExchangeFailureDetails(exchange)
          });
        }
      } else {
        throw new CliError('LOGIN_REQUIRED', `No saved JNU session was found for ${host}.`, {
          hint: loginHint
        });
      }
    }

    return await fn({
      jar,
      requestJson,
      requestHtml,
      requestBinary,
      state: workingState,
      updateState,
      exchangeCas: tryCasExchange
    });
  } finally {
    if (persist && (jar.dirty || stateDirty) && state === undefined) {
      await saveState({
        ...workingState,
        cookies: jar.toJSON()
      }).catch(() => {});
    }
  }
}

function sanitizeDiagnosticPath(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const stripped = text.split(/[?#]/)[0].replace(/;[^/]*/g, '');
  return stripped || null;
}

function sanitizeNameList(values) {
  if (!Array.isArray(values)) return [];
  const out = [];
  for (const item of values) {
    const name = String(item ?? '').split(/[=\r\n]/)[0].trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function formatExchangeFailureDetails(exchange, extra = {}) {
  const details = { ...extra };
  if (!exchange || typeof exchange !== 'object') return details;
  if (exchange.attempted && exchange.reason) details.reason = exchange.reason;
  if (exchange.httpReason) details.httpReason = exchange.httpReason;
  if (exchange.httpStatus !== undefined) details.httpStatus = exchange.httpStatus;
  if (Array.isArray(exchange.httpTrace) && exchange.httpTrace.length > 0) {
    const cleanedTrace = exchange.httpTrace
      .map((entry) => sanitizeDiagnosticPath(entry))
      .filter(Boolean);
    if (cleanedTrace.length > 0) details.httpTrace = cleanedTrace;
  }
  if (exchange.browserFinalHost) details.browserFinalHost = String(exchange.browserFinalHost).trim();
  if (exchange.browserFinalPath) {
    const cleanedPath = sanitizeDiagnosticPath(exchange.browserFinalPath);
    if (cleanedPath) details.browserFinalPath = cleanedPath;
  }
  const cookieNames = sanitizeNameList(exchange.browserCookieNames);
  if (cookieNames.length > 0) details.browserCookieNames = cookieNames;
  const storageKeys = sanitizeNameList(exchange.browserStorageKeys);
  if (storageKeys.length > 0) details.browserStorageKeys = storageKeys;
  if (Array.isArray(exchange.browserObservedPaths) && exchange.browserObservedPaths.length > 0) {
    const cleanedObserved = exchange.browserObservedPaths
      .map((entry) => {
        const clean = sanitizeDiagnosticPath(entry);
        return clean
          ? clean
              .replace(
                /^(\/xsxkapp\/sys\/xsxkapp\/student\/)(?!(?:register|xkxf|index)\.do$)[^/]+(\.do)$/i,
                '$1<id>$2'
              )
              .replace(/\d{6,}/g, '<id>')
          : null;
      })
      .filter(Boolean);
    if (cleanedObserved.length > 0) details.browserObservedPaths = cleanedObserved;
  }
  return details;
}

function normalizeResponseHeaders(headers) {
  if (headers && typeof headers.get === 'function') {
    return headers;
  }
  const normalized = new Headers();
  if (headers && typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (value !== undefined && value !== null) {
        normalized.set(key, Array.isArray(value) ? value.join(', ') : String(value));
      }
    }
  }
  return normalized;
}

function resolveHeaders(headers, ctx) {
  const raw = typeof headers === 'function' ? headers(ctx) : headers;
  if (!raw || typeof raw !== 'object') return {};
  const resolved = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && value !== null) {
      resolved[key] = value;
    }
  }
  return resolved;
}

function parseContentDispositionFilename(header) {
  if (!header || typeof header !== 'string') return null;
  const starMatch = header.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (starMatch) {
    try {
      return decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return starMatch[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  const plainMatch = header.match(/filename\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^;\r\n]+))/i);
  const raw = plainMatch?.[1] ?? plainMatch?.[2] ?? plainMatch?.[3] ?? '';
  return raw.trim() || null;
}
