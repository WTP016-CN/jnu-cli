import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { launchProfile } from '../lib/browser.js';
import { isJnuHost, resolveServiceTarget } from '../lib/cas.js';
import { CliError, invalidArgument } from '../lib/errors.js';

const DEFAULT_START_URL = 'https://jw.jnu.edu.cn';
const HTML_CAPTURE_SERVICES = new Set(['notice', 'duty']);
const HTML_CAPTURE_HOSTS = new Set(['www.jnu.edu.cn', 'webapi4.jnu.edu.cn', 'libjz.jnu.edu.cn']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_ENTRIES = 400;
const MAX_BODY_CHARS = 2_000_000;
const MAX_HTML_CHARS = 500_000;
const MAX_POST_DATA_CHARS = 100_000;
const AUTH_HOST_PATTERN = /^(?:icas|auth\d*|cas)\.jnu\.edu\.cn$/i;
const SECRET_QUERY_KEYS = new Set([
  'access_token',
  'assertion',
  'castgc',
  'code',
  'id_token',
  'refresh_token',
  'session',
  'sid',
  'tgc',
  'ticket',
  'token'
]);
const SECRET_POST_KEYS = new Set([
  'access_token',
  'assertion',
  'authorization',
  'castgc',
  'cookie',
  'credential',
  'csrf',
  'csrftoken',
  '_csrf',
  'execution',
  'id_token',
  'lt',
  'pass',
  'passwd',
  'password',
  'pwd',
  'refresh_token',
  'salt',
  'secret',
  'session',
  'sid',
  'tgc',
  'ticket',
  'token'
]);
const SECRET_KEY_PATTERN = /pass(?:word|wd)?|pwd|secret|token|ticket|cookie|authorization|credential|csrf|castgc|session/i;

/**
 * Open a JNU site (or ICAS service redirect) in a persistent browser profile
 * and record JSON XHR/fetch responses (and optionally non-auth JNU HTML pages).
 * The resulting file is sensitive.
 */
export async function capture({ url, service, browser, includeHtml = false } = {}) {
  if (url && service) {
    throw invalidArgument('Pass either --url or --service, not both.');
  }
  const normalizedService = service ? String(service).trim().toLowerCase() : null;
  const startUrl = normalizedService
    ? resolveServiceTarget(normalizedService)
    : normalizeStartUrl(url ?? DEFAULT_START_URL);
  const startHost = safeHostname(startUrl);
  const effectiveIncludeHtml = Boolean(includeHtml)
    || (normalizedService !== null && HTML_CAPTURE_SERVICES.has(normalizedService))
    || (startHost !== null && HTML_CAPTURE_HOSTS.has(startHost));
  if (isMockMode()) {
    return {
      backend: 'mock',
      startUrl,
      includeHtml: effectiveIncludeHtml,
      file: null,
      count: 0,
      endpoints: [],
      written: false,
      warning: 'Mock mode: no browser was launched and no capture file was written.'
    };
  }

  const launched = await launchProfile({
    browser: browser ?? process.env.JNU_BROWSER,
    headless: false
  });
  const { context } = launched;
  const entries = [];
  const pending = new Set();
  const pageCleanups = [];
  let droppedCount = 0;
  let closed = false;

  const pushEntry = (entry) => {
    if (!entry) return;
    if (entry.domSnapshot && hasCapturedDocumentBody(entries, entry.url)) {
      return;
    }
    if (entries.length >= MAX_ENTRIES) {
      droppedCount += 1;
      return;
    }
    entries.push(entry);
    const logLine = formatCaptureLog(entries.length, entry);
    if (logLine) process.stderr.write(logLine);
  };

  const trackTask = (promise) => {
    const task = promise
      .catch(() => {})
      .finally(() => pending.delete(task));
    pending.add(task);
  };

  const onResponse = (response) => {
    if (entries.length >= MAX_ENTRIES) {
      droppedCount += 1;
      return;
    }
    trackTask(
      recordResponse(response, { includeHtml: effectiveIncludeHtml }).then(pushEntry)
    );
  };

  const attachPage = (page) => {
    if (!effectiveIncludeHtml || !page) return;
    const scheduleSnapshot = (delayMs) => {
      trackTask((async () => {
        await sleep(delayMs);
        const entry = await captureDomSnapshot(page, entries);
        pushEntry(entry);
      })());
    };
    const onDomContentLoaded = () => scheduleSnapshot(400);
    const onLoad = () => scheduleSnapshot(250);
    page.on('domcontentloaded', onDomContentLoaded);
    page.on('load', onLoad);
    pageCleanups.push(() => {
      page.off('domcontentloaded', onDomContentLoaded);
      page.off('load', onLoad);
    });
  };

  const closedPromise = new Promise((resolveClosed) => {
    context.once('close', () => {
      closed = true;
      resolveClosed();
    });
  });
  context.on('response', onResponse);
  for (const existingPage of context.pages()) {
    attachPage(existingPage);
  }
  context.on('page', attachPage);

  const scopeDesc = effectiveIncludeHtml
    ? 'JSON XHR/fetch traffic and *.jnu.edu.cn HTML documents'
    : 'JSON XHR/fetch traffic';
  process.stderr.write(
    `Capturing ${scopeDesc} from ${startUrl}. ` +
    'Navigate to the pages you need, then close the browser window to finish.\n'
  );
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await closedPromise;
    await settlePending(pending);
  } finally {
    context.off('response', onResponse);
    context.off('page', attachPage);
    for (const cleanup of pageCleanups) cleanup();
    await context.close().catch(() => {});
  }

  entries.sort((left, right) => left.at.localeCompare(right.at));
  const capturedAt = new Date().toISOString();
  const file = capturePath();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify({
      version: 1,
      source: 'browser',
      capturedAt,
      startUrl: redactUrl(startUrl),
      includeHtml: effectiveIncludeHtml,
      entries,
      droppedCount
    }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );

  return {
    file,
    startUrl: redactUrl(startUrl),
    includeHtml: effectiveIncludeHtml,
    count: entries.length,
    droppedCount,
    endpoints: summarizeEndpoints(entries),
    browser: launched.browser.id,
    browserClosed: closed,
    written: true,
    warning: 'Capture files contain personal data. Redact before sharing; never commit them.'
  };
}

