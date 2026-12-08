import { isMockMode, readMockRoute } from '../lib/mock.js';
import { notCaptured } from '../lib/not-captured.js';
import { NOTICE_LIST_URL, parseNoticeListHtml } from '../parsers/notice-parser.js';

export { NOTICE_LIST_URL };

export async function listNotices({ department, search, page = 1, limit = 20, raw = false } = {}) {
  if (!isMockMode()) {
    throw notCaptured(
      'www.jnu.edu.cn/tz/list.psp campus notices',
      'Open https://www.jnu.edu.cn/tz/list.psp directly (which auto-redirects to unified auth) and capture the authenticated HTML page with `dev capture --service notice --include-html`.'
    );
  }

  const html = await readMockRoute('PORTAL GET /tz/list.psp', {
    loginHint: `Open ${NOTICE_LIST_URL} directly or run \`jnu-cli auth login\` first.`
  });
  const parsed = parseNoticeListHtml(typeof html === 'string' ? html : String(html?.html ?? ''));

  const deptFilter = department ? String(department).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.filter((item) => {
    if (deptFilter && !String(item.department ?? '').toLowerCase().includes(deptFilter)) return false;
    if (keyword) {
      const haystack = `${item.title ?? ''} ${item.department ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const offset = (page - 1) * limit;
  const sliced = filtered.slice(offset, offset + limit);
  return {
    sourceUrl: NOTICE_LIST_URL,
    page,
    ...(department ? { department } : {}),
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    notices: sliced,
    ...(raw ? { raw: html } : {})
  };
}
