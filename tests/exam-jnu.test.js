import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { JwxtClient, STUDENT_ROLE_ID, ensureJwxtRole } from '../src/lib/jwxt.js';
import { exportExamsIcs, listExamWeeks, listExams } from '../src/modules/exam.js';
import {
  extractJnuExamWeeks,
  matchExamWeekType,
  parseJnuExamRows
} from '../src/parsers/exam-parser.js';
import { buildExamIcs } from '../src/parsers/ics.js';

const SESSION_COOKIE = {
  name: 'MOD_AMP_AUTH',
  value: 'mock',
  domain: '.jnu.edu.cn',
  path: '/',
  expires: -1
};

function jnuExamRow(overrides = {}) {
  return {
    JASMC: '番禺教学大楼214室',
    KSSJMS: '2027-01-19 10:20-12:10(星期二)',
    BYBZ: '1',
    TSYYDM_DISPLAY: '',
    XH: '23000001',
    ZWH: '57',
    SFXYAPKS: '1',
    BZ: null,
    TSYYDM: null,
    KSMC: '(本)2026-2027学年 第1学期 期末考试',
    XNXQDM: '2026-2027-1',
    JASZB: '第十一列，第五行',
    KSFSJDMC: null,
    KSRQ: '2027-01-19',
    ZJJSXM: '张老师',
    KSDM: 'EXAM-2026-1-FINAL',
    XSBH: '23000001',
    KCM: '数据结构与算法',
    KCH: 'DCS201',
    ...overrides
  };
}

test('parseJnuExamRows normalizes JNU fields, sorts chronologically, and omits student IDs', () => {
  const rows = [
    jnuExamRow(),
    jnuExamRow({
      KCM: '大学英语',
      KCH: 'ENG101',
      ZJJSXM: '李老师',
      KSRQ: '2027-01-15',
      KSSJMS: '2027-01-15 10:20-12:10(星期五)',
      JASMC: null,
      ZWH: null,
      JASZB: null
    }),
    jnuExamRow({
      KCM: '高等数学Ⅰ',
      KCH: 'MATH101',
      ZJJSXM: '王老师',
      KSRQ: '2027-01-11',
      KSSJMS: '2027-01-11 14:30-16:30(星期一)',
      JASMC: '番禺教学大楼502室',
      ZWH: '12',
      JASZB: '第二列，第四行',
      BZ: '自带直尺'
    })
  ];

  const parsed = parseJnuExamRows(rows, { term: '2026-1' });
  assert.equal(parsed.length, 3);

  assert.deepEqual(parsed[0], {
    term: '2026-1',
    examWeekId: 'EXAM-2026-1-FINAL',
    examWeekName: '(本)2026-2027学年 第1学期 期末考试',
    courseName: '高等数学Ⅰ',
    courseCode: 'MATH101',
    teacher: '王老师',
    examDate: '2027-01-11',
    examTime: '14:30-16:30',
    examTimeText: '2027-01-11 14:30-16:30(星期一)',
    durationMinutes: 120,
    location: '番禺校区教学楼502室',
    seatNumber: '12',
    seatPosition: '第二列，第四行',
    examStage: '期末考试',
    examMode: null,
    weekday: 1,
    notes: '自带直尺'
  });

  assert.equal(parsed[1].examDate, '2027-01-15');
  assert.equal(parsed[1].weekday, 5);
  assert.equal(parsed[1].durationMinutes, 110);
  assert.equal(parsed[1].location, null);
  assert.equal(parsed[1].seatNumber, null);
  assert.equal(parsed[1].seatPosition, null);

  assert.equal(parsed[2].examDate, '2027-01-19');
  assert.equal(parsed[2].location, '番禺校区教学楼214室');
  assert.equal(parsed[2].weekday, 2);
  assert.equal(parsed[2].durationMinutes, 110);
  assert.equal(parsed[2].notes, null);

  for (const item of parsed) {
    assert.equal(Object.hasOwn(item, 'XH'), false);
    assert.equal(Object.hasOwn(item, 'XSBH'), false);
  }
});

