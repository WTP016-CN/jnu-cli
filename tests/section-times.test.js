import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { JwxtClient } from '../src/lib/jwxt.js';
import { exportCoursesIcs, listCourses } from '../src/modules/course.js';
import { buildCourseIcs, normalizeSectionTimes } from '../src/parsers/ics.js';
import {
  JNU_CAMPUS_SCHEDULES,
  resolveCampusSchedule,
  resolveCampusScheduleKey,
  resolveSectionTimeRange
} from '../src/parsers/section-times.js';

const SESSION_COOKIE = {
  name: 'MOD_AMP_AUTH',
  value: 'mock',
  domain: '.jnu.edu.cn',
  path: '/',
  expires: -1
};

test('official JNU campus section schedules match the five-campus timetable', () => {
  const shipaiExpected = [
    [1, '08:00', '08:45'],
    [2, '08:55', '09:40'],
    [3, '10:00', '10:45'],
    [4, '10:55', '11:40'],
    [5, '12:40', '13:25'],
    [6, '13:35', '14:20'],
    [7, '14:30', '15:15'],
    [8, '15:25', '16:10'],
    [9, '16:20', '17:05'],
    [10, '17:15', '18:00'],
    [11, '19:00', '19:45'],
    [12, '19:55', '20:40'],
    [13, '20:50', '21:35']
  ];
  for (const [sec, startTime, endTime] of shipaiExpected) {
    assert.deepEqual(JNU_CAMPUS_SCHEDULES['shipai-zhuhai'].sections[sec], { startTime, endTime });
  }

  const panyuHuawenExpected = [
    [1, '08:30', '09:15'],
    [2, '09:25', '10:10'],
    [3, '10:30', '11:15'],
    [4, '11:25', '12:10'],
    [5, '13:05', '13:50'],
    [6, '14:00', '14:45'],
    [7, '14:55', '15:40'],
    [8, '15:50', '16:35'],
    [9, '16:45', '17:30'],
    [10, '18:30', '19:15'],
    [11, '19:25', '20:10'],
    [12, '20:20', '21:05']
  ];
  for (const [sec, startTime, endTime] of panyuHuawenExpected) {
    assert.deepEqual(JNU_CAMPUS_SCHEDULES['huawen-panyu'].sections[sec], { startTime, endTime });
  }
  assert.equal(JNU_CAMPUS_SCHEDULES['huawen-panyu'].sections[13], undefined);

  const shenzhenExpected = [
    [1, '08:00', '08:45'],
    [2, '08:55', '09:40'],
    [3, '10:00', '10:45'],
    [4, '10:55', '11:40'],
    [5, '13:30', '14:15'],
    [6, '14:25', '15:10'],
    [7, '15:20', '16:05'],
    [8, '16:15', '17:00'],
    [9, '18:00', '18:45'],
    [10, '18:55', '19:40'],
    [11, '19:50', '20:35'],
    [12, '20:45', '21:30']
  ];
  for (const [sec, startTime, endTime] of shenzhenExpected) {
    assert.deepEqual(JNU_CAMPUS_SCHEDULES.shenzhen.sections[sec], { startTime, endTime });
  }
  assert.equal(JNU_CAMPUS_SCHEDULES.shenzhen.sections[13], undefined);
});

