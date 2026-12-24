import { CliError, invalidArgument, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  INFO_CATEGORY_SECTIONS,
  INFO_NEWS_CATEGORIES,
  INFO_ORIGIN,
  decryptInfoData,
  parseInfoApps,
  parseInfoCategories,
  parseInfoDetail,
  parseInfoHome,
  parseInfoNav,
  parseInfoNews,
  sanitizeInfoRaw
} from '../parsers/info-parser.js';

export { INFO_NEWS_CATEGORIES, INFO_ORIGIN };
export const INFO_ENTRY_URL = `${INFO_ORIGIN}/`;
export const INFO_LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if info.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service info`).';

function isInfoAuthExpiredJson(payload) {
  return Boolean(payload && typeof payload === 'object' && !Array.isArray(payload) && payload.code === 101);
}

const INFO_NAV_TYPES = Object.freeze({
  top: 0,
  personal: 1
});

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  if (typeof headers === 'object') {
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === target) return value;
    }
  }
  return null;
}

export function unwrapInfoResponse(envelope, headers) {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    Array.isArray(envelope) ||
    typeof envelope.code !== 'number' ||
    !Number.isFinite(envelope.code)
  ) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn API response envelope.');
  }

  const msg = typeof envelope.msg === 'string' && envelope.msg.trim() ? envelope.msg.trim() : null;

  if (envelope.code === 101) {
    throw new CliError('LOGIN_REQUIRED', msg || 'Portal session expired.', {
      hint: INFO_LOGIN_HINT,
      details: { code: 101 }
    });
  }

  if (envelope.code !== 0) {
    throw new CliError('UPSTREAM_ERROR', msg || `Portal API returned code ${envelope.code}.`, {
      details: { code: envelope.code }
    });
  }

  if (typeof envelope.data === 'string' && envelope.data.length > 0) {
    return decryptInfoData(envelope.data, readHeader(headers, 'secretvalue'));
  }

  return envelope.data ?? null;
}

async function fetchInfoApi(method, path, { form, state, fetchImpl, browserSsoImpl, persist } = {}) {
  return withServiceSession(
    {
      service: 'info',
      host: 'info.jnu.edu.cn',
      entryUrl: INFO_ENTRY_URL,
      paceKey: 'info',
      paceMs: 350,
      loginHint: INFO_LOGIN_HINT,
      exactHostCookie: true,
      emptyBodyMeansAuthExpired: true,
      isAuthExpiredJson: isInfoAuthExpiredJson,
      state,
      fetchImpl,
      browserSsoImpl,
      persist
    },
    async ({ requestJson }) => {
      const response = await requestJson(method, path, {
        baseUrl: INFO_ORIGIN,
        referer: INFO_ENTRY_URL,
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Accept: 'application/json'
        },
        ...(form !== undefined ? { form } : {}),
        includeMeta: true
      });
      return unwrapInfoResponse(response?.data, response?.headers);
    }
  );
}

export async function getInfoHome({ raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  let data;
  if (isMockMode() && !fetchImpl) {
    const envelope = await readMockRoute('INFO GET /init', { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('GET', `/init?_=${Date.now()}`, { state, fetchImpl, browserSsoImpl, persist });
  }

  const parsed = parseInfoHome(data);
  return {
    entryUrl: INFO_ENTRY_URL,
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}

export async function listInfoCategories({ section, search, raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  if (section !== undefined && section !== null && section !== '') {
    const normalized = String(section).trim();
    if (!INFO_CATEGORY_SECTIONS.includes(normalized)) {
      throw invalidArgument(
        `Invalid --section "${section}". Use one of: ${INFO_CATEGORY_SECTIONS.join(', ')}.`
      );
    }
  }

  let data;
  if (isMockMode() && !fetchImpl) {
    const envelope = await readMockRoute('INFO GET /findList', { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('GET', '/findList', { state, fetchImpl, browserSsoImpl, persist });
  }

  const parsed = parseInfoCategories(data, { section, search });
  return {
    entryUrl: INFO_ENTRY_URL,
    ...(section ? { section } : {}),
    ...(search ? { search } : {}),
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}

export async function listInfoApps({
  keyword,
  type,
  topic,
  dep,
  page = 1,
  limit = 10,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  if (!Number.isInteger(page) || page < 1) {
    throw invalidArgument('--page must be an integer >= 1.');
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalidArgument('--limit must be an integer >= 1.');
  }

  const useMorePage = Boolean(type && page > 1);
  const endpoint = useMorePage ? '/morePage' : '/searchNew';
  const form = useMorePage
    ? {
        currentPage: String(page),
        pageSize: String(limit),
        typeName: type,
        appName: keyword || '',
        topicName: topic || '',
        depName: dep || ''
      }
    : {
        currentPage: String(page - 1),
        pageSize: String(limit),
        typeName: type || '',
        keyword: keyword || '',
        topicName: topic || '',
        depName: dep || ''
      };

  let data;
  if (isMockMode() && !fetchImpl) {
    const routeKey = useMorePage ? 'INFO POST /morePage' : 'INFO POST /searchNew';
    const envelope = await readMockRoute(routeKey, { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('POST', endpoint, { form, state, fetchImpl, browserSsoImpl, persist });
  }

  const parsed = parseInfoApps(data);
  return {
    entryUrl: INFO_ENTRY_URL,
    endpoint,
    page,
    limit,
    ...(keyword ? { keyword } : {}),
    ...(type ? { type } : {}),
    ...(topic ? { topic } : {}),
    ...(dep ? { dep } : {}),
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}

export async function getInfoDetail({ id, raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  const appId = id === undefined || id === null ? '' : String(id).trim();
  if (!appId) {
    throw invalidArgument('`info detail` requires a non-empty --id <appCode> value.');
  }

  let data;
  if (isMockMode() && !fetchImpl) {
    const envelope = await readMockRoute('INFO POST /getAppFromESById', { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('POST', '/getAppFromESById', {
      form: { id: appId },
      state,
      fetchImpl,
      browserSsoImpl,
      persist
    });
  }

  const parsed = parseInfoDetail(data);
  return {
    entryUrl: INFO_ENTRY_URL,
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}

export async function listInfoNav({ type = 'top', raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  const navType = String(type || 'top').trim();
  if (!Object.hasOwn(INFO_NAV_TYPES, navType)) {
    throw invalidArgument(`Invalid --type "${type}". Use "top" or "personal".`);
  }
  const typeCode = INFO_NAV_TYPES[navType];

  let data;
  if (isMockMode() && !fetchImpl) {
    const envelope = await readMockRoute('INFO GET /dm/nav/list', { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('GET', `/dm/nav/list?type=${typeCode}`, { state, fetchImpl, browserSsoImpl, persist });
  }

  const parsed = parseInfoNav(data);
  return {
    entryUrl: INFO_ENTRY_URL,
    type: navType,
    typeCode,
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}

export async function listInfoNews({
  category = 'schoolNotice',
  limit,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const normalizedCategory = String(category || 'schoolNotice').trim();
  if (!INFO_NEWS_CATEGORIES.includes(normalizedCategory)) {
    throw invalidArgument(
      `Invalid --category "${category}". Use one of: ${INFO_NEWS_CATEGORIES.join(', ')}.`
    );
  }

  let data;
  if (isMockMode() && !fetchImpl) {
    const envelope = await readMockRoute('INFO GET /news', { loginHint: INFO_LOGIN_HINT });
    data = unwrapInfoResponse(envelope, null);
  } else {
    data = await fetchInfoApi('GET', `/news?key=${encodeURIComponent(normalizedCategory)}`, {
      state,
      fetchImpl,
      browserSsoImpl,
      persist
    });
  }

  const parsed = parseInfoNews(data, { category: normalizedCategory, limit });
  return {
    entryUrl: INFO_ENTRY_URL,
    ...parsed,
    ...(raw ? { raw: sanitizeInfoRaw(data) } : {})
  };
}
