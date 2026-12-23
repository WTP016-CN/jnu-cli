import { AUTH_HOST_PATTERN, exchangeCasTicket, hasCasSession, hasHostSession } from './cas.js';
import { CookieJar, readSetCookies } from './cookies.js';
import { CliError } from './errors.js';
import { paceRequest } from './rate-limit.js';
import { loadState, saveState } from './state.js';

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) jnu-cli/0.3';
const AUTH_HTML_PATTERN = /icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn|统一身份认证|passport\/login/i;
const HTML_LOGIN_PAGE_PATTERN =
  /<title\b[^>]*>[^<]*(?:统一身份认证|Central Authentication Service|CAS\b|用户登录|单点登录)[^<]*<\/title>|<form\b[^>]*action\s*=\s*["'][^"']*(?:\/cas\/login|passport\/login|icas\.jnu\.edu\.cn|auth\d*\.jnu\.edu\.cn)[^"']*["']|window\.location(?:\.href)?\s*=\s*["']https?:\/\/(?:icas|auth\d*)\.jnu\.edu\.cn/i;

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

  const workingState = { ...sessionState };
  let stateDirty = false;
  const jar = new CookieJar(sessionState.cookies);
  const activeFetch = fetchImpl ?? globalThis.fetch;
  const defaultOrigin = new URL(entryUrl).origin;
  let casExchanged = false;

  function updateState(patch) {
    if (!patch || typeof patch !== 'object') return workingState;
    Object.assign(workingState, patch);
    stateDirty = true;
    return workingState;
  }

  async function requestJson(method, urlOrPath, { baseUrl, referer, origin, form, body, headers = {}, retryOnCas = true } = {}) {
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
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) continue;
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page.`, {
            hint: loginHint
          });
        }
        if (emptyBodyMeansAuthExpired && text.trim() === '') {
          if (attempt === 0 && retryOnCas) {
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
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: { status: response.status }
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
        if (HTML_LOGIN_PAGE_PATTERN.test(html)) {
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page.`, {
            hint: loginHint
          });
        }
        if (emptyBodyMeansAuthExpired && html.trim() === '') {
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
            hint: loginHint,
            details: { status: response.status }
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
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} session expired or redirected to unified authentication.`, {
            hint: loginHint,
            details: { status: response.status }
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
          if (HTML_LOGIN_PAGE_PATTERN.test(snippet)) {
            if (attempt === 0 && retryOnCas) {
              const exchange = await tryCasExchange();
              if (exchange.ok) {
                retryWithCas = true;
                break;
              }
            }
            throw new CliError('LOGIN_REQUIRED', `${host} returned a unified-authentication login page instead of the file.`, {
              hint: loginHint
            });
          }
        }

        if (emptyBodyMeansAuthExpired && buffer.length === 0) {
          if (attempt === 0 && retryOnCas) {
            const exchange = await tryCasExchange();
            if (exchange.ok) {
              retryWithCas = true;
              break;
            }
          }
          throw new CliError('LOGIN_REQUIRED', `${host} returned an empty response for ${pathname} (session missing or expired).`, {
            hint: loginHint,
            details: { status: response.status }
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

  async function tryCasExchange() {
    if (casExchanged) {
      return { attempted: false, ok: false, reason: 'already-exchanged' };
    }
    if (!hasCasSession(jar.cookies)) {
      return { attempted: false, ok: false, reason: 'no-cas-session' };
    }
    casExchanged = true;
    const result = await exchangeCasTicket(jar, entryUrl, { fetchImpl: activeFetch });
    if (result.ok && typeof afterCasExchange === 'function') {
      await afterCasExchange({
        jar,
        requestJson,
        requestHtml,
        requestBinary,
        state: workingState,
        updateState,
        exchange: result
      });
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