test('campus schedule resolution handles aliases, normalized locations, and excludes 北京华文学院', () => {
  for (const label of ['石牌校区', '校本部', '石牌', '珠海校区', '珠海']) {
    assert.equal(resolveCampusScheduleKey(label), 'shipai-zhuhai');
  }
  for (const label of ['华文校区', '华文学院', '广园东校区', '广园东', '番禺校区', '番禺']) {
    assert.equal(resolveCampusScheduleKey(label), 'huawen-panyu');
  }
  for (const label of ['深圳校区', '深圳', '深圳旅游学院']) {
    assert.equal(resolveCampusScheduleKey(label), 'shenzhen');
  }

  assert.equal(resolveCampusScheduleKey('北京华文学院'), null);
  assert.equal(resolveCampusScheduleKey('北京华文学院301室'), null);
  assert.equal(resolveCampusSchedule({ location: '广园东校区第一教学楼201室' })?.key, 'huawen-panyu');
  assert.equal(resolveCampusSchedule({ location: '珠海校区教学楼205室' })?.key, 'shipai-zhuhai');
  assert.equal(resolveCampusSchedule({ location: '深圳校区教学楼A104室' })?.key, 'shenzhen');
  assert.equal(resolveCampusSchedule({ location: '未知地点' }), null);
  assert.equal(resolveCampusSchedule({ location: '未知地点', fallback: true })?.key, 'shipai-zhuhai');

  // Section 13 only exists on 校本部/珠海校区
  assert.deepEqual(resolveSectionTimeRange(11, 13, { campus: '石牌校区' }), {
    startTime: '19:00',
    endTime: '21:35',
    scheduleKey: 'shipai-zhuhai'
  });
  assert.equal(resolveSectionTimeRange(11, 13, { campus: '番禺校区' }), null);
  assert.equal(resolveSectionTimeRange(11, 13, { campus: '广园东校区' }), null);
  assert.equal(resolveSectionTimeRange(11, 13, { campus: '深圳校区' }), null);

  // normalizeSectionTimes defaults to 13-section 校本部/珠海 schedule and honors campus option
  const defaultTimes = normalizeSectionTimes();
  assert.deepEqual(defaultTimes[13], { startTime: '20:50', endTime: '21:35' });
  const huawenTimes = normalizeSectionTimes(undefined, { campus: '广园东校区' });
  assert.deepEqual(huawenTimes[1], { startTime: '08:30', endTime: '09:15' });
  assert.deepEqual(huawenTimes[10], { startTime: '18:30', endTime: '19:15' });
});

test('buildCourseIcs uses per-campus JNU schedules, VTIMEZONE, alarm, UID dedup, and skips invalid entries', () => {
  const entries = [
    {
      term: '2026-1',
      week: 8,
      weekday: 1,
      date: '2026-10-26',
      startSection: 1,
      endSection: 2,
      sections: '1-2',
      courseName: '高等数学',
      classCode: '01',
      teacher: '张老师',
      campus: '番禺校区',
      location: '番禺校区教学楼201室'
    },
    {
      term: '2026-1',
      week: 8,
      weekday: 2,
      date: '2026-10-27',
      startSection: 5,
      endSection: 6,
      sections: '5-6',
      courseName: '华文写作',
      classCode: '02',
      teacher: '陈老师',
      campus: '广园东校区',
      location: '广园东校区第1教学楼301室'
    },
    {
      term: '2026-1',
      week: 8,
      weekday: 3,
      date: '2026-10-28',
      startSection: 9,
      endSection: 10,
      sections: '9-10',
      courseName: '旅游管理',
      classCode: '03',
      teacher: '李老师',
      campus: '深圳校区',
      location: '深圳校区教学楼301室'
    },
    {
      term: '2026-1',
      week: 8,
      weekday: 4,
      date: '2026-10-29',
      startSection: 11,
      endSection: 13,
      sections: '11-13',
      courseName: '大学物理实验',
      classCode: '04',
      teacher: '王老师',
      campus: '珠海校区',
      location: '珠海校区实验楼A区201室'
    },
    // Duplicate entry to verify UID deduplication
    {
      term: '2026-1',
      week: 8,
      weekday: 4,
      date: '2026-10-29',
      startSection: 11,
      endSection: 13,
      sections: '11-13',
      courseName: '大学物理实验',
      classCode: '04',
      teacher: '王老师',
      campus: '珠海校区',
      location: '珠海校区实验楼A区201室'
    },
    // Out-of-range section for 番禺校区 (no section 13)
    {
      term: '2026-1',
      week: 8,
      weekday: 5,
      date: '2026-10-30',
      startSection: 12,
      endSection: 13,
      sections: '12-13',
      courseName: '异常节次课',
      campus: '番禺校区'
    },
    // Invalid calendar date
    {
      term: '2026-1',
      week: 8,
      weekday: 6,
      date: '2026-02-30',
      startSection: 1,
      endSection: 2,
      sections: '1-2',
      courseName: '无效日期课',
      campus: '石牌校区'
    }
  ];

  const { ics, eventCount, skipped } = buildCourseIcs(entries, { alarmMinutes: 15 });
  assert.equal(eventCount, 5);
  assert.equal(skipped.length, 2);
  assert.deepEqual(skipped.map((item) => item.reason), ['unsupported-section', 'invalid-date']);

  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Shanghai\r\n/);
  // 番禺校区 1-2: 08:30-10:10
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20261026T083000\r\nDTEND;TZID=Asia\/Shanghai:20261026T101000\r\n/);
  // 广园东(华文)校区 5-6: 13:05-14:45
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20261027T130500\r\nDTEND;TZID=Asia\/Shanghai:20261027T144500\r\n/);
  // 深圳校区 9-10: 18:00-19:40
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20261028T180000\r\nDTEND;TZID=Asia\/Shanghai:20261028T194000\r\n/);
  // 珠海校区 11-13: 19:00-21:35
  assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20261029T190000\r\nDTEND;TZID=Asia\/Shanghai:20261029T213500\r\n/);
  assert.match(ics, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:上课提醒: 高等数学\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\n/);

  const uids = [...ics.matchAll(/^UID:(.+)$/gm)].map((match) => match[1].trim());
  assert.equal(uids.length, 5);
  assert.equal(new Set(uids).size, 5);

  // Explicit campus override forces all entries onto that campus's bell schedule
  const overridden = buildCourseIcs([entries[0]], { campus: '石牌校区', alarmMinutes: 0 });
  assert.match(overridden.ics, /DTSTART;TZID=Asia\/Shanghai:20261026T080000\r\nDTEND;TZID=Asia\/Shanghai:20261026T094000\r\n/);
  assert.equal(overridden.ics.includes('BEGIN:VALARM'), false);
});

