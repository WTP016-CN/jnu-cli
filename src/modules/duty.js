import { invalidArgument } from '../lib/errors.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import { notCaptured } from '../lib/not-captured.js';
import { DUTY_LIST_URL, parseDutyRosterHtml, parseDutyScheduleListHtml } from '../parsers/duty-parser.js';

export { DUTY_LIST_URL };

const NOT_CAPTURED_HINT = 'Open https://www.jnu.edu.cn/2017sjgdwzbhz/list.psp directly (which auto-redirects to unified auth) and capture the authenticated list and roster HTML pages with `dev capture --service duty --include-html`.';

export async function listDutySchedules({ search, page = 1, limit = 20, raw = false } = {}) {
  if (!isMockMode()) {
    throw notCaptured('www.jnu.edu.cn/2017sjgdwzbhz/list.psp holiday duty roster', NOT_CAPTURED_HINT);
  }

  const html = await readMockRoute('PORTAL GET /2017sjgdwzbhz/list.psp', {
    loginHint: `Open ${DUTY_LIST_URL} directly or run \`jnu-cli auth login\` first.`
  });
  const parsed = parseDutyScheduleListHtml(typeof html === 'string' ? html : String(html?.html ?? ''));

  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = keyword
    ? parsed.filter((item) => String(item.title ?? '').toLowerCase().includes(keyword))
    : parsed;

  const offset = (page - 1) * limit;
  const sliced = filtered.slice(offset, offset + limit);
  return {
    sourceUrl: DUTY_LIST_URL,
    page,
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    schedules: sliced,
    ...(raw ? { raw: html } : {})
  };
}

export async function viewDutyRoster({ id, unit, teacher, search, limit = 100, raw = false } = {}) {
  if (!isMockMode()) {
    throw notCaptured('www.jnu.edu.cn/2017sjgdwzbhz/list.psp holiday duty roster', NOT_CAPTURED_HINT);
  }

  const listHtml = await readMockRoute('PORTAL GET /2017sjgdwzbhz/list.psp', {
    loginHint: `Open ${DUTY_LIST_URL} directly or run \`jnu-cli auth login\` first.`
  });
  const schedules = parseDutyScheduleListHtml(typeof listHtml === 'string' ? listHtml : String(listHtml?.html ?? ''));
  const selected = id ? schedules.find((item) => item.id === id) : schedules[0];
  const scheduleId = id ?? selected?.id;
  if (!scheduleId) {
    throw invalidArgument('No holiday duty schedule id could be resolved.');
  }

  const detailHtml = await readMockRoute(`PORTAL GET /2017sjgdwzbhz/detail/${scheduleId}`, {
    loginHint: `Open ${DUTY_LIST_URL} directly or run \`jnu-cli auth login\` first.`
  });
  const parsed = parseDutyRosterHtml(typeof detailHtml === 'string' ? detailHtml : String(detailHtml?.html ?? ''));

  const unitFilter = unit ? String(unit).trim().toLowerCase() : null;
  const teacherFilter = teacher ? String(teacher).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;

  const filtered = parsed.filter((entry) => {
    if (unitFilter && !String(entry.unit ?? '').toLowerCase().includes(unitFilter)) return false;
    if (teacherFilter && !String(entry.teacher ?? '').toLowerCase().includes(teacherFilter)) return false;
    if (keyword) {
      const haystack = `${entry.unit ?? ''} ${entry.date ?? ''} ${entry.teacher ?? ''} ${entry.phone ?? ''} ${entry.location ?? ''} ${entry.remark ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    sourceUrl: DUTY_LIST_URL,
    scheduleId,
    ...(selected?.title ? { title: selected.title } : {}),
    ...(selected?.url ? { detailUrl: selected.url } : {}),
    ...(unit ? { unit } : {}),
    ...(teacher ? { teacher } : {}),
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    entries: sliced,
    ...(raw ? { raw: detailHtml } : {})
  };
}
