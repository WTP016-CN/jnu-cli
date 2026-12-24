import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CookieJar } from '../src/lib/cookies.js';
import { JwxtClient } from '../src/lib/jwxt.js';
import { run } from '../src/main.js';
import { listGrades } from '../src/modules/grade.js';
import { normalizeTerm } from '../src/modules/term.js';
import { weekOffset } from '../src/parsers/course-parser.js';
import { computeWeightedGpa, parseGradeRows } from '../src/parsers/grade-parser.js';
import { enforceActionCooldown } from '../src/lib/rate-limit.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');

async function invoke(args, env = {}) {
  const previous = {};
  const merged = { JNU_BACKEND: 'mock', JNU_MOCK_FILE: FIXTURE, ...env };
  for (const [key, value] of Object.entries(merged)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  let output = '';
  const stdout = new Writable({
    write(chunk, _enc, cb) {
      output += chunk.toString();
      cb();
    }
  });
  try {
    const code = await run(args, { stdout });
    return { code, body: JSON.parse(output) };
  } finally {
    process.exitCode = 0;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('parses JNU grade rows and skips missing grade points when computing GPA', () => {
  const rows = parseGradeRows([
    { KCM: 'A', KCH: 'A101', XF: '4', ZCJ: '92', JDF: '4.2', SFJG: '是' },
    { KCM: 'B', KCH: 'B101', XF: '5', ZCJ: '88', JDF: '3.8', SFJG: '是' },
    { KCM: 'P/F', KCH: 'P101', XF: '1', ZCJ: '合格', JDF: null, SFJG: '是' }
  ]);
  assert.equal(rows[0].courseName, 'A');
  assert.equal(rows[0].passed, true);
  assert.equal(rows[2].gradePoint, null);
  const summary = computeWeightedGpa(rows);
  assert.equal(summary.gradedCredits, 9);
  assert.equal(summary.weightedGpa, 3.978);
});

test('replays the captured JNU grade form and current-term endpoint', async () => {
  const requests = [];
  const client = new JwxtClient({
    state: {
      cookies: [{ name: 'JSESSIONID', value: 'mock', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }]
    },
    persist: false,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      const body = url.pathname.endsWith('cxdqxnxqhsygxnxq.do')
        ? { code: '0', datas: { rows: [{ XNXQDM: '2025-2026-3' }, { XNXQDM: '2026-2027-1' }] } }
        : { code: '0', datas: { xscjcx: { rows: [{ KCM: '课程', KCH: 'C1', XF: '2', ZCJ: '90', JDF: '4.0', XNXQDM: '2026-2027-1' }] } } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });

  const result = await listGrades(client);
  assert.equal(result.term, '2026-1');
  assert.equal(requests.length, 2);
  assert.match(requests[0].url.pathname, /cxdqxnxqhsygxnxq\.do$/);
  assert.equal(requests[0].init.body, '');
  assert.match(requests[1].url.pathname, /xscjcx\.do$/);
  assert.equal(requests[1].init.headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');

  const form = new URLSearchParams(requests[1].init.body);
  assert.equal(form.get('*order'), '-XNXQDM,-KCH,-KXH');
  assert.deepEqual(JSON.parse(form.get('querySetting'))[0], {
    name: 'XNXQDM',
    value: '2026-2027-1',
    linkOpt: 'and',
    builder: 'm_value_equal'
  });
});

test('normalizes both short and long term formats', () => {
  assert.equal(normalizeTerm('2025-1'), '2025-1');
  assert.equal(normalizeTerm('2025-2026-2'), '2025-2');
  assert.equal(normalizeTerm(undefined), 'current');
  assert.throws(() => normalizeTerm('2025-2027-1'), { code: 'INVALID_ARGUMENT' });
});

test('computes whole-week offset across week boundaries', () => {
  assert.equal(weekOffset(new Date(2026, 9, 23), new Date(2026, 9, 25)), 0); // Fri -> Sun same ISO week
  assert.equal(weekOffset(new Date(2026, 9, 23), new Date(2026, 9, 26)), 1); // Fri -> next Mon
});

test('cookie jar matches subdomains, paths, and Set-Cookie updates', () => {
  const jar = new CookieJar([
    { name: 'sid', value: 'v1', domain: '.jnu.edu.cn', path: '/jwapp' }
  ]);
  assert.equal(jar.header('https://jw.jnu.edu.cn/jwapp/sys/wdkb'), 'sid=v1');
  assert.equal(jar.header('https://jw.jnu.edu.cn/other'), '');
  jar.store('https://jw.jnu.edu.cn/jwapp/sys/wdkb', ['sid=v2; Path=/jwapp; HttpOnly']);
  assert.equal(jar.header('https://jw.jnu.edu.cn/jwapp/sys/wdkb'), 'sid=v2; sid=v1');
  jar.store('https://jw.jnu.edu.cn/jwapp/sys/wdkb', ['sid=v3; Domain=jnu.edu.cn; Path=/jwapp; HttpOnly']);
  assert.equal(jar.header('https://jw.jnu.edu.cn/jwapp/sys/wdkb'), 'sid=v2; sid=v3');
  assert.equal(jar.dirty, true);
});

test('CLI contract: JNU term, course, grade, and exam queries succeed against mock JWXT', async () => {
  const term = await invoke(['term', 'current']);
  assert.equal(term.code, 0);
  assert.equal(term.body.data.term, '2026-2027-1');
  assert.equal(term.body.data.label, '2026-2027 学年第一学期');
  assert.equal(term.body.data.currentWeek, 8);
  assert.equal(term.body.data.totalWeeks, 18);

  const courses = await invoke(['course', 'list', '--term', '2026-1', '--week', '8', '--raw']);
  assert.equal(courses.code, 0);
  assert.equal(courses.body.ok, true);
  assert.equal(courses.body.data.term, '2026-1');
  assert.equal(courses.body.data.week, 8);
  assert.equal(courses.body.data.currentWeek, 8);
  assert.equal(courses.body.data.count, 2);
  assert.equal(courses.body.data.courses[0].courseName, '高等数学');
  assert.equal(courses.body.data.courses[0].courseCode, 'MATH101');
  assert.equal(courses.body.data.courses[0].teacher, '张老师,李老师');
  assert.equal(courses.body.data.courses[0].location, '番禺校区教学楼201室');
  assert.equal(courses.body.data.courses[0].startSection, 1);
  assert.equal(courses.body.data.courses[0].endSection, 2);
  assert.equal(courses.body.data.courses[0].startTime, '08:30');
  assert.equal(courses.body.data.courses[0].endTime, '10:10');
  assert.equal(courses.body.data.courses[0].campus, '番禺校区');
  assert.equal(courses.body.data.raw[0].KCM, '高等数学');

  const monday = await invoke(['course', 'list', '--term', '2026-1', '--week', '8', '--weekday', '1']);
  assert.equal(monday.code, 0);
  assert.equal(monday.body.data.count, 1);
  assert.equal(monday.body.data.weekdayName, '周一');

  const now = new Date();
  const currentMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const mondayStr = `${currentMonday.getFullYear()}-${String(currentMonday.getMonth() + 1).padStart(2, '0')}-${String(currentMonday.getDate()).padStart(2, '0')}`;
  const today = await invoke(['course', 'today', '--date', mondayStr]);
  assert.equal(today.code, 0);
  assert.equal(today.body.data.date, mondayStr);
  assert.equal(today.body.data.weekday, 1);
  assert.equal(today.body.data.count, 1);
  assert.equal(today.body.data.courses[0].courseName, '高等数学');
  assert.equal(today.body.data.courses[0].location, '番禺校区教学楼201室');

  const grades = await invoke(['grade', 'list']);
  assert.equal(grades.code, 0);
  assert.equal(grades.body.data.term, '2026-1');
  assert.equal(grades.body.data.count, 3);
  assert.equal(grades.body.data.summary.computed.weightedGpa, 3.978);
  assert.equal(grades.body.data.summary.official, null);
  assert.equal(Object.hasOwn(grades.body.data.grades[0], 'PSCJ'), false);

  const rawGrades = await invoke(['grade', 'list', '--term', '2026-2027-1', '--raw']);
  assert.equal(rawGrades.code, 0);
  assert.equal(rawGrades.body.data.raw[0].PSCJ, '90');
  assert.equal(Object.hasOwn(rawGrades.body.data.grades[0], 'QMCJ'), false);

  const exams = await invoke(['exam', 'list', '--type', '期末考试']);
  assert.equal(exams.code, 0);
  assert.equal(exams.body.data.term, '2026-1');
  assert.equal(exams.body.data.count, 3);
  assert.equal(exams.body.data.exams[0].examDate, '2027-01-11');
  assert.equal(exams.body.data.exams[0].courseName, '高等数学Ⅰ');
  assert.equal(exams.body.data.exams[0].location, '番禺校区教学楼502室');
  assert.equal(exams.body.data.exams[0].seatNumber, '12');
  assert.equal(exams.body.data.exams[0].durationMinutes, 120);
  assert.equal(exams.body.data.exams[1].location, null);
  assert.equal(exams.body.data.exams[1].seatNumber, null);
  assert.equal(exams.body.data.exams[2].examDate, '2027-01-19');
  assert.equal(exams.body.data.exams[2].courseName, '数据结构与算法');
  assert.equal(exams.body.data.exams[2].location, '番禺校区教学楼214室');
  assert.equal(exams.body.data.exams[2].durationMinutes, 110);
});

test('CLI contract: returns structured LOGIN_REQUIRED when session is missing', async () => {
  const res = await invoke(['course', 'list'], { JNU_MOCK_LOGGED_OUT: '1' });
  assert.equal(res.code, 3);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'LOGIN_REQUIRED');
  assert.match(res.body.error.hint, /auth refresh/);
});

test('CLI contract: auth login/status use the verified JNU authentication endpoints', async () => {
  const login = await invoke(['auth', 'login']);
  assert.equal(login.code, 0);
  assert.equal(login.body.data.loggedIn, true);
  assert.equal(login.body.data.backend, 'mock');

  const status = await invoke(['auth', 'status']);
  assert.equal(status.code, 0);
  assert.equal(status.body.data.loggedIn, true);
  assert.equal(status.body.data.reason, 'jwxt-session-active');
  assert.equal(status.body.data.userId, '23000001');
  assert.equal(status.body.data.userName, '张三');
});

test('CLI contract: returns UNKNOWN_COMMAND and INVALID_ARGUMENT with exit code 2', async () => {
  const unknown = await invoke(['nope']);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.body.error.code, 'UNKNOWN_COMMAND');

  const badArg = await invoke(['course', 'list', '--week', 'zero']);
  assert.equal(badArg.code, 2);
  assert.equal(badArg.body.error.code, 'INVALID_ARGUMENT');
});

test('CLI contract: notice, completion, program, catalog, profile, and export-ics', async () => {
  const notices = await invoke(['notice', 'list', '--search', '交流']);
  assert.equal(notices.code, 0);
  assert.equal(notices.body.data.sourceUrl, 'https://www.jnu.edu.cn/tz/list.psp');
  assert.equal(notices.body.data.count, 1);
  assert.equal(notices.body.data.notices[0].department, '本科生院');

  const comp = await invoke(['completion', 'summary']);
  assert.equal(comp.code, 0);
  assert.equal(comp.body.data.overview.completionRate, 75.0);
  assert.equal(comp.body.data.overview.enrolledCredits, 18);
  assert.equal(comp.body.data.categories[0].categoryName, '通识教育必修课');

  const compCourses = await invoke(['completion', 'courses', '--search', '形势']);
  assert.equal(compCourses.code, 0);
  assert.equal(compCourses.body.data.count, 1);

  const prog = await invoke(['program', 'view']);
  assert.equal(prog.code, 0);
  assert.equal(prog.body.data.student.professionName, '计算机科学与技术');
  assert.equal(prog.body.data.totalCourses, 2);
  assert.equal(prog.body.data.courseGroups['通识教育必修课'].count, 1);

  const progSearch = await invoke(['program', 'search', '--grade', '2023']);
  assert.equal(progSearch.code, 0);
  assert.equal(progSearch.body.data.count, 2);
  assert.equal(progSearch.body.data.programs[0].programId, 'MOCK-PROG-001');

  const cat = await invoke(['catalog', 'search', '--name', '数据结构']);
  assert.equal(cat.code, 0);
  assert.equal(cat.body.data.count, 2);
  assert.equal(cat.body.data.courses[0].courseCode, 'DCS201');
  assert.equal(cat.body.data.courses[0].scheduleText, '1-16周 星期一 第1节-第2节 番禺校区教学楼201室');
  assert.equal(cat.body.data.courses[1].scheduleText, '1-16周 星期三 第3节-第4节 石牌校区教学楼104室');

  const prof = await invoke(['profile', 'view']);
  assert.equal(prof.code, 0);
  assert.equal(prof.body.data.profile.name, '张三');
  assert.equal(prof.body.data.profile.major, '计算机科学与技术');
  assert.deepEqual(prof.body.data.academicWarnings, []);

  const deferred = await invoke(['exam', 'deferred']);
  assert.equal(deferred.code, 0);
  assert.equal(deferred.body.data.window.enabled, true);
  assert.equal(deferred.body.data.count, 1);
  assert.equal(deferred.body.data.applications[0].courseCode, 'DCS201');
  assert.equal(deferred.body.data.applications[0].location, '番禺校区教学楼214室');

  const evStatus = await invoke(['eval', 'status']);
  assert.equal(evStatus.code, 0);
  assert.equal(evStatus.body.data.total, 2);
  assert.equal(evStatus.body.data.pending, 1);

  const evList = await invoke(['eval', 'list']);
  assert.equal(evList.code, 0);
  assert.equal(evList.body.data.count, 1);
  assert.equal(evList.body.data.evaluations[0].batchName, '26271课程评估');

  const ics = await invoke(['course', 'export-ics', '--term', '2026-1', '--week', '8', '--alarm', '15']);
  assert.equal(ics.code, 0);
  assert.equal(ics.body.data.eventCount, 2);
  assert.equal(ics.body.data.skippedCount, 0);
  assert.equal(ics.body.data.alarmMinutes, 15);
  assert.match(ics.body.data.ics, /BEGIN:VCALENDAR/);
  assert.match(ics.body.data.ics, /BEGIN:VTIMEZONE/);
  assert.match(ics.body.data.ics, /SUMMARY:高等数学/);
  assert.match(ics.body.data.ics, /LOCATION:番禺校区教学楼201室/);
  assert.match(ics.body.data.ics, /DTSTART;TZID=Asia\/Shanghai:20261026T083000/);
  assert.match(ics.body.data.ics, /DTEND;TZID=Asia\/Shanghai:20261026T101000/);
  assert.match(ics.body.data.ics, /TRIGGER:-PT15M/);

  const shipaiIcs = await invoke(['course', 'export-ics', '--term', '2026-1', '--week', '8', '--campus', '石牌校区']);
  assert.equal(shipaiIcs.code, 0);
  assert.equal(shipaiIcs.body.data.campus, '校本部/珠海校区');
  assert.match(shipaiIcs.body.data.ics, /DTSTART;TZID=Asia\/Shanghai:20261026T080000/);
  assert.match(shipaiIcs.body.data.ics, /DTEND;TZID=Asia\/Shanghai:20261026T094000/);

  const badCampus = await invoke(['course', 'export-ics', '--term', '2026-1', '--campus', '未知校区']);
  assert.equal(badCampus.code, 2);
  assert.equal(badCampus.body.error.code, 'INVALID_ARGUMENT');

  const examIcs = await invoke(['exam', 'export-ics', '--term', '2026-1', '--type', '期末考试', '--alarm', '45']);
  assert.equal(examIcs.code, 0);
  assert.equal(examIcs.body.command, 'exam export-ics');
  assert.equal(examIcs.body.data.term, '2026-1');
  assert.equal(examIcs.body.data.totalExams, 3);
  assert.equal(examIcs.body.data.eventCount, 3);
  assert.equal(examIcs.body.data.skippedCount, 0);
  assert.equal(examIcs.body.data.alarmMinutes, 45);
  assert.match(examIcs.body.data.ics, /BEGIN:VCALENDAR/);
  assert.match(examIcs.body.data.ics, /SUMMARY:高等数学Ⅰ（期末考试）/);
  assert.match(examIcs.body.data.ics, /DTSTART;TZID=Asia\/Shanghai:20270111T143000/);
  assert.match(examIcs.body.data.ics, /LOCATION:番禺校区教学楼502室 \(座位 12\)/);
  assert.match(examIcs.body.data.ics, /TRIGGER:-PT45M/);

  const examIcsDir = mkdtempSync(join(tmpdir(), 'jnu-cli-exam-ics-cli-'));
  try {
    const outFile = join(examIcsDir, 'exams.ics');
    const examIcsSaved = await invoke(['exam', 'export-ics', '--term', '2026-1', '--out', outFile]);
    assert.equal(examIcsSaved.code, 0);
    assert.equal(examIcsSaved.body.data.file, outFile);
    assert.equal(Object.hasOwn(examIcsSaved.body.data, 'ics'), false);
    assert.match(readFileSync(outFile, 'utf8'), /SUMMARY:数据结构与算法（期末考试）/);
  } finally {
    rmSync(examIcsDir, { recursive: true, force: true });
  }

  const badAlarm = await invoke(['exam', 'export-ics', '--alarm', '-1']);
  assert.equal(badAlarm.code, 2);
  assert.equal(badAlarm.body.error.code, 'INVALID_ARGUMENT');
});

test('CLI contract: library search & holdings and fee commands', async () => {
  const libAll = await invoke(['library', 'search', '--query', '算法导论']);
  assert.equal(libAll.code, 0);
  assert.equal(libAll.body.data.entryUrl, 'https://lib.jnu.edu.cn/');
  assert.equal(libAll.body.data.field, 'TKS');
  assert.equal(libAll.body.data.totalHits, 610632);
  assert.deepEqual(libAll.body.data.counts, { paper: 1458, electronic: 609174 });
  assert.equal(libAll.body.data.count, 2);
  assert.equal(libAll.body.data.items[1].docType, '期刊文献');
  assert.equal(libAll.body.data.items[1].journal, '兵工学报');

  const libSearch = await invoke(['library', 'search', '--query', '算法导论', '--campus', '番禺校区']);
  assert.equal(libSearch.code, 0);
  assert.equal(libSearch.body.data.count, 1);
  assert.equal(libSearch.body.data.items[0].docId, '2031000001001');
  assert.equal(libSearch.body.data.items[0].docType, '图书');
  assert.equal(libSearch.body.data.items[0].callNumber, 'TP301.6/126.2');
  assert.deepEqual(libSearch.body.data.items[0].campuses, ['番禺校区', '石牌校区']);
  assert.equal(
    libSearch.body.data.items[0].detailUrl,
    'https://lib.jnu.edu.cn/articlesearch/web_searchingDetail?id=2031000001001'
  );

  const libHoldings = await invoke(['library', 'holdings', '--doc', '001011438', '--available']);
  assert.equal(libHoldings.code, 0);
  assert.equal(libHoldings.body.data.count, 1);
  assert.equal(libHoldings.body.data.items[0].barcode, 'A1801623');
  assert.equal(libHoldings.body.data.items[0].status, '在架上');

  const unpaid = await invoke(['fee', 'unpaid']);
  assert.equal(unpaid.code, 0);
  assert.equal(unpaid.body.data.entryUrl, 'https://cw.jnu.edu.cn/fee/PayList.html');
  assert.equal(unpaid.body.data.count, 1);
  assert.equal(unpaid.body.data.items[0].feeName, '高等学校住宿费');
  assert.equal(unpaid.body.data.items[0].unpaidAmount, 1800);

  const allBills = await invoke(['fee', 'unpaid', '--include-paid']);
  assert.equal(allBills.code, 0);
  assert.equal(allBills.body.data.count, 2);
  assert.equal(allBills.body.data.totalPaid, 6850);
  assert.equal(allBills.body.data.totalUnpaid, 1800);

  const paid = await invoke(['fee', 'paid']);
  assert.equal(paid.code, 0);
  assert.equal(paid.body.data.count, 2);
  assert.equal(paid.body.data.totalAmount, 7310);
  assert.equal(paid.body.data.records[0].feeName, '高等学校学费');

  const orders = await invoke(['fee', 'orders', '--status', '已支付']);
  assert.equal(orders.code, 0);
  assert.equal(orders.body.data.count, 1);
  assert.equal(orders.body.data.orders[0].orderNo, '20260901000000001');
});

test('anti-high-frequency rate limiter rejects a repeated action inside its cooldown', async () => {
  const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-rl-'));
  const prevHome = process.env.JNU_CLI_HOME;
  const prevForce = process.env.JNU_FORCE_RATE_LIMIT;
  process.env.JNU_CLI_HOME = tempHome;
  process.env.JNU_FORCE_RATE_LIMIT = '1';
  try {
    await enforceActionCooldown('test.action', 5000);
    await assert.rejects(() => enforceActionCooldown('test.action', 5000), { code: 'RATE_LIMITED' });
  } finally {
    if (prevHome === undefined) delete process.env.JNU_CLI_HOME;
    else process.env.JNU_CLI_HOME = prevHome;
    if (prevForce === undefined) delete process.env.JNU_FORCE_RATE_LIMIT;
    else process.env.JNU_FORCE_RATE_LIMIT = prevForce;
  }
});