test('course module resolves current term from cxdqxnxqhsygxnxq.do and validates exportCoursesIcs options', async () => {
  const requests = [];
  const client = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async (url) => {
      requests.push(url.pathname);
      if (url.pathname.endsWith('/cxdqxnxqhsygxnxq.do')) {
        return new Response(JSON.stringify({
          code: '0',
          datas: { cxdqxnxqhsygxnxq: { rows: [{ XNXQDM: '2025-2026-2' }] } }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.pathname.endsWith('/dqzc.do')) {
        return new Response(JSON.stringify({
          code: '0',
          datas: { rows: [{ ZC: '4', XQJ: '2' }] }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.pathname.endsWith('/cxxljc.do')) {
        return new Response(JSON.stringify({
          code: '0',
          datas: { rows: [{ ZZC: '18', XQKSRQ: '2026-03-02' }] }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        code: '0',
        datas: {
          xskcb: {
            rows: [
              {
                KCM: '操作系统',
                KCH: 'CS301',
                KXH: '01',
                JXBID: 'CS301-01',
                SKXQ: '1',
                KSJC: '5',
                JSJC: '6',
                SKJS: '赵老师',
                JASMC: '华文第1教楼205',
                SKZC: '111111111111111100',
                XXXQDM_DISPLAY: '华文校区'
              }
            ]
          }
        }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });

  // Validation fails before any network call
  await assert.rejects(() => exportCoursesIcs(client, { out: '   ' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(() => exportCoursesIcs(client, { campus: '不存在校区' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(requests.length, 0);

  // listCourses resolves current term from verified JWXT endpoint (2025-2), not local clock
  const listed = await listCourses(client);
  assert.equal(listed.term, '2025-2');
  assert.equal(listed.week, 4);
  assert.equal(listed.courses[0].startTime, '13:05');
  assert.equal(listed.courses[0].endTime, '14:45');
  assert.equal(listed.courses[0].location, '广园东校区第1教学楼205室');
  assert.ok(requests.some((p) => p.endsWith('/cxdqxnxqhsygxnxq.do')));

  // exportCoursesIcs writes file with campus override & alarm
  const dir = await mkdtemp(join(tmpdir(), 'jnu-cli-course-ics-'));
  try {
    const outPath = join(dir, 'schedule.ics');
    const exported = await exportCoursesIcs(client, {
      week: 4,
      campus: '深圳校区',
      alarm: 20,
      out: outPath
    });
    assert.equal(exported.term, '2025-2');
    assert.equal(exported.campus, '深圳校区');
    assert.equal(exported.alarmMinutes, 20);
    assert.equal(exported.skippedCount, 0);
    assert.equal(exported.file, outPath);
    const ics = await readFile(outPath, 'utf8');
    // Week 4 Monday from 2026-03-02 is 2026-03-23; 深圳校区 5-6节 = 13:30-15:10
    assert.match(ics, /DTSTART;TZID=Asia\/Shanghai:20260323T133000\r\nDTEND;TZID=Asia\/Shanghai:20260323T151000\r\n/);
    assert.match(ics, /TRIGGER:-PT20M/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