test('extractJnuExamWeeks groups rows into exam batches sorted by startDate', () => {
  const weeks = extractJnuExamWeeks([
    jnuExamRow({ KSRQ: '2027-01-19' }),
    jnuExamRow({ KSRQ: '2027-01-11' }),
    jnuExamRow({
      KSDM: 'EXAM-2026-1-MID',
      KSMC: '(本)2026-2027学年 第1学期 期中考试',
      KSRQ: '2026-11-12',
      KSSJMS: '2026-11-12 08:00-09:50(星期四)'
    }),
    { KSDM: null, KSMC: null }
  ]);

  assert.deepEqual(weeks, [
    {
      examWeekId: 'EXAM-2026-1-MID',
      examWeekName: '(本)2026-2027学年 第1学期 期中考试',
      startDate: '2026-11-12',
      endDate: '2026-11-12',
      applyRange: null,
      examCount: 1
    },
    {
      examWeekId: 'EXAM-2026-1-FINAL',
      examWeekName: '(本)2026-2027学年 第1学期 期末考试',
      startDate: '2027-01-11',
      endDate: '2027-01-19',
      applyRange: null,
      examCount: 2
    }
  ]);
});

test('matchExamWeekType handles JNU exam names, aliases, whitespace, and casing', () => {
  const finalWeek = { examWeekName: '(本)2026-2027学年 第1学期 期末考试' };
  const makeupWeek = { examWeekName: '(本)2026-2027学年 第1学期 补考' };
  const deferredWeek = { examWeekName: '缓考安排' };
  const cetWeek = { examWeekName: 'CET 英语测试' };

  assert.equal(matchExamWeekType(finalWeek, '期末考试'), true);
  assert.equal(matchExamWeekType(finalWeek, ' 期末 '), true);
  assert.equal(matchExamWeekType(finalWeek, '期中'), false);
  assert.equal(matchExamWeekType(makeupWeek, '缓补考'), true);
  assert.equal(matchExamWeekType(deferredWeek, '缓补考'), true);
  assert.equal(matchExamWeekType(cetWeek, 'cet'), true);
});

