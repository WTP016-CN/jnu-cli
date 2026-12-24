import { CliError, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  WEBVPN_URL,
  parseWebvpnPortalGroups,
  parseWebvpnStatus,
  sanitizeWebvpnRaw
} from '../parsers/webvpn-parser.js';

export const WEBVPN_ENTRY_URL = `${WEBVPN_URL}/`;
export const WEBVPN_USER_INFO_PATH = '/user/info';
export const WEBVPN_CONFIG_PATH = '/config';
export const WEBVPN_PORTAL_GROUPS_PATH = '/user/portal_groups';

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if webvpn.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service webvpn`).';

function isWebvpnAuthExpiredJson(payload, { pathname } = {}) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.success === false || payload.error) {
    const msg = String(payload.message ?? payload.error ?? payload.msg ?? '');
    if (payload.code === 401 || /登录|认证|login|unauth|expired/i.test(msg)) {
      return true;
    }
  }
  if (pathname === WEBVPN_USER_INFO_PATH) {
    const username = payload.username === undefined || payload.username === null ? '' : String(payload.username).trim();
    if (!username) return true;
  }
  return false;
}

function checkWebvpnPayload(payload, endpoint, { requireUsername = false, requireGroups = false } = {}) {
  if (!payload || typeof payload !== 'object') {
    throw upstreamChanged(`Unexpected response from webvpn.jnu.edu.cn ${endpoint}.`);
  }
  if (payload.success === false || payload.error) {
    const msg = String(payload.message ?? payload.error ?? payload.msg ?? '');
    if (payload.code === 401 || /登录|认证|login|unauth|expired/i.test(msg)) {
      throw new CliError('LOGIN_REQUIRED', msg || 'webvpn.jnu.edu.cn login required.', {
        hint: LOGIN_HINT
      });
    }
    throw new CliError('UPSTREAM_ERROR', `webvpn.jnu.edu.cn ${endpoint} returned an error: ${msg || 'error'}.`, {
      details: { endpoint }
    });
  }
  if (requireUsername) {
    const username = payload.username === undefined || payload.username === null ? '' : String(payload.username).trim();
    if (!username) {
      throw new CliError('LOGIN_REQUIRED', 'webvpn.jnu.edu.cn session is not authenticated.', {
        hint: LOGIN_HINT
      });
    }
  }
  if (requireGroups && !Array.isArray(payload.data)) {
    throw upstreamChanged(`Unexpected webvpn.jnu.edu.cn ${endpoint} response shape.`);
  }
}

export async function getWebvpnStatus({ raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  let userInfoPayload;
  let configPayload = null;

  if (isMockMode() && !fetchImpl) {
    userInfoPayload = await readMockRoute(`WEBVPN GET ${WEBVPN_USER_INFO_PATH}`, { loginHint: LOGIN_HINT });
    checkWebvpnPayload(userInfoPayload, WEBVPN_USER_INFO_PATH, { requireUsername: true });
    configPayload = await readMockRoute(`WEBVPN GET ${WEBVPN_CONFIG_PATH}`, { loginHint: LOGIN_HINT }).catch(() => null);
  } else {
    ({ userInfoPayload, configPayload } = await withServiceSession(
      {
        service: 'webvpn',
        host: 'webvpn.jnu.edu.cn',
        entryUrl: WEBVPN_ENTRY_URL,
        paceKey: 'webvpn',
        loginHint: LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isWebvpnAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        const userInfo = await requestJson('GET', WEBVPN_USER_INFO_PATH, {
          referer: WEBVPN_ENTRY_URL
        });
        checkWebvpnPayload(userInfo, WEBVPN_USER_INFO_PATH, { requireUsername: true });

        let config = null;
        try {
          config = await requestJson('GET', WEBVPN_CONFIG_PATH, {
            referer: WEBVPN_ENTRY_URL
          });
        } catch {
          config = null;
        }
        return { userInfoPayload: userInfo, configPayload: config };
      }
    ));
  }

  const parsed = parseWebvpnStatus(userInfoPayload, configPayload);
  return {
    entryUrl: WEBVPN_ENTRY_URL,
    ...parsed,
    ...(raw
      ? {
          raw: sanitizeWebvpnRaw({
            userInfo: userInfoPayload,
            ...(configPayload ? { config: configPayload } : {})
          })
        }
      : {})
  };
}

export async function listWebvpnResources({
  group,
  search,
  limit = 50,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  let payload;
  if (isMockMode() && !fetchImpl) {
    payload = await readMockRoute(`WEBVPN GET ${WEBVPN_PORTAL_GROUPS_PATH}`, { loginHint: LOGIN_HINT });
    checkWebvpnPayload(payload, WEBVPN_PORTAL_GROUPS_PATH, { requireGroups: true });
  } else {
    payload = await withServiceSession(
      {
        service: 'webvpn',
        host: 'webvpn.jnu.edu.cn',
        entryUrl: WEBVPN_ENTRY_URL,
        paceKey: 'webvpn',
        loginHint: LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isWebvpnAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        const res = await requestJson('GET', WEBVPN_PORTAL_GROUPS_PATH, {
          referer: WEBVPN_ENTRY_URL
        });
        checkWebvpnPayload(res, WEBVPN_PORTAL_GROUPS_PATH, { requireGroups: true });
        return res;
      }
    );
  }

  const parsed = parseWebvpnPortalGroups(payload);
  const groupFilter = group ? String(group).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;

  const filtered = parsed.resources.filter((resource) => {
    if (groupFilter) {
      const groupNameMatch = String(resource.groupName ?? '').toLowerCase().includes(groupFilter);
      const groupIdMatch = String(resource.groupId ?? '').toLowerCase() === groupFilter;
      if (!groupNameMatch && !groupIdMatch) return false;
    }
    if (keyword) {
      const haystack = `${resource.name ?? ''} ${resource.host ?? ''} ${resource.url ?? ''} ${resource.groupName ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    entryUrl: WEBVPN_ENTRY_URL,
    ...(group ? { group } : {}),
    ...(keyword ? { search } : {}),
    groups: parsed.groups,
    total: parsed.resources.length,
    totalMatched: filtered.length,
    count: sliced.length,
    resources: sliced,
    ...(raw ? { raw: sanitizeWebvpnRaw(payload) } : {})
  };
}
