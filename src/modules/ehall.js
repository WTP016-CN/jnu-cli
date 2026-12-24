import { CliError, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import { parseEhallServices } from '../parsers/ehall-parser.js';

export const EHALL_URL = 'https://ehall.jnu.edu.cn';
export const EHALL_WORKFLOW_URL = `${EHALL_URL}/taskcenter/workflow/index`;
export const EHALL_APPS_PATH = '/taskcenter/api/me/apps';

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if ehall.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service ehall`).';

function isEhallAuthExpiredJson(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.success === false || (payload.errno !== undefined && payload.errno !== 0)) {
    const msg = String(payload.error ?? payload.msg ?? payload.message ?? '');
    return payload.errno === 401 || /登录|认证|login|unauth|expired/i.test(msg);
  }
  return false;
}

function checkEhallEnvelope(payload, endpoint) {
  if (!payload || typeof payload !== 'object') {
    throw upstreamChanged(`Unexpected response from ${endpoint}.`);
  }
  if (payload.success === false || (payload.errno !== undefined && payload.errno !== 0)) {
    const msg = String(payload.error ?? payload.msg ?? payload.message ?? '');
    if (isEhallAuthExpiredJson(payload)) {
      throw new CliError('LOGIN_REQUIRED', msg || 'ehall.jnu.edu.cn login required.', {
        hint: LOGIN_HINT
      });
    }
    throw new CliError('UPSTREAM_ERROR', `ehall.jnu.edu.cn ${endpoint} returned errno ${payload.errno ?? 'unknown'}: ${msg || 'error'}.`, {
      details: { endpoint, errno: payload.errno ?? null }
    });
  }
  if (!Array.isArray(payload.entities) && !Array.isArray(payload.services)) {
    throw upstreamChanged(`Unexpected ehall.jnu.edu.cn ${endpoint} response shape.`);
  }
}

export async function listEhallServices({
  category,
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
    payload = await readMockRoute(`EHALL POST ${EHALL_APPS_PATH}`, { loginHint: LOGIN_HINT });
    checkEhallEnvelope(payload, EHALL_APPS_PATH);
  } else {
    payload = await withServiceSession(
      {
        service: 'ehall',
        host: 'ehall.jnu.edu.cn',
        entryUrl: EHALL_WORKFLOW_URL,
        paceKey: 'ehall',
        loginHint: LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isEhallAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        const res = await requestJson('POST', EHALL_APPS_PATH, {
          referer: EHALL_WORKFLOW_URL,
          origin: EHALL_URL
        });
        checkEhallEnvelope(res, EHALL_APPS_PATH);
        return res;
      }
    );
  }

  const parsed = parseEhallServices(payload);

  const categoryFilter = category ? String(category).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.filter((service) => {
    if (categoryFilter) {
      const categoryHaystack = `${service.category ?? ''} ${(service.tags ?? []).join(' ')}`.toLowerCase();
      if (!categoryHaystack.includes(categoryFilter)) return false;
    }
    if (keyword) {
      const haystack = `${service.name ?? ''} ${service.code ?? ''} ${service.category ?? ''} ${service.department ?? ''} ${service.description ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    entryUrl: EHALL_WORKFLOW_URL,
    ...(category ? { category } : {}),
    ...(keyword ? { search } : {}),
    total: parsed.length,
    totalMatched: filtered.length,
    count: sliced.length,
    services: sliced,
    ...(raw ? { raw: payload } : {})
  };
}