test('exam module replays captured JNU dqxnxq, cxxsksap, and role bootstrap in real mode', async () => {
  const requests = [];
  const client = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (url.pathname.endsWith('/changeAppRole/studentWdksapApp/20200716150916600.do')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (url.pathname.endsWith('/modules/wdksap/dqxnxq.do')) {
        return new Response(JSON.stringify({
          code: '0',
          datas: {
            dqxnxq: {
              rows: [{ DM: '2026-2027-1', MC: '2026-2027学年 第1学期' }]
            }
          }
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({
        code: '0',
        datas: {
          cxxsksap: {
            rows: [jnuExamRow(), jnuExamRow({ KCM: '高等数学Ⅰ', KCH: 'MATH101', KSRQ: '2027-01-11', KSSJMS: '2027-01-11 14:30-16:30(星期一)' })]
          }
        }
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });

  await ensureJwxtRole(client, ['studentWdksapApp']);
  const examsResult = await listExams(client);
  assert.equal(examsResult.term, '2026-1');
  assert.equal(examsResult.count, 2);

  assert.equal(requests.length, 3);
  assert.equal(requests[0].url.pathname, `/jwapp/sys/funauthapp/api/changeAppRole/studentWdksapApp/${STUDENT_ROLE_ID}.do`);
  assert.equal(new URLSearchParams(requests[0].init.body).get('selectedRoleId'), STUDENT_ROLE_ID);

  assert.equal(requests[1].url.pathname, '/jwapp/sys/studentWdksapApp/modules/wdksap/dqxnxq.do');
  assert.equal(requests[1].init.body, '');
  assert.equal(requests[1].init.headers.Referer, 'https://jw.jnu.edu.cn/jwapp/sys/studentWdksapApp/*default/index.do#/wdksap');

  assert.equal(requests[2].url.pathname, '/jwapp/sys/studentWdksapApp/WdksapController/cxxsksap.do');
  assert.equal(requests[2].init.headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(requests[2].init.headers.Referer, 'https://jw.jnu.edu.cn/jwapp/sys/studentWdksapApp/*default/index.do#/wdksap');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(requests[2].init.body).get('requestParamStr')),
    { XNXQDM: '2026-2027-1', '*order': '-KSRQ,-KSSJMS' }
  );

  requests.length = 0;
  const weeksResult = await listExamWeeks(client, { term: '2026-1' });
  assert.equal(weeksResult.term, '2026-1');
  assert.equal(weeksResult.count, 1);
  assert.equal(weeksResult.examWeeks[0].examCount, 2);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.pathname, '/jwapp/sys/studentWdksapApp/WdksapController/cxxsksap.do');
});

test('exam module throws INVALID_ARGUMENT on unmatched filter and UPSTREAM_CHANGED on malformed payload', async () => {
  const validClient = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async () => new Response(JSON.stringify({
      code: '0',
      datas: { cxxsksap: { rows: [jnuExamRow()] } }
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  });

  await assert.rejects(
    () => listExams(validClient, { term: '2026-1', type: '不存在的批次' }),
    (error) => error.code === 'INVALID_ARGUMENT' && Array.isArray(error.details?.available) && error.details.available.length === 1
  );

  await assert.rejects(
    () => listExams(validClient, { term: '2026-1', weekId: 'NOPE' }),
    (error) => error.code === 'INVALID_ARGUMENT' && error.details?.available?.[0]?.examWeekId === 'EXAM-2026-1-FINAL'
  );

  const malformedClient = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async () => new Response(JSON.stringify({
      code: '0',
      datas: { unexpected: {} }
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  });

  await assert.rejects(
    () => listExams(malformedClient, { term: '2026-1' }),
    { code: 'UPSTREAM_CHANGED' }
  );
});

test('buildExamIcs formats timed exams, all-day fallback, alarms, escaping, and skips invalid entries', () => {
  const entries = [
    ...parseJnuExamRows([
      jnuExamRow({
        KCM: '高等数学Ⅰ',
        KCH: 'MATH101',
        ZJJSXM: '王老师',
        KSRQ: '2027-01-11',
        KSSJMS: '2027-01-11 14:30-16:30(星期一)',
        JASMC: '番禺教学大楼502室',
        ZWH: '12',
        JASZB: '第二列, 第四行; 靠窗',
        BZ: '自带直尺\\计算器\n提前15分钟入场'
      }),
      jnuExamRow({
        KCM: '大学英语期末考试',
        KCH: 'ENG101',
        ZJJSXM: '李老师',
        KSRQ: '2026-12-31',
        KSSJMS: null,
        JASMC: null,
        ZWH: null,
        JASZB: null
      }),
      jnuExamRow({
        KCM: '未安排课程',
        KCH: 'TBD101',
        KSRQ: null,
        KSSJMS: null
      })
    ], { term: '2026-1' }),
    {
      term: '2026-1',
      courseName: '错误日期课程',
      courseCode: 'BAD1',
      examDate: '2027-02-30',
      examTime: '09:00-11:00'
    },
    {
      term: '2026-1',
      courseName: '错误时间课程',
      courseCode: 'BAD2',
      examDate: '2027-01-12',
      examTime: '16:30-14:30'
    },
    {
      term: '2026-1',
      courseName: '跨午夜测试',
      courseCode: 'LATE1',
      examDate: '2027-01-31',
      examTime: '22:00-24:00',
      examStage: null
    },
    {
      term: '2026-1',
      courseName: '跨午夜测试',
      courseCode: 'LATE1',
      examDate: '2027-01-31',
      examTime: '22:00-24:00',
      examStage: null
    }
  ];

  const { ics, eventCount, skipped } = buildExamIcs(entries, {
    calendarName: 'JNU 2026-1 期末考试',
    alarmMinutes: 30
  });

  assert.equal(eventCount, 4);
  assert.equal(skipped.length, 3);
  assert.deepEqual(skipped.map((item) => item.reason), [
    'missing-exam-date',
    'invalid-exam-date',
    'invalid-exam-time'
  ]);

  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Shanghai\r\n/);
  assert.match(ics, /X-WR-CALNAME:JNU 2026-1 期末考试\r\n/);

  // Timed exam with seat, escaped punctuation, and VALARM
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20270111T143000\r\nDTEND;TZID=Asia\/Shanghai:20270111T163000\r\n/);
  assert.match(ics, /SUMMARY:高等数学Ⅰ（期末考试）\r\n/);
  assert.match(ics, /LOCATION:番禺校区教学楼502室 \(座位 12\)\r\n/);
  assert.match(ics, /座位位置: 第二列\\, 第四行\\; 靠窗/);
  assert.match(ics, /备注: 自带直尺\\\\计算器\\n提前15分钟入场/);
  assert.match(ics, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:考试提醒: 高等数学Ⅰ（期末考试）\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\n/);

  // Date-only all-day fallback across year boundary and non-duplicated summary stage
  assert.match(ics, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n/);
  assert.match(ics, /SUMMARY:大学英语期末考试\r\n/);
  assert.match(ics, /考试时间: 待定/);

  // 24:00 rolls to next day 00:00:00 and null examStage falls back to （考试）
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20270131T220000\r\nDTEND;TZID=Asia\/Shanghai:20270201T000000\r\n/);
  assert.match(ics, /SUMMARY:跨午夜测试（考试）\r\n/);

  // Duplicate entries receive unique UIDs and no student IDs leak into ICS
  const uids = [...ics.matchAll(/^UID:(.+)$/gm)].map((match) => match[1].trim());
  assert.equal(uids.length, 4);
  assert.equal(new Set(uids).size, 4);
  assert.equal(ics.includes('23000001'), false);

  // alarmMinutes = 0 omits VALARM
  const noAlarm = buildExamIcs([entries[0]], { alarmMinutes: 0 });
  assert.equal(noAlarm.ics.includes('BEGIN:VALARM'), false);
});

test('exportExamsIcs replays captured JNU endpoints, writes --out file, and validates --out', async () => {
  const requests = [];
  const client = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (url.pathname.endsWith('/modules/wdksap/dqxnxq.do')) {
        return new Response(JSON.stringify({
          code: '0',
          datas: { dqxnxq: { rows: [{ DM: '2026-2027-1' }] } }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        code: '0',
        datas: {
          cxxsksap: {
            rows: [
              jnuExamRow(),
              jnuExamRow({ KCM: '待定科目', KCH: 'TBD001', KSRQ: null, KSSJMS: null })
            ]
          }
        }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });

  await assert.rejects(
    () => exportExamsIcs(client, { out: '   ' }),
    { code: 'INVALID_ARGUMENT' }
  );
  assert.equal(requests.length, 0);

  const tempDir = await mkdtemp(join(tmpdir(), 'jnu-cli-exam-ics-'));
  try {
    const outPath = join(tempDir, 'nested', 'exams.ics');
    const saved = await exportExamsIcs(client, { type: '期末考试', alarm: 60, out: outPath });

    assert.equal(requests.length, 2);
    assert.equal(saved.term, '2026-1');
    assert.equal(saved.totalExams, 2);
    assert.equal(saved.eventCount, 1);
    assert.equal(saved.skippedCount, 1);
    assert.equal(saved.skipped[0].courseCode, 'TBD001');
    assert.equal(saved.skipped[0].reason, 'missing-exam-date');
    assert.equal(saved.alarmMinutes, 60);
    assert.equal(saved.file, outPath);
    assert.equal(Object.hasOwn(saved, 'ics'), false);

    const diskContent = await readFile(outPath, 'utf8');
    assert.match(diskContent, /SUMMARY:数据结构与算法（期末考试）/);
    assert.match(diskContent, /DTSTART;TZID=Asia\/Shanghai:20270119T102000/);
    assert.match(diskContent, /DTEND;TZID=Asia\/Shanghai:20270119T121000/);
    assert.match(diskContent, /LOCATION:番禺校区教学楼214室 \(座位 57\)/);
    assert.match(diskContent, /TRIGGER:-PT60M/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
