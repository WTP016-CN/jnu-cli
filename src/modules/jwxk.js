import { isMockMode, readMockRoute } from '../lib/mock.js';
import { notCaptured } from '../lib/not-captured.js';
import { parseJwxkCourses, parseJwxkRounds } from '../parsers/jwxk-parser.js';

export const JWXK_URL = 'https://jwxk.jnu.edu.cn';

const NOT_CAPTURED_HINT = 'Open https://jwxk.jnu.edu.cn directly (auto-redirects to unified auth) and capture read-only endpoints with `dev capture --service jwxk`.';
const LOGIN_HINT = `Open ${JWXK_URL} directly or run \`jnu-cli auth login\` first.`;

export async function listJwxkRounds({ raw = false } = {}) {
  assertCaptured('course selection rounds');
  const payload = await readMockRoute('JWXK GET /rounds', { loginHint: LOGIN_HINT });
  const rounds = parseJwxkRounds(payload);
  return {
    entryUrl: JWXK_URL,
    count: rounds.length,
    rounds,
    ...(raw ? { raw: payload } : {})
  };
}

export async function listSelectedCourses({ roundId, raw = false } = {}) {
  assertCaptured('selected courses');
  const payload = await readMockRoute('JWXK GET /selected', { loginHint: LOGIN_HINT });
  const courses = parseJwxkCourses(payload);
  return {
    entryUrl: JWXK_URL,
    ...(roundId ? { roundId } : {}),
    count: courses.length,
    courses,
    ...(raw ? { raw: payload } : {})
  };
}

export async function listSelectableCourses({ roundId, search, category, campus, limit = 30, raw = false } = {}) {
  assertCaptured('selectable courses');
  const payload = await readMockRoute('JWXK GET /courses', { loginHint: LOGIN_HINT });
  const parsed = parseJwxkCourses(payload);

  const categoryFilter = category ? String(category).trim().toLowerCase() : null;
  const campusFilter = campus ? String(campus).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;

  const filtered = parsed.filter((course) => {
    if (categoryFilter && !String(course.category ?? '').toLowerCase().includes(categoryFilter)) return false;
    if (campusFilter && !String(course.campus ?? '').toLowerCase().includes(campusFilter)) return false;
    if (keyword) {
      const haystack = `${course.courseCode ?? ''} ${course.courseName ?? ''} ${course.teacher ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    entryUrl: JWXK_URL,
    ...(roundId ? { roundId } : {}),
    ...(category ? { category } : {}),
    ...(campus ? { campus } : {}),
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    courses: sliced,
    ...(raw ? { raw: payload } : {})
  };
}

function assertCaptured(action) {
  if (isMockMode()) return;
  throw notCaptured(`jwxk.jnu.edu.cn course selection (${action})`, NOT_CAPTURED_HINT);
}