/**
 * Convert JSON XHR/fetch responses (and optionally *.jnu.edu.cn HTML documents)
 * from a browser HAR into the same capture shape produced by `dev capture`.
 */
export async function importHar({ file, out, includeHtml = false } = {}) {
  const inputFile = String(file ?? '').trim();
  if (!inputFile) {
    throw invalidArgument('Missing --file <path> for `jnu-cli dev import-har`.');
  }

  const resolvedInput = resolve(inputFile);
  let har;
  try {
    har = JSON.parse(await readFile(resolvedInput, 'utf8'));
  } catch (cause) {
    throw new CliError('INVALID_ARGUMENT', `Could not read HAR file ${resolvedInput}: ${cause.message}`, {
      hint: 'Pass a browser-exported HAR file. Exporting a HAR never requires your password to be shared with jnu-cli.',
      cause
    });
  }

  const rawEntries = har?.log?.entries;
  if (!Array.isArray(rawEntries)) {
    throw invalidArgument('The HAR file does not contain log.entries.');
  }

  const entries = rawEntries
    .map((entry) => entryFromHar(entry, { includeHtml }))
    .filter(Boolean)
    .sort((left, right) => left.at.localeCompare(right.at));
  const outputFile = out ? resolve(String(out)) : capturePath();
  if (outputFile === resolvedInput) {
    throw invalidArgument('--out must not overwrite the input HAR file.');
  }

  const firstRequestUrl = rawEntries.find((entry) => entry?.request?.url)?.request.url ?? null;
  const capturedAt = new Date().toISOString();
  await mkdir(dirname(outputFile), { recursive: true });
  await writeFile(
    outputFile,
    `${JSON.stringify({
      version: 1,
      source: 'har',
      capturedAt,
      startUrl: firstRequestUrl ? redactUrl(firstRequestUrl) : null,
      includeHtml: Boolean(includeHtml),
      entries,
      skippedCount: rawEntries.length - entries.length
    }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );

  return {
    file: outputFile,
    input: resolvedInput,
    includeHtml: Boolean(includeHtml),
    count: entries.length,
    skippedCount: rawEntries.length - entries.length,
    endpoints: summarizeEndpoints(entries),
    written: true,
    ...(isMockMode() ? { backend: 'mock' } : {}),
    warning: 'Capture files contain personal data. Redact before sharing; never commit them.'
  };
}

export async function recordResponse(response, { includeHtml = false } = {}) {
  const request = response.request();
  const resourceType = request.resourceType();
  const url = response.url();
  const status = response.status();
  let responseHeaders = typeof response.headers === 'function' ? (response.headers() ?? {}) : {};
  let contentType = objectHeaderValue(responseHeaders, 'content-type') ?? '';
  let locationHeader = objectHeaderValue(responseHeaders, 'location');
  if (
    typeof response.allHeaders === 'function'
    && (!contentType || (REDIRECT_STATUSES.has(status) && !locationHeader))
  ) {
    const actualHeaders = await response.allHeaders().catch(() => null);
    if (actualHeaders && typeof actualHeaders === 'object') {
      responseHeaders = { ...responseHeaders, ...actualHeaders };
      contentType = objectHeaderValue(responseHeaders, 'content-type') ?? '';
      locationHeader = objectHeaderValue(responseHeaders, 'location');
    }
  }
  const isRedirect = isCapturableRedirect({ url, status, resourceType, includeHtml });
  if (!isRedirect && !shouldInspectBody({ url, status, resourceType, contentType, includeHtml })) {
    return null;
  }

  let bodyValue = null;
  let bodyTruncated = false;
  let bodyUnavailable = false;
  let redirectLocation;
  if (isRedirect) {
    redirectLocation = resolveRedactedLocation(locationHeader, url);
  } else {
    let text;
    try {
      text = await readResponseText(response, contentType);
    } catch {
      bodyUnavailable = true;
    }
    if (!bodyUnavailable) {
      const parsed = parseCapturedBody({ url, status, resourceType, contentType, text, includeHtml });
      if (!parsed.ok) return null;
      bodyValue = parsed.value;
      bodyTruncated = parsed.truncated;
    }
  }

  const requestHeaders = typeof request.headers === 'function' ? (request.headers() ?? {}) : {};
  const referer = objectHeaderValue(requestHeaders, 'referer');
  const requestContentType = objectHeaderValue(requestHeaders, 'content-type');
  let rawPostData = null;
  try {
    rawPostData = typeof request.postData === 'function' ? request.postData() : null;
  } catch {
    rawPostData = null;
  }
  const requestUrls = [
    typeof request.url === 'function' ? request.url() : null,
    url
  ].filter(Boolean);
  const postData = parsePostData(rawPostData, {
    contentType: requestContentType,
    urls: requestUrls
  });

  return {
    at: new Date().toISOString(),
    method: request.method().toUpperCase(),
    url: redactUrl(url),
    status,
    resourceType,
    contentType,
    menuid: objectHeaderValue(requestHeaders, 'menuid'),
    referer: referer ? redactUrl(referer) : null,
    requestContentType,
    postData: postData.value,
    postDataTruncated: postData.truncated,
    ...(isRedirect ? { redirectLocation } : {}),
    body: bodyValue,
    bodyTruncated,
    ...(bodyUnavailable ? { bodyUnavailable: true } : {})
  };
}

function entryFromHar(entry, { includeHtml = false } = {}) {
  const request = entry?.request;
  const response = entry?.response;
  if (!request?.url || !response) return null;

  const resourceType = String(entry._resourceType ?? entry.resourceType ?? '').toLowerCase() || 'xhr';
  const status = Number(response.status ?? 0);
  const contentType =
    headerValue(response.headers, 'content-type') ??
    response.content?.mimeType ??
    '';
  const isRedirect = isCapturableRedirect({ url: request.url, status, resourceType, includeHtml });
  if (!isRedirect && !shouldInspectBody({ url: request.url, status, resourceType, contentType, includeHtml })) {
    return null;
  }

  let bodyValue = null;
  let bodyTruncated = false;
  let bodyUnavailable = false;
  let redirectLocation;
  if (isRedirect) {
    const rawLocation = headerValue(response.headers, 'location')
      ?? (response.redirectURL ? String(response.redirectURL) : null);
    redirectLocation = resolveRedactedLocation(rawLocation, request.url);
  } else {
    let text = response.content?.text;
    if (typeof text !== 'string') {
      if (includeHtml && ['xhr', 'fetch'].includes(resourceType)) {
        bodyUnavailable = true;
      } else {
        return null;
      }
    } else {
      if (String(response.content?.encoding ?? '').toLowerCase() === 'base64') {
        text = Buffer.from(text, 'base64').toString('utf8');
      }

      const parsed = parseCapturedBody({
        url: request.url,
        status,
        resourceType,
        contentType,
        text,
        includeHtml
      });
      if (!parsed.ok) return null;
      bodyValue = parsed.value;
      bodyTruncated = parsed.truncated;
    }
  }

  const referer = headerValue(request.headers, 'referer');
  const requestContentType =
    headerValue(request.headers, 'content-type') ??
    request.postData?.mimeType ??
    null;
  const postData = parsePostData(request.postData?.text ?? null, {
    contentType: requestContentType,
    urls: [request.url],
    harParams: request.postData?.params
  });

  const startedAt = Date.parse(entry.startedDateTime);
  return {
    at: Number.isNaN(startedAt) ? new Date().toISOString() : new Date(startedAt).toISOString(),
    method: String(request.method ?? 'GET').toUpperCase(),
    url: redactUrl(request.url),
    status,
    resourceType,
    contentType,
    menuid: headerValue(request.headers, 'menuid'),
    referer: referer ? redactUrl(referer) : null,
    requestContentType,
    postData: postData.value,
    postDataTruncated: postData.truncated,
    ...(isRedirect ? { redirectLocation } : {}),
    body: bodyValue,
    bodyTruncated,
    ...(bodyUnavailable ? { bodyUnavailable: true } : {})
  };
}

function isCapturableRedirect({ url, status, resourceType, includeHtml }) {
  if (!includeHtml) return false;
  if (!REDIRECT_STATUSES.has(status)) return false;
  if (!['document', 'xhr', 'fetch'].includes(resourceType)) return false;
  const host = safeHostname(url);
  return Boolean(host && isJnuHost(host) && !AUTH_HOST_PATTERN.test(host));
}

function resolveRedactedLocation(location, baseUrl) {
  if (!location || String(location).trim() === '') return null;
  try {
    return redactUrl(new URL(String(location), baseUrl).href);
  } catch {
    return redactUrl(String(location));
  }
}

function shouldInspectBody({ url, status, resourceType, contentType, includeHtml }) {
  if (['xhr', 'fetch'].includes(resourceType) && isJsonContentType(contentType)) {
    return true;
  }
  if (!includeHtml) return false;
  if (!['document', 'xhr', 'fetch'].includes(resourceType)) return false;
  if (!((status >= 200 && status < 300) || status === 304)) return false;
  const host = safeHostname(url);
  if (!host || !isJnuHost(host) || AUTH_HOST_PATTERN.test(host)) return false;
  if (isHtmlContentType(contentType)) return true;
  if (resourceType === 'document' && contentType === '') return true;
  return ['xhr', 'fetch'].includes(resourceType)
    && (isTextContentType(contentType) || isXmlContentType(contentType) || contentType === '');
}

function parseCapturedBody({ url, status, resourceType, contentType, text, includeHtml }) {
  if (['xhr', 'fetch'].includes(resourceType) && isJsonContentType(contentType)) {
    if (includeHtml && text === '') return { ok: true, truncated: false, value: null };
    return parseJsonText(text);
  }
  if (includeHtml && shouldInspectBody({ url, status, resourceType, contentType, includeHtml })) {
    if (['xhr', 'fetch'].includes(resourceType) && (isTextContentType(contentType) || isXmlContentType(contentType) || contentType === '')) {
      if (text.trim() === '') return { ok: true, truncated: false, value: null };
      const parsed = parseJsonText(text);
      if (parsed.ok) return parsed;
      return sanitizeTextBody(text);
    }
    return sanitizeHtmlBody(text);
  }
  return { ok: false, truncated: false };
}

function sanitizeTextBody(text) {
  const htmlSafe = sanitizeHtmlBody(text);
  if (!htmlSafe.ok || typeof htmlSafe.value !== 'string') return htmlSafe;
  const redacted = htmlSafe.value.replace(
    /(^|[?&\s,;])([A-Za-z0-9_.-]+)=([^&"'\s<>\r\n]*)/g,
    (match, prefix, key) => (isSecretPostKey(key) ? `${prefix}${key}=<redacted>` : match)
  );
  return { ok: true, truncated: htmlSafe.truncated, value: redacted };
}

function sanitizeHtmlBody(html) {
  if (typeof html !== 'string' || html.length === 0) return { ok: false, truncated: false };
  const redacted = html.replace(/<input\b([^>]*)>/gi, (full, attrs) => {
    if (!/\btype\s*=\s*(?:"hidden"|'hidden'|hidden\b)/i.test(attrs)) return full;
    const nameOrIdMatch = attrs.match(/\b(?:name|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const key = nameOrIdMatch?.[1] ?? nameOrIdMatch?.[2] ?? nameOrIdMatch?.[3] ?? '';
    if (!isSecretPostKey(key)) return full;
    if (/\bvalue\s*=/i.test(attrs)) {
      return full.replace(/\bvalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/i, 'value="<redacted>"');
    }
    return full;
  });
  if (redacted.length > MAX_HTML_CHARS) {
    return {
      ok: true,
      truncated: true,
      value: redacted.slice(0, MAX_HTML_CHARS)
    };
  }
  return { ok: true, truncated: false, value: redacted };
}

function parseJsonText(text) {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, truncated: false };
  if (text.length > MAX_BODY_CHARS) {
    return {
      ok: true,
      truncated: true,
      value: {
        truncated: true,
        preview: text.slice(0, 1000)
      }
    };
  }
  try {
    return { ok: true, truncated: false, value: JSON.parse(text) };
  } catch {
    return { ok: false, truncated: false };
  }
}

function isJsonContentType(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return mime === 'application/json' || mime.endsWith('+json') || mime.includes('/json');
}

function isHtmlContentType(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

function isTextContentType(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return mime === 'text/plain';
}

function isXmlContentType(value) {
  const mime = String(value ?? '').split(';')[0].trim().toLowerCase();
  return mime === 'text/xml' || mime === 'application/xml' || mime.endsWith('+xml');
}

function hasCapturedDocumentBody(existingEntries, redactedUrl) {
  return existingEntries.some(
    (entry) => entry?.resourceType === 'document'
      && entry.url === redactedUrl
      && typeof entry.body === 'string'
      && entry.body.length > 0
      && !entry.bodyUnavailable
  );
}

export async function captureDomSnapshot(page, existingEntries = []) {
  if (!page || (typeof page.isClosed === 'function' && page.isClosed())) return null;
  const pageUrl = typeof page.url === 'function' ? page.url() : '';
  const host = safeHostname(pageUrl);
  if (!host || !isJnuHost(host) || AUTH_HOST_PATTERN.test(host)) return null;
  const redactedPageUrl = redactUrl(pageUrl);
  if (hasCapturedDocumentBody(existingEntries, redactedPageUrl)) return null;
  const html = await page.content();
  const parsed = sanitizeHtmlBody(html);
  if (!parsed.ok) return null;
  return {
    at: new Date().toISOString(),
    method: 'GET',
    url: redactedPageUrl,
    status: 200,
    resourceType: 'document',
    contentType: 'text/html; charset=utf-8',
    menuid: null,
    referer: null,
    requestContentType: null,
    postData: null,
    postDataTruncated: false,
    body: parsed.value,
    bodyTruncated: parsed.truncated,
    domSnapshot: true
  };
}

async function readResponseText(response, contentType) {
  if (typeof response.body === 'function') {
    const buffer = await response.body();
    if (Buffer.isBuffer(buffer) || buffer instanceof Uint8Array) {
      return decodeTextBuffer(buffer, contentType);
    }
  }
  return await response.text();
}

export function decodeTextBuffer(buffer, contentType = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : Buffer.from(buffer);
  const headerCharset = extractCharset(contentType);
  const charset = headerCharset ?? detectHtmlMetaCharset(bytes);
  if (charset) {
    const normalized = /^(?:gb2312|gbk|gb18030|gb_2312-80)$/i.test(charset) ? 'gb18030' : charset;
    try {
      return new TextDecoder(normalized).decode(bytes);
    } catch {
      // Fall back to UTF-8 if charset label is unrecognized.
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function extractCharset(contentType) {
  const match = String(contentType ?? '').match(/charset\s*=\s*["']?([a-z0-9._-]+)/i);
  return match ? match[1].trim() : null;
}

function detectHtmlMetaCharset(bytes) {
  const head = Buffer.from(bytes.subarray(0, 4096)).toString('latin1');
  const metaMatch = head.match(/<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9._-]+)/i);
  return metaMatch ? metaMatch[1].trim() : null;
}

function formatCaptureLog(index, entry) {
  const host = safeHostname(entry?.url) ?? '';
  if (!isJnuHost(host)) return null;
  if (entry.redirectLocation) {
    return `[capture #${index}] ${entry.status} ${entry.method} ${entry.url} -> ${entry.redirectLocation}\n`;
  }
  const sizeDesc = typeof entry.body === 'string'
    ? `${entry.body.length} chars`
    : entry.bodyUnavailable
      ? 'body unavailable'
      : 'json';
  const suffix = entry.domSnapshot ? ' (dom-snapshot)' : '';
  return `[capture #${index}] ${entry.status} ${entry.resourceType} ${entry.method} ${entry.url} (${sizeDesc})${suffix}\n`;
}

function safeHostname(urlString) {
  try {
    return new URL(String(urlString)).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function normalizeStartUrl(value) {
  try {
    const parsed = new URL(String(value));
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    return parsed.toString();
  } catch {
    throw invalidArgument('--url must be a valid HTTP(S) URL.');
  }
}

function headerValue(headers, name) {
  if (!Array.isArray(headers)) return null;
  const match = headers.find((header) => String(header?.name ?? '').toLowerCase() === name);
  return match?.value === undefined ? null : String(match.value);
}

function objectHeaderValue(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  if (Object.hasOwn(headers, name) && headers[name] !== undefined && headers[name] !== null) {
    return String(headers[name]);
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && value !== undefined && value !== null) {
      return String(value);
    }
  }
  return null;
}

function isSecretPostKey(key) {
  const lower = String(key ?? '').toLowerCase();
  return SECRET_POST_KEYS.has(lower) || SECRET_KEY_PATTERN.test(lower);
}

function isAuthHost(urlString) {
  try {
    const url = new URL(String(urlString));
    return AUTH_HOST_PATTERN.test(url.hostname);
  } catch {
    return false;
  }
}

function redactJsonWithStatus(value) {
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const next = redactJsonWithStatus(item);
      if (next.changed) changed = true;
      return next.value;
    });
    return { value: items, changed };
  }
  if (!value || typeof value !== 'object') return { value, changed: false };
  let changed = false;
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (isSecretPostKey(key)) {
      if (entryValue !== '<redacted>') changed = true;
      out[key] = '<redacted>';
    } else {
      const next = redactJsonWithStatus(entryValue);
      if (next.changed) changed = true;
      out[key] = next.value;
    }
  }
  return { value: out, changed };
}

