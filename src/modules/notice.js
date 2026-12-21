import { CliError } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  NOTICE_DEPARTMENTS,
  NOTICE_LIST_URL,
  buildNoticeListUrl,
  parseNoticeDetailHtml,
  parseNoticeListPage,
  resolveNoticeDepartment,
  resolveNoticeDetailTarget
} from '../parsers/notice-parser.js';

export const NOTICE_HOST = 'www.jnu.edu.cn';
export { NOTICE_DEPARTMENTS, NOTICE_LIST_URL };

const LOGIN_HINT =
  'Run `jnu-cli auth login --service notice` (or `jnu-cli auth login` if your icas.jnu.edu.cn session expired) and retry.';

export async function listNotices({
  department,
  search,
  page = 1,
  limit = 20,
  raw = false,
  state,
  fetchImpl,
  persist = true
} = {}) {
  const matchedDepartment = department ? resolveNoticeDepartment(department) : null;
  const targetUrl = buildNoticeListUrl({
    departmentCode: matchedDepartment?.code ?? null,
    page
  });
  const targetPath = new URL(targetUrl).pathname;

  let html;
  let sourceUrl = targetUrl;
  let usedDepartmentRoute = Boolean(matchedDepartment);
  let usedServerPaging = true;

  if (isMockMode()) {
    const loaded = await loadMockNoticeList(targetPath, targetUrl);
    html = loaded.html;
    sourceUrl = loaded.sourceUrl;
    if (loaded.fellBackToMain) {
      usedDepartmentRoute = false;
      usedServerPaging = false;
    }
  } else {
    const fetched = await withServiceSession(
      {
        host: NOTICE_HOST,
        entryUrl: NOTICE_LIST_URL,
        paceKey: 'portal',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        persist
      },
      ({ requestHtml }) => requestHtml(targetUrl, { referer: NOTICE_LIST_URL })
    );
    html = fetched.html;
    sourceUrl = fetched.url;
  }

  const parsed = parseNoticeListPage(html, { baseUrl: sourceUrl });
  if (
    !isMockMode()
    && parsed.notices.length === 0
    && !parsed.pagination
    && !/xnReportContent|wp_news_w|webplus-list/i.test(html)
  ) {
    throw new CliError('UPSTREAM_CHANGED', 'www.jnu.edu.cn returned an unexpected notice list HTML structure.', {
      hint: 'Capture current traffic with `jnu-cli dev capture --service notice` and update the parser.'
    });
  }

  const deptFilter = !usedDepartmentRoute && department ? String(department).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.notices.filter((item) => {
    if (deptFilter) {
      const deptHaystack = `${item.department ?? ''} ${item.departmentCode ?? ''}`.toLowerCase();
      if (!deptHaystack.includes(deptFilter)) return false;
    }
    if (keyword) {
      const haystack = `${item.title ?? ''} ${item.department ?? ''} ${item.departmentCode ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = usedServerPaging
    ? filtered.slice(0, limit)
    : filtered.slice((page - 1) * limit, (page - 1) * limit + limit);

  return {
    sourceUrl,
    page,
    ...(department ? { department } : {}),
    ...(matchedDepartment ? { resolvedDepartment: matchedDepartment } : {}),
    ...(keyword ? { search } : {}),
    ...(parsed.pagination ? { pagination: parsed.pagination } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    notices: sliced,
    ...(raw ? { raw: html } : {})
  };
}

export async function viewNotice({
  id,
  url,
  raw = false,
  state,
  fetchImpl,
  persist = true
} = {}) {
  const target = resolveNoticeDetailTarget({ id, url });

  let html;
  let sourceUrl = target.fetchUrl;

  if (isMockMode()) {
    const rawEntry = await readMockRoute(`PORTAL GET ${target.pathname}`, {
      loginHint: LOGIN_HINT
    });
    html = typeof rawEntry === 'string' ? rawEntry : String(rawEntry?.html ?? '');
  } else {
    const fetched = await withServiceSession(
      {
        host: NOTICE_HOST,
        entryUrl: NOTICE_LIST_URL,
        paceKey: 'portal',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        persist
      },
      ({ requestHtml }) => requestHtml(target.fetchUrl, { referer: NOTICE_LIST_URL })
    );
    html = fetched.html;
    sourceUrl = fetched.url;
  }

  const detail = parseNoticeDetailHtml(html, { url: sourceUrl });
  if (!detail.title && !detail.content) {
    throw new CliError('UPSTREAM_CHANGED', 'Could not parse notice title or body from www.jnu.edu.cn page.', {
      hint: 'Verify the notice id/url or capture current traffic with `jnu-cli dev capture --service notice`.'
    });
  }

  return {
    sourceUrl,
    ...detail,
    id: detail.id ?? target.id,
    attachmentCount: detail.attachments.length,
    imageCount: detail.images.length,
    ...(raw ? { raw: html } : {})
  };
}

async function loadMockNoticeList(targetPath, targetUrl) {
  try {
    const entry = await readMockRoute(`PORTAL GET ${targetPath}`, { loginHint: LOGIN_HINT });
    return {
      html: typeof entry === 'string' ? entry : String(entry?.html ?? ''),
      sourceUrl: targetUrl,
      fellBackToMain: false
    };
  } catch (error) {
    if (error?.code === 'UPSTREAM_ERROR' && targetPath !== '/tz/list.psp') {
      const entry = await readMockRoute('PORTAL GET /tz/list.psp', { loginHint: LOGIN_HINT });
      return {
        html: typeof entry === 'string' ? entry : String(entry?.html ?? ''),
        sourceUrl: NOTICE_LIST_URL,
        fellBackToMain: true
      };
    }
    throw error;
  }
}