function redactJsonValue(value) {
  return redactJsonWithStatus(value).value;
}

function sanitizeFormValue(value) {
  const text = String(value ?? '');
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') return text;
    const { value: redacted, changed } = redactJsonWithStatus(parsed);
    return changed ? JSON.stringify(redacted) : text;
  } catch {
    return text;
  }
}

function addFormEntry(target, key, rawValue) {
  const value = isSecretPostKey(key) ? '<redacted>' : sanitizeFormValue(rawValue);
  if (Object.hasOwn(target, key)) {
    if (Array.isArray(target[key])) target[key].push(value);
    else target[key] = [target[key], value];
  } else if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    });
  } else {
    target[key] = value;
  }
}

function parsePostData(rawText, { contentType, urls = [], harParams } = {}) {
  const hasRawText = typeof rawText === 'string' && rawText.length > 0;
  const hasHarParams = Array.isArray(harParams) && harParams.length > 0;
  if (!hasRawText && !hasHarParams) {
    return { value: null, truncated: false };
  }

  if (urls.some(isAuthHost)) {
    return { value: '<redacted>', truncated: false };
  }

  if (hasRawText && rawText.length > MAX_POST_DATA_CHARS) {
    return {
      value: { truncated: true, length: rawText.length },
      truncated: true
    };
  }

  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'multipart/form-data') {
    return { value: '<redacted:multipart>', truncated: false };
  }

  if (hasRawText) {
    const trimmed = rawText.trim();
    if (isJsonContentType(mime) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return { value: redactJsonValue(JSON.parse(rawText)), truncated: false };
      } catch {
        // Fall through to form/plain-text handling when JSON parsing fails.
      }
    }

    if (mime === 'application/x-www-form-urlencoded' || (!mime && /^[^=\s]+=/.test(rawText) && !rawText.includes('\n'))) {
      const form = {};
      for (const [key, val] of new URLSearchParams(rawText).entries()) {
        addFormEntry(form, key, val);
      }
      return { value: form, truncated: false };
    }

    const redactedText = rawText.replace(
      /(^|[?&\s,;])([A-Za-z0-9_.-]+)=([^&\r\n]*)/g,
      (match, prefix, key) => (isSecretPostKey(key) ? `${prefix}${key}=<redacted>` : match)
    );
    return { value: redactedText, truncated: false };
  }

  const form = {};
  for (const param of harParams) {
    if (param?.name === undefined || param?.name === null) continue;
    addFormEntry(form, String(param.name), param.value ?? '');
  }
  return { value: form, truncated: false };
}

function summarizeEndpoints(entries) {
  return [
    ...new Set(entries.map((entry) => {
      const url = new URL(entry.url);
      return `${entry.method} ${url.pathname}${url.search}`;
    }))
  ];
}

function redactUrl(value) {
  try {
    const url = new URL(value);
    url.searchParams.delete('_t');
    for (const key of [...url.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (SECRET_QUERY_KEYS.has(lower) || SECRET_KEY_PATTERN.test(lower)) {
        url.searchParams.set(key, '<redacted>');
      }
    }
    return url.toString();
  } catch {
    return String(value);
  }
}

function capturePath(date = new Date()) {
  return join(
    jnuCliHome(),
    'captures',
    `capture-${timestamp(date)}.json`
  );
}

function timestamp(date) {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '-' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function jnuCliHome() {
  return process.env.JNU_CLI_HOME || join(homedir(), '.jnu-cli');
}

function isMockMode() {
  return process.env.JNU_BACKEND === 'mock';
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function settlePending(pending) {
  const started = Date.now();
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
    if (Date.now() - started > 5000) break;
  }
  await sleep(0);
}
