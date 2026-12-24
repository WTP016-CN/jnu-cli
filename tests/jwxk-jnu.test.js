import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exitCodeFor } from '../src/lib/errors.js';
import { run } from '../src/main.js';
import {
  checkJwxkEnvelope,
  getJwxkClassDetail,
  listJwxkRounds,
  listSelectableCourses,
  listSelectedCourses
} from '../src/modules/jwxk.js';
import {
  JWXK_CAMPUS_MAP,
  JWXK_TAB_TYPES,
  parseJwxkClassDetail,
  parseJwxkCourses,
  parseJwxkRounds,
  parseJwxkStudentContext,
  resolveJwxkCampusCode,
  resolveJwxkTabType,
  sanitizeJwxkRaw
} from '../src/parsers/jwxk-parser.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');
const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-jwxk-'));

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

async function invoke(args, env = {}) {
  const previous = {};
  const merged = {
    JNU_BACKEND: 'mock',
    JNU_MOCK_FILE: FIXTURE,
    JNU_CLI_HOME: tempHome,
    ...env
  };
  for (const [key, value] of Object.entries(merged)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  let output = '';
  const stdout = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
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

function makeStudentPayload(overrides = {}) {
  return {
    code: '1',
    msg: '查询成功',
    data: {
      code: '2026000001',
      number: '2026000001',
      name: '测试同学',
      engName: 'Test Student',
      campus: '2',
      campusName: '番禺校区',
      collegeName: '信息科学技术学院',
      departmentName: '计算机科学与技术',
      grade: '2026',
      totalCredit: 26,
      limitElective: '999,26',
      loginTime: '2026-12-23 09:00:00',
      lastVisitTime: '2026-12-23 09:05:00',
      electiveBatchList: [
        {
          code: 'MOCK-ROUND-MAIN-02',
          name: '2026-2027学年第二学期正选（番禺校区）',
          engName: '2026-2027 Term 2 Main Selection',
          schoolTerm: '2026-2027-2',
          schoolTermName: '2026-2027学年 第2学期',
          typeCode: '02',
          typeName: '正选',
          tacticCode: '01',
          tacticName: '可选可退',
          batchType: '01',
          beginTime: '2027-02-20 09:00:00',
          endTime: '2027-02-25 17:00:00',
          currentTime: '2027-02-21 10:00:00',
          weekRange: '1-16',
          isOpen: '1',
          active: '1',
          isInit: '1',
          canSelect: '1',
          noSelectReason: null,
          displayTJKC: '1',
          displayFANKC: '1',
          displayFAWKC: '0',
          displayCXKC: '0',
          displayTYKC: '0',
          displayXGXK: '1',
          displayFX: '0',
          displayALLKC: '1'
        },
        {
          code: 'MOCK-ROUND-PRE-01',
          name: '2026-2027学年第二学期预选（通识选修）',
          engName: '2026-2027 Term 2 Pre-Selection',
          schoolTerm: '2026-2027-2',
          schoolTermName: '2026-2027学年 第2学期',
          typeCode: '01',
          typeName: '预选',
          tacticCode: '01',
          tacticName: '志愿选课',
          batchType: '01',
          beginTime: '2027-01-05 09:00:00',
          endTime: '2027-01-09 17:00:00',
          currentTime: '2027-01-06 10:00:00',
          weekRange: '1-16',
          isOpen: '1',
          active: '1',
          isInit: '1',
          canSelect: '1',
          noSelectReason: null,
          displayTJKC: '0',
          displayFANKC: '0',
          displayFAWKC: '0',
          displayCXKC: '0',
          displayTYKC: '0',
          displayXGXK: '1',
          displayFX: '0',
          displayALLKC: '0'
        },
        {
          code: 'MOCK-ROUND-SHP-03',
          name: '2026-2027学年第二学期正选（石牌校区）',
          engName: '2026-2027 Term 2 Shipai Selection',
          schoolTerm: '2026-2027-2',
          schoolTermName: '2026-2027学年 第2学期',
          typeCode: '02',
          typeName: '正选',
          tacticCode: '01',
          tacticName: '可选可退',
          batchType: '01',
          beginTime: '2027-02-20 09:00:00',
          endTime: '2027-02-25 17:00:00',
          currentTime: '2027-02-21 10:00:00',
          weekRange: '1-16',
          isOpen: '1',
          active: '1',
          isInit: '1',
          canSelect: '0',
          noSelectReason: '不在选课轮次范围内',
          displayTJKC: '1',
          displayFANKC: '1',
          displayFAWKC: '0',
          displayCXKC: '0',
          displayTYKC: '0',
          displayXGXK: '0',
          displayFX: '0',
          displayALLKC: '0'
        }
      ],
      ...overrides
    }
  };
}

function makeGroupedCoursesPayload() {
  return {
    code: '1',
    msg: '查询成功',
    totalCount: 2,
    dataList: [
      {
        courseNumber: 'DCS201',
        courseName: '数据结构与算法',
        engCourseName: 'Data Structures and Algorithms',
        departmentName: '信息科学技术学院',
        credit: 4,
        hours: 64,
        courseNatureName: '必修',
        typeName: '专业必修',
        type: 'TJKC',
        selected: true,
        number: 2,
        tcList: [
          {
            teachingClassID: '2627200001',
            courseIndex: '01',
            teacherName: '张老师',
            campus: '2',
            campusName: '番禺校区',
            teachingPlace: '1-16周 星期一 第1-2节 番禺教学大楼201室',
            classCapacity: 80,
            numberOfSelected: 76,
            numberOfFirstVolunteer: 76,
            isFull: '0',
            isConflict: '0',
            conflictDesc: null,
            examTypeName: '闭卷笔试',
            examTime: '18周 星期二 10:20-12:10',
            isMooc: '0',
            teachLanguageName: '中文',
            extInfo: '无',
            courseUrl: '无',
            isChoose: '1',
            chooseVolunteer: null
          },
          {
            teachingClassID: '2627200002',
            courseIndex: '02',
            teacherName: '李老师',
            campus: '0',
            campusName: '石牌校区',
            teachingPlace: '1-16周 星期二 第3-4节 校本部教学大楼302室',
            classCapacity: 80,
            numberOfSelected: 80,
            numberOfFirstVolunteer: 80,
            isFull: '1',
            isConflict: '1',
            conflictDesc: '与已选课程时间冲突',
            examTypeName: '闭卷笔试',
            examTime: '18周 星期二 10:20-12:10',
            isMooc: '0',
            teachLanguageName: '中文',
            extInfo: '无',
            courseUrl: '无',
            isChoose: '0',
            chooseVolunteer: null
          }
        ]
      }
    ]
  };
}

function makeFlatPublicCoursesPayload() {
  return {
    code: '1',
    msg: '查询成功',
    totalCount: 2,
    dataList: [
      {
        teachingClassID: '2627200091',
        courseNumber: 'GEN305',
        courseName: '人工智能通识课',
        engCourseName: 'General Education in AI',
        courseIndex: '02',
        teacherName: '王老师',
        department: '0008',
        departmentName: '信息科学技术学院',
        campus: '2',
        campusName: '番禺校区',
        credit: 2,
        hours: 32,
        teachingPlace: '1-16周 星期三 第5-6节 番禺教学大楼305室',
        classCapacity: 120,
        numberOfSelected: 95,
        numberOfFirstVolunteer: 112,
        isFull: '0',
        isConflict: '0',
        conflictDesc: null,
        courseNatureName: '选修',
        courseTypeName: '通识教育选修课',
        publicCourseType: '02',
        publicCourseTypeName: '科学技术类',
        examTypeName: '论文',
        examTime: null,
        isMooc: '0',
        isPublicCourse: '1',
        teachLanguageName: '中文',
        extInfo: '无',
        courseUrl: '无',
        chooseVolunteer: 1,
        isChoose: '1'
      },
      {
        teachingClassID: '2627200092',
        courseNumber: 'ART201',
        courseName: '岭南音乐鉴赏',
        engCourseName: 'Lingnan Music Appreciation',
        courseIndex: '01',
        teacherName: '周老师',
        department: '0021',
        departmentName: '艺术学院',
        campus: '0',
        campusName: '石牌校区',
        credit: 2,
        hours: 32,
        teachingPlace: '1-16周 星期四 第7-8节 校本部教学大楼105室',
        classCapacity: 100,
        numberOfSelected: 82,
        numberOfFirstVolunteer: 88,
        isFull: '0',
        isConflict: '0',
        conflictDesc: null,
        courseNatureName: '选修',
        courseTypeName: '通识教育选修课',
        publicCourseType: '04',
        publicCourseTypeName: '人文艺术类',
        examTypeName: '考查',
        examTime: null,
        isMooc: '1',
        isPublicCourse: '1',
        teachLanguageName: '中文',
        extInfo: '线上线下混合教学',
        courseUrl: 'https://course.jnu.edu.cn/mock/art201',
        chooseVolunteer: null,
        isChoose: '0'
      }
    ]
  };
}

function makeClassDetailPayload() {
  return {
    code: '1',
    msg: '查询成功',
    data: {
      teachingClassID: '2627200001',
      courseNumber: 'DCS201',
      courseName: '数据结构与算法',
      engCourseName: 'Data Structures and Algorithms',
      courseIndex: '01',
      teacherName: '张老师',
      credit: 4,
      hours: 64,
      departmentName: '信息科学技术学院',
      campus: '2',
      campusName: '番禺校区',
      courseNatureName: '必修',
      courseTypeName: '专业必修',
      publicCourseTypeName: null,
      teachingMethod: '课堂讲授',
      teachLanguageName: '中文',
      isMooc: '0',
      examTypeName: '闭卷笔试',
      examTime: '18周 星期二 10:20-12:10',
      teachingPlace: '1-16周 星期一 第1-2节 番禺教学大楼201室',
      classCapacity: 80,
      numberOfSelected: 76,
      numberOfFirstVolunteer: 76,
      isFull: '0',
      allowSelectOut: '1',
      courseUrl: '无',
      extInfo: '需自备实验报告本',
      schoolClassMapDetail: {
        '260801': '2026级计算机科学与技术内招生1班',
        '260802': '2026级软件工程内招生1班'
      },
      recommendSchoolClass: '2026级计算机科学与技术内招生1班,2026级软件工程内招生1班',
      teachingTimeList: [
        {
          timeType: '1',
          week: '1-16周',
          dayOfWeek: 1,
          dayOfWeekName: '星期一',
          beginSection: 1,
          endSection: 2,
          campus: '2',
          campusName: '番禺校区',
          place: '番禺教学大楼201室'
        },
        {
          timeType: '2',
          week: '18周',
          dayOfWeek: 2,
          dayOfWeekName: '星期二',
          date: '2027-07-06',
          beginTime: '10:20',
          endTime: '12:10',
          campus: '2',
          campusName: '番禺校区',
          place: '番禺教学大楼214室'
        }
      ],
      limitKindList: [
        {
          code: '01',
          typeName: '院系限制',
          limitType: '允许',
          value: '信息科学技术学院',
          description: '仅限信息科学技术学院学生选课'
        },
        {
          code: '02',
          typeName: '校区限制',
          limitType: '允许',
          value: '番禺校区',
          description: '面向番禺校区开设'
        }
      ]
    }
  };
}

test('jwxk-parser handles captured rounds, student context, grouped tcList, flat rows, detail, resolvers, and PII redaction', () => {
  assert.equal(JWXK_CAMPUS_MAP['2'], '番禺校区');
  assert.deepEqual(JWXK_TAB_TYPES, ['TJKC', 'FANKC', 'XGXK', 'QXKC']);

  assert.equal(resolveJwxkCampusCode('2'), '2');
  assert.equal(resolveJwxkCampusCode('番禺'), '2');
  assert.equal(resolveJwxkCampusCode('校本部'), '0');
  assert.equal(resolveJwxkCampusCode('广园东校区'), '4');
  assert.equal(resolveJwxkCampusCode('日本学院'), '5');
  assert.equal(resolveJwxkCampusCode('all'), '');
  assert.equal(resolveJwxkCampusCode('*'), '');
  assert.equal(resolveJwxkCampusCode('未知校区'), null);

  assert.equal(resolveJwxkTabType('TJKC'), 'TJKC');
  assert.equal(resolveJwxkTabType('推荐班课程'), 'TJKC');
  assert.equal(resolveJwxkTabType('方案内'), 'FANKC');
  assert.equal(resolveJwxkTabType('通识教育选修课'), 'XGXK');
  assert.equal(resolveJwxkTabType('allkc'), 'QXKC');
  assert.equal(resolveJwxkTabType('全校课程'), 'QXKC');
  assert.equal(resolveJwxkTabType('invalid-tab'), null);

  const studentPayload = makeStudentPayload();
  const rounds = parseJwxkRounds(studentPayload);
  assert.equal(rounds.length, 3);
  assert.equal(rounds[0].roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(rounds[0].typeCode, '02');
  assert.equal(rounds[0].typeName, '正选');
  assert.equal(rounds[0].selectable, true);
  assert.equal(rounds[0].noSelectReason, null);
  assert.deepEqual(rounds[0].availableTabs, ['TJKC', 'FANKC', 'XGXK', 'QXKC']);

  assert.equal(rounds[1].roundId, 'MOCK-ROUND-PRE-01');
  assert.equal(rounds[1].typeCode, '01');
  assert.equal(rounds[1].typeName, '预选');
  assert.deepEqual(rounds[1].availableTabs, ['XGXK']);

  assert.equal(rounds[2].roundId, 'MOCK-ROUND-SHP-03');
  assert.equal(rounds[2].selectable, false);
  assert.equal(rounds[2].noSelectReason, '不在选课轮次范围内');
  assert.deepEqual(rounds[2].availableTabs, ['TJKC', 'FANKC']);

  const batchRounds = parseJwxkRounds({
    code: '1',
    dataList: [studentPayload.data.electiveBatchList[1]]
  });
  assert.equal(batchRounds.length, 1);
  assert.equal(batchRounds[0].roundId, 'MOCK-ROUND-PRE-01');

  const ctx = parseJwxkStudentContext(studentPayload, {
    code: '1',
    data: { needCredit: 18, needCreditZx: 16, needCreditFx: 2, limitElective: '999,26' }
  });
  assert.deepEqual(ctx, {
    campusCode: '2',
    campusName: '番禺校区',
    collegeName: '信息科学技术学院',
    departmentName: '计算机科学与技术',
    grade: '2026',
    totalCredit: 26,
    maxCourses: 999,
    maxCredits: 26,
    selectedCredits: 18,
    majorSelectedCredits: 16,
    minorSelectedCredits: 2
  });
  assert.equal(ctx.code, undefined);
  assert.equal(ctx.number, undefined);
  assert.equal(ctx.name, undefined);
  assert.equal(ctx.studentCode, undefined);

  const grouped = parseJwxkCourses(makeGroupedCoursesPayload());
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].teachingClassId, '2627200001');
  assert.equal(grouped[0].courseCode, 'DCS201');
  assert.equal(grouped[0].courseName, '数据结构与算法');
  assert.equal(grouped[0].credits, 4);
  assert.equal(grouped[0].hours, 64);
  assert.equal(grouped[0].remaining, 4);
  assert.equal(grouped[0].selected, true);
  assert.equal(grouped[0].isFull, false);
  assert.equal(grouped[0].notes, null);
  assert.equal(grouped[0].courseUrl, null);
  assert.match(grouped[0].schedule, /番禺校区教学楼201室/);

  assert.equal(grouped[1].teachingClassId, '2627200002');
  assert.equal(grouped[1].courseCode, 'DCS201');
  assert.equal(grouped[1].campus, '石牌校区');
  assert.equal(grouped[1].campusCode, '0');
  assert.equal(grouped[1].selected, false);
  assert.equal(grouped[1].isFull, true);
  assert.equal(grouped[1].isConflict, true);
  assert.equal(grouped[1].conflictDesc, '与已选课程时间冲突');
  assert.equal(grouped[1].remaining, 0);

  const flat = parseJwxkCourses(makeFlatPublicCoursesPayload());
  assert.equal(flat.length, 2);
  assert.equal(flat[0].courseCode, 'GEN305');
  assert.equal(flat[0].publicCategory, '科学技术类');
  assert.equal(flat[0].volunteerPriority, 1);
  assert.equal(flat[0].selected, true);
  assert.equal(flat[0].firstVolunteerCount, 112);
  assert.equal(flat[1].courseCode, 'ART201');
  assert.equal(flat[1].isMooc, true);
  assert.equal(flat[1].courseUrl, 'https://course.jnu.edu.cn/mock/art201');
  assert.equal(flat[1].notes, '线上线下混合教学');
  assert.equal(flat[1].selected, false);

  const detail = parseJwxkClassDetail(makeClassDetailPayload());
  assert.equal(detail.teachingClassId, '2627200001');
  assert.equal(detail.allowSelectOut, true);
  assert.equal(detail.remaining, 4);
  assert.equal(detail.courseUrl, null);
  assert.equal(detail.notes, '需自备实验报告本');
  assert.deepEqual(detail.targetClasses, [
    '2026级计算机科学与技术内招生1班',
    '2026级软件工程内招生1班'
  ]);
  assert.equal(detail.scheduleSlots.length, 2);
  assert.equal(detail.scheduleSlots[0].kind, 'class');
  assert.equal(detail.scheduleSlots[0].beginSection, 1);
  assert.equal(detail.scheduleSlots[0].endSection, 2);
  assert.equal(detail.scheduleSlots[0].location, '番禺校区教学楼201室');
  assert.equal(detail.scheduleSlots[1].kind, 'exam');
  assert.equal(detail.scheduleSlots[1].date, '2027-07-06');
  assert.equal(detail.scheduleSlots[1].beginTime, '10:20');
  assert.equal(detail.scheduleSlots[1].endTime, '12:10');
  assert.equal(detail.limits.length, 2);
  assert.deepEqual(detail.limits[0], {
    code: '01',
    typeName: '院系限制',
    limitType: '允许',
    value: '信息科学技术学院',
    description: '仅限信息科学技术学院学生选课'
  });
  assert.throws(() => parseJwxkClassDetail({ code: '1', data: null }), { code: 'UPSTREAM_CHANGED' });

  const sanitized = sanitizeJwxkRaw({
    code: '1',
    msg: '查询成功',
    data: {
      ...studentPayload.data,
      token: 'mock-jwxk-token-1',
      studentCode: '2026000001',
      xh: '2026000001'
    },
    grouped: makeGroupedCoursesPayload()
  });
  assert.equal(sanitized.code, '1');
  assert.equal(sanitized.data.token, '<redacted>');
  assert.equal(sanitized.data.studentCode, '<redacted>');
  assert.equal(sanitized.data.xh, '<redacted>');
  assert.equal(sanitized.data.code, '<redacted>');
  assert.equal(sanitized.data.number, '<redacted>');
  assert.equal(sanitized.data.name, '<redacted>');
  assert.equal(sanitized.data.engName, '<redacted>');
  assert.equal(sanitized.data.loginTime, '<redacted>');
  assert.equal(sanitized.data.lastVisitTime, '<redacted>');
  assert.equal(sanitized.data.electiveBatchList[0].code, 'MOCK-ROUND-MAIN-02');
  assert.equal(sanitized.data.electiveBatchList[0].name, '2026-2027学年第二学期正选（番禺校区）');
  assert.equal(sanitized.grouped.code, '1');
  assert.equal(sanitized.grouped.dataList[0].courseName, '数据结构与算法');
  assert.equal(sanitized.grouped.dataList[0].number, 2);
  assert.equal(sanitized.grouped.dataList[0].tcList[0].teacherName, '张老师');
});

test('jwxk real-mode HTTP replay covers CAS exchange, register.do bootstrap, rounds, selected, courses, and detail', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const casState = {
    cookies: [{ name: 'CASTGC', value: 'TGT-mock-jwxk', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
  };
  const calls = [];
  let emptyStudentBatches = false;

  const replayFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const bodyText = typeof init.body === 'string' ? init.body : '';
    calls.push({
      method: init.method ?? 'GET',
      url: parsed.href,
      pathname: parsed.pathname,
      searchParams: Object.fromEntries(parsed.searchParams.entries()),
      headers: init.headers ?? {},
      body: bodyText
    });

    if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
      const hasWeu = String(init.headers?.Cookie ?? '').includes('WEU=jwxk-sess');
      if (!hasWeu) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do'
          }
        });
      }
      return new Response(
        '<html><script>fetch("/xsxkapp/sys/xsxkapp/student/register.do?number=MOCK_ENC_2026000001");</script></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }
      );
    }

    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-jwxk-mock'
        }
      });
    }

    if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://jwxk.jnu.edu.cn/',
          'set-cookie': 'WEU=jwxk-sess; Path=/; HttpOnly'
        }
      });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
      assert.equal(parsed.searchParams.get('number'), 'MOCK_ENC_2026000001');
      return new Response(JSON.stringify({
        code: '1',
        msg: 'success',
        data: {
          token: 'mock-jwxk-token-1',
          number: '2026000001',
          name: '测试同学'
        }
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      const payload = emptyStudentBatches ? makeStudentPayload({ electiveBatchList: [] }) : makeStudentPayload();
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=UTF-8' }
      });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/batch.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify({
        code: '1',
        msg: '查询成功',
        dataList: makeStudentPayload().data.electiveBatchList
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/volunteerResult.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      assert.equal(init.headers?.Referer, 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculavariable.do');
      return new Response(JSON.stringify({
        code: '1',
        msg: '查询成功',
        dataList: [makeFlatPublicCoursesPayload().dataList[0]]
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/courseResult.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      assert.equal(init.headers?.Referer, 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/grablessons.do');
      return new Response(JSON.stringify({
        code: '1',
        msg: '查询成功',
        dataList: [
          {
            teachingClassID: '2627200001',
            courseNumber: 'DCS201',
            courseName: '数据结构与算法',
            courseIndex: '01',
            teacherName: '张老师',
            campus: '2',
            campusName: '番禺校区',
            credit: 4,
            classCapacity: 80,
            numberOfSelected: 76
          }
        ]
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/xkxf.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify({
        code: '1',
        msg: '查询成功',
        data: { needCredit: 18, needCreditZx: 16, needCreditFx: 2, limitElective: '999,26' }
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/publicCourse.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify(makeFlatPublicCoursesPayload()), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=UTF-8' }
      });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/recommendedCourse.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify(makeGroupedCoursesPayload()), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=UTF-8' }
      });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/elective/programCourse.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify(makeGroupedCoursesPayload()), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=UTF-8' }
      });
    }

    if (parsed.pathname === '/xsxkapp/sys/xsxkapp/publicinfo/queryjxb.do') {
      assert.equal(init.headers?.token, 'mock-jwxk-token-1');
      return new Response(JSON.stringify(makeClassDetailPayload()), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=UTF-8' }
      });
    }

    return new Response('missing', { status: 404 });
  };

  try {
    // 1. Direct CAS exchange -> landing HTML register.do bootstrap -> jwxk rounds (plus batch.do fallback).
    emptyStudentBatches = true;
    const roundsRes = await listJwxkRounds({
      raw: true,
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    emptyStudentBatches = false;

    assert.equal(roundsRes.count, 3);
    assert.equal(roundsRes.student.campusName, '番禺校区');
    assert.equal(roundsRes.rounds[0].roundId, 'MOCK-ROUND-MAIN-02');
    assert.equal(roundsRes.raw.student.data.code, '<redacted>');
    assert.equal(roundsRes.raw.student.data.name, '<redacted>');
    assert.ok(calls.some((c) => c.pathname === '/xsxkapp/sys/xsxkapp/student/register.do'));
    assert.ok(calls.some((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/batch.do'));

    // 2. Saved state.jwxk avoids redundant landing HTML & register.do bootstrap.
    const cachedState = {
      cookies: [{ name: 'WEU', value: 'jwxk-sess', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }],
      jwxk: { token: 'mock-jwxk-token-1', studentCode: '2026000001', savedAt: '2026-12-23T09:00:00.000Z' }
    };

    calls.length = 0;
    const preSelected = await listSelectedCourses({
      roundId: 'MOCK-ROUND-PRE-01',
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(calls.some((c) => c.pathname === '/xsxkapp/sys/xsxkapp/student/register.do'), false);
    assert.equal(calls.some((c) => c.pathname === '/'), false);
    assert.equal(preSelected.roundId, 'MOCK-ROUND-PRE-01');
    assert.equal(preSelected.roundType, '预选');
    assert.equal(preSelected.courses[0].courseCode, 'GEN305');
    assert.equal(preSelected.creditSummary.selectedCredits, 18);
    const xkxfCallPre = calls.find((c) => c.pathname === '/xsxkapp/sys/xsxkapp/student/xkxf.do');
    const xkxfFormPre = new URLSearchParams(xkxfCallPre.body);
    assert.equal(xkxfFormPre.get('xh'), '2026000001');
    assert.equal(xkxfFormPre.get('xklcdm'), 'MOCK-ROUND-PRE-01');
    assert.equal(xkxfFormPre.get('xklclx'), '01');

    // 3. 正选 selected routes to courseResult.do + xkxf.do.
    calls.length = 0;
    const mainSelected = await listSelectedCourses({
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(mainSelected.roundId, 'MOCK-ROUND-MAIN-02');
    assert.equal(mainSelected.courses[0].courseCode, 'DCS201');
    assert.equal(mainSelected.courses[0].selected, true);
    assert.ok(calls.some((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/courseResult.do'));

    // 4. jwxk courses: XGXK -> publicCourse.do (0-indexed pageNumber & form-encoded querySetting).
    calls.length = 0;
    const xgxk = await listSelectableCourses({
      roundId: 'MOCK-ROUND-PRE-01',
      type: 'XGXK',
      search: '人工智能',
      page: 2,
      limit: 15,
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(xgxk.courseListType, 'XGXK');
    assert.equal(xgxk.count, 1);
    assert.equal(xgxk.courses[0].courseCode, 'GEN305');
    const pubCall = calls.find((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/publicCourse.do');
    assert.equal(pubCall.method, 'POST');
    const pubForm = new URLSearchParams(pubCall.body);
    const pubQuery = JSON.parse(pubForm.get('querySetting'));
    assert.equal(pubQuery.pageNumber, '1');
    assert.equal(pubQuery.pageSize, '15');
    assert.equal(pubQuery.data.studentCode, '2026000001');
    assert.equal(pubQuery.data.electiveBatchCode, 'MOCK-ROUND-PRE-01');
    assert.equal(pubQuery.data.teachingClassType, 'XGXK');
    assert.equal(pubQuery.data.checkConflict, '2');
    assert.equal(pubQuery.data.checkCapacity, undefined);
    assert.equal(pubQuery.data.queryContent, '人工智能');

    // 5. jwxk courses: TJKC -> recommendedCourse.do (checkCapacity: '2', grouped tcList flattened).
    calls.length = 0;
    const tjkc = await listSelectableCourses({
      roundId: 'MOCK-ROUND-MAIN-02',
      type: 'TJKC',
      page: 1,
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(tjkc.courseListType, 'TJKC');
    assert.equal(tjkc.count, 2);
    const recCall = calls.find((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/recommendedCourse.do');
    const recQuery = JSON.parse(new URLSearchParams(recCall.body).get('querySetting'));
    assert.equal(recQuery.pageNumber, '0');
    assert.equal(recQuery.data.checkConflict, '2');
    assert.equal(recQuery.data.checkCapacity, '2');

    // 6. jwxk courses: FANKC -> programCourse.do (checkCapacity: '2' on 正选) & QXKC -> publicCourse.do with electiveBatchCode.
    calls.length = 0;
    await listSelectableCourses({
      roundId: 'MOCK-ROUND-MAIN-02',
      type: 'FANKC',
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    const progCall = calls.find((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/programCourse.do');
    const progQuery = JSON.parse(new URLSearchParams(progCall.body).get('querySetting'));
    assert.equal(progQuery.data.teachingClassType, 'FANKC');
    assert.equal(progQuery.data.checkCapacity, '2');

    calls.length = 0;
    await listSelectableCourses({
      roundId: 'MOCK-ROUND-MAIN-02',
      type: 'QXKC',
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    const qxkcCall = calls.find((c) => c.pathname === '/xsxkapp/sys/xsxkapp/elective/publicCourse.do');
    const qxkcForm = new URLSearchParams(qxkcCall.body);
    const qxkcQuery = JSON.parse(qxkcForm.get('querySetting'));
    assert.equal(qxkcForm.get('electiveBatchCode'), 'MOCK-ROUND-MAIN-02');
    assert.equal(qxkcQuery.data.campus, '');
    assert.equal(qxkcQuery.data.teachingClassType, 'QXKC');

    // 7. jwxk detail -> queryjxb.do with explicit roundId (no extra student/{xh}.do call).
    calls.length = 0;
    const detailRes = await getJwxkClassDetail({
      roundId: 'MOCK-ROUND-MAIN-02',
      classId: '2627200001',
      state: cachedState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, '/xsxkapp/sys/xsxkapp/publicinfo/queryjxb.do');
    assert.equal(calls[0].searchParams.xklcdm, 'MOCK-ROUND-MAIN-02');
    assert.equal(calls[0].searchParams.jxbid, '2627200001');
    assert.equal(detailRes.detail.courseCode, 'DCS201');
    assert.equal(detailRes.detail.limits.length, 2);
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('jwxk real-mode replay handles token expiry re-bootstrap, LOGIN_REQUIRED, RATE_LIMITED, and missing session', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  try {
    // 1. Cached token expires (keyExpired: true) -> single re-bootstrap obtains mock-jwxk-token-2 and succeeds.
    const expiredCalls = [];
    let registerCalls = 0;
    const rebootstrapFetch = async (url, init = {}) => {
      const parsed = new URL(url);
      expiredCalls.push({ pathname: parsed.pathname, token: init.headers?.token ?? null });

      if (parsed.pathname === '/') {
        return new Response(
          '<html><script>const url = "/xsxkapp/sys/xsxkapp/student/register.do?number=MOCK_ENC_REFRESH";</script></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }
        );
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
        registerCalls += 1;
        return new Response(JSON.stringify({
          code: '1',
          data: { token: 'mock-jwxk-token-2', number: '2026000001' }
        }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
        if (init.headers?.token === 'mock-jwxk-token-expired') {
          return new Response(JSON.stringify({
            code: '0',
            keyExpired: true,
            msg: 'token已过期'
          }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
        }
        assert.equal(init.headers?.token, 'mock-jwxk-token-2');
        return new Response(JSON.stringify(makeStudentPayload()), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=UTF-8' }
        });
      }
      return new Response('missing', { status: 404 });
    };

    const recovered = await listJwxkRounds({
      state: {
        cookies: [{ name: 'WEU', value: 'jwxk-sess', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }],
        jwxk: { token: 'mock-jwxk-token-expired', studentCode: '2026000001' }
      },
      fetchImpl: rebootstrapFetch,
      persist: false
    });
    assert.equal(registerCalls, 1);
    assert.equal(recovered.count, 3);
    assert.equal(expiredCalls[0].token, 'mock-jwxk-token-expired');
    assert.equal(expiredCalls[expiredCalls.length - 1].token, 'mock-jwxk-token-2');

    // 2. Login-expired code: "2" when re-bootstrap fails -> clean LOGIN_REQUIRED (exit code 3).
    await assert.rejects(
      () => listJwxkRounds({
        state: {
          cookies: [{ name: 'WEU', value: 'jwxk-sess', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }],
          jwxk: { token: 'mock-jwxk-token-stale', studentCode: '2026000001' }
        },
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
            return new Response(JSON.stringify({ code: '2', msg: '登录已过期，请重新登录' }), {
              status: 200,
              headers: { 'content-type': 'application/json; charset=UTF-8' }
            });
          }
          return new Response('<html><title>统一身份认证</title></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=UTF-8' }
          });
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // 3. Missing session -> LOGIN_REQUIRED (exit code 3), never UPSTREAM_NOT_CAPTURED.
    await assert.rejects(
      () => listJwxkRounds({
        state: { cookies: [] },
        fetchImpl: async () => {
          throw new Error('should not touch network without session');
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // 4. Rate limit HTTP 429 -> RATE_LIMITED (exit code 4).
    await assert.rejects(
      () => listJwxkRounds({
        state: {
          cookies: [{ name: 'WEU', value: 'jwxk-sess', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }],
          jwxk: { token: 'mock-jwxk-token-1', studentCode: '2026000001' }
        },
        fetchImpl: async () => new Response('too many requests', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED' && exitCodeFor(err.code) === 4
    );

    // 5. Non-auth upstream error envelope -> UPSTREAM_ERROR (exit code 4).
    assert.throws(
      () => checkJwxkEnvelope({ code: '0', msg: '选课服务维护中' }, '/test.do'),
      (err) => err.code === 'UPSTREAM_ERROR' && exitCodeFor(err.code) === 4
    );
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('jwxk SSO handles finalHtml/redirectUrls extraction, stale state.jwxk refresh, stale cookies without state.jwxk, and silent browser SSO fallback', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-jwxk-sso',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };

  try {
    // 1. Startup CAS lands on /xsxkapp/sys/xsxkapp/*default/index.do with ?number= in redirectUrls and stale state.jwxk present:
    //    must ignore stale token, extract number without extra GET /, and succeed with fresh token.
    const redirectCalls = [];
    const redirectFetch = async (url, init = {}) => {
      const parsed = new URL(url);
      redirectCalls.push({ pathname: parsed.pathname, search: parsed.search, token: init.headers?.token ?? null });

      if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do'
          }
        });
      }
      if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-jwxk-2'
          }
        });
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
        if (parsed.searchParams.has('ticket')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?number=ENC%2B2026000001',
              'set-cookie': 'WEU=fresh-jwxk; Path=/; HttpOnly'
            }
          });
        }
        return new Response('<html><body>JWXK App</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
        assert.equal(parsed.searchParams.get('number'), 'ENC+2026000001');
        return new Response(JSON.stringify({
          code: '1',
          data: { token: 'fresh-token-from-redirect', number: '2026000001' }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
        assert.equal(init.headers?.token, 'fresh-token-from-redirect');
        return new Response(JSON.stringify(makeStudentPayload()), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('missing', { status: 404 });
    };

    const refreshedFromCas = await listJwxkRounds({
      state: {
        cookies: [casCookie],
        jwxk: { token: 'old-expired-token', studentCode: '2026000001' }
      },
      fetchImpl: redirectFetch,
      browserSsoImpl: null,
      persist: false
    });
    assert.equal(refreshedFromCas.count, 3);
    assert.equal(redirectCalls.filter((c) => c.pathname === '/').length, 1);

    // 2. Pure HTTP CAS succeeds but HTML is a JS-only SPA (no number/token in HTML) ->
    //    afterCasExchange throws LOGIN_REQUIRED -> withServiceSession falls back to browserSsoImpl and uses sso.jwxk directly.
    let browserSsoCalls = 0;
    const spaFetch = async (url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
        if (String(init.headers?.Cookie ?? '').includes('WEU=http-spa')) {
          return new Response('<html><div id="app"></div><script src="/bundle.js"></script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2F' }
        });
      }
      if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://jwxk.jnu.edu.cn/?ticket=ST-spa' }
        });
      }
      if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
        assert.equal(init.headers?.token, 'browser-sso-token');
        assert.match(String(init.headers?.Cookie ?? ''), /WEU=browser-jwxk/);
        return new Response(JSON.stringify(makeStudentPayload()), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('missing', { status: 404 });
    };

    const spaRes = await listJwxkRounds({
      state: { cookies: [casCookie] },
      fetchImpl: spaFetch,
      browserSsoImpl: async ({ service }) => {
        browserSsoCalls += 1;
        assert.equal(service, 'jwxk');
        return {
          ok: true,
          cookies: [
            casCookie,
            { name: 'WEU', value: 'browser-jwxk', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
          ],
          jwxk: { token: 'browser-sso-token', studentCode: '2026000001', savedAt: '2026-12-24T00:00:00.000Z' }
        };
      },
      persist: false
    });
    assert.equal(browserSsoCalls, 1);
    assert.equal(spaRes.count, 3);

    // 3. Stale jwxk cookie exists WITHOUT state.jwxk and GET / returns static HTML without hints ->
    //    allowCasFallback triggers CAS / browser SSO fallback and succeeds.
    let staleFallbackBrowserCalls = 0;
    const staleCookieRes = await listJwxkRounds({
      state: {
        cookies: [
          casCookie,
          { name: 'WEU', value: 'stale-jwxk', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
        ]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
          return new Response('<html><body>Static shell</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          assert.equal(init.headers?.token, 'browser-token-from-stale');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('missing', { status: 404 });
      },
      browserSsoImpl: async () => {
        staleFallbackBrowserCalls += 1;
        return {
          ok: true,
          cookies: [
            casCookie,
            { name: 'WEU', value: 'fresh-browser-jwxk', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
          ],
          jwxk: { token: 'browser-token-from-stale', studentCode: '2026000001', savedAt: '2026-12-24T00:00:00.000Z' }
        };
      },
      persist: false
    });
    assert.equal(staleFallbackBrowserCalls, 1);
    assert.equal(staleCookieRes.count, 3);

    // 4. Empty 200 body on API triggers emptyBodyMeansAuthExpired -> CAS/browser SSO recovery instead of UPSTREAM_CHANGED.
    let emptyBodyRetries = 0;
    const emptyBodyRes = await listJwxkRounds({
      state: {
        cookies: [
          casCookie,
          { name: 'WEU', value: 'expired-jwxk', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
        ],
        jwxk: { token: 'expired-tok', studentCode: '2026000001' }
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          if (init.headers?.token === 'expired-tok') {
            return new Response('', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          assert.equal(init.headers?.token, 'recovered-after-empty');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('<html><body>SPA</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      },
      browserSsoImpl: async () => {
        emptyBodyRetries += 1;
        return {
          ok: true,
          cookies: [
            casCookie,
            { name: 'WEU', value: 'recovered-jwxk', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
          ],
          jwxk: { token: 'recovered-after-empty', studentCode: '2026000001', savedAt: '2026-12-24T00:00:00.000Z' }
        };
      },
      persist: false
    });
    assert.equal(emptyBodyRetries, 1);
    assert.equal(emptyBodyRes.count, 3);
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('jwxk CLI contract in mock mode and INVALID_ARGUMENT validation', async () => {
  const rounds = await invoke(['jwxk', 'rounds', '--raw']);
  assert.equal(rounds.code, 0);
  assert.equal(rounds.body.ok, true);
  assert.equal(rounds.body.data.count, 3);
  assert.equal(rounds.body.data.student.campusName, '番禺校区');
  assert.equal(rounds.body.data.student.maxCredits, 26);
  assert.equal(rounds.body.data.rounds[0].roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(rounds.body.data.rounds[2].selectable, false);
  assert.equal(rounds.body.data.rounds[2].noSelectReason, '不在选课轮次范围内');
  assert.equal(rounds.body.data.raw.data.code, '<redacted>');
  assert.equal(rounds.body.data.raw.data.name, '<redacted>');
  assert.equal(rounds.body.data.raw.data.number, '<redacted>');
  assert.equal(rounds.body.data.raw.data.loginTime, '<redacted>');
  assert.equal(rounds.body.data.raw.code, '1');

  const preSelected = await invoke(['jwxk', 'selected', '--round-id', 'MOCK-ROUND-PRE-01', '--raw']);
  assert.equal(preSelected.code, 0);
  assert.equal(preSelected.body.data.roundId, 'MOCK-ROUND-PRE-01');
  assert.equal(preSelected.body.data.roundType, '预选');
  assert.equal(preSelected.body.data.creditSummary.selectedCredits, 18);
  assert.equal(preSelected.body.data.courses[0].courseCode, 'GEN305');
  assert.equal(preSelected.body.data.courses[0].volunteerPriority, 1);

  const mainSelected = await invoke(['jwxk', 'selected']);
  assert.equal(mainSelected.code, 0);
  assert.equal(mainSelected.body.data.roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(mainSelected.body.data.courses[0].courseCode, 'DCS201');

  const xgxkCourses = await invoke([
    'jwxk',
    'courses',
    '--round-id',
    'MOCK-ROUND-PRE-01',
    '--type',
    '通选',
    '--campus',
    '番禺',
    '--search',
    '人工智能',
    '--category',
    '科学',
    '--page',
    '1',
    '--raw'
  ]);
  assert.equal(xgxkCourses.code, 0);
  assert.equal(xgxkCourses.body.data.courseListType, 'XGXK');
  assert.equal(xgxkCourses.body.data.page, 1);
  assert.equal(xgxkCourses.body.data.count, 1);
  assert.equal(xgxkCourses.body.data.courses[0].courseCode, 'GEN305');
  assert.equal(xgxkCourses.body.data.raw.code, '1');

  const fankcCourses = await invoke(['jwxk', 'courses', '--type', '方案内']);
  assert.equal(fankcCourses.code, 0);
  assert.equal(fankcCourses.body.data.courseListType, 'FANKC');
  assert.equal(fankcCourses.body.data.courses[0].courseCode, 'NET302');

  const detail = await invoke(['jwxk', 'detail', '--class-id', '2627200001', '--round-id', 'MOCK-ROUND-MAIN-02', '--raw']);
  assert.equal(detail.code, 0);
  assert.equal(detail.body.data.roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(detail.body.data.classId, '2627200001');
  assert.equal(detail.body.data.detail.courseCode, 'DCS201');
  assert.equal(detail.body.data.detail.scheduleSlots.length, 2);
  assert.equal(detail.body.data.detail.limits.length, 2);

  const invalidType = await invoke(['jwxk', 'courses', '--type', 'INVALID']);
  assert.equal(invalidType.code, 2);
  assert.equal(invalidType.body.error.code, 'INVALID_ARGUMENT');

  const invalidCampus = await invoke(['jwxk', 'courses', '--campus', '火星校区']);
  assert.equal(invalidCampus.code, 2);
  assert.equal(invalidCampus.body.error.code, 'INVALID_ARGUMENT');

  const invalidRound = await invoke(['jwxk', 'selected', '--round-id', 'NO-SUCH-ROUND']);
  assert.equal(invalidRound.code, 2);
  assert.equal(invalidRound.body.error.code, 'INVALID_ARGUMENT');

  const missingClassId = await invoke(['jwxk', 'detail']);
  assert.equal(missingClassId.code, 2);
  assert.equal(missingClassId.body.error.code, 'INVALID_ARGUMENT');
});

test('jwxk single-login CAS SSO handles stale state.jwxk, redirectUrls/finalHtml on index.do, stale cookies without state.jwxk, empty body, and browser SSO fallback', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-jwxk-sso',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };

  try {
    // 1. Fresh CASTGC + stale state.jwxk (no jwxk cookies) -> startup CAS lands on index.do with number in redirect URL -> ignores stale token and calls register.do!
    const calls1 = [];
    const res1 = await listJwxkRounds({
      state: {
        cookies: [casCookie],
        jwxk: { token: 'very-old-expired-token', studentCode: '2026000001' }
      },
      browserSsoImpl: null,
      persist: false,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        calls1.push({ pathname: parsed.pathname, search: parsed.search, token: init.headers?.token ?? null });
        if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-jwxk-1' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do' && parsed.searchParams.has('ticket')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?number=ENC_FROM_REDIRECT',
              'set-cookie': 'WEU=jwxk-fresh-1; Path=/; HttpOnly'
            }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do' && parsed.searchParams.get('number') === 'ENC_FROM_REDIRECT') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
          return new Response('<html><body>JWXK App</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
          assert.equal(parsed.searchParams.get('number'), 'ENC_FROM_REDIRECT');
          return new Response(JSON.stringify({
            code: '1',
            data: { token: 'fresh-jwxk-token-1', number: '2026000001' }
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          assert.equal(init.headers?.token, 'fresh-jwxk-token-1');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    });
    assert.equal(res1.count, 3);
    assert.equal(calls1.some((c) => c.token === 'very-old-expired-token'), false);
    assert.equal(calls1.some((c) => c.pathname === '/xsxkapp/sys/xsxkapp/student/register.do'), true);

    // 2. JS-only SPA (HTTP CAS succeeds on index.do with no number/token in HTML) -> afterCasExchange throws LOGIN_REQUIRED -> falls back to browserSsoImpl -> succeeds!
    let browserCalls2 = 0;
    const res2 = await listJwxkRounds({
      state: { cookies: [casCookie] },
      persist: false,
      browserSsoImpl: async ({ service }) => {
        browserCalls2 += 1;
        assert.equal(service, 'jwxk');
        return {
          ok: true,
          cookies: [
            casCookie,
            { name: 'WEU', value: 'jwxk-browser-weu', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
          ],
          jwxk: { token: 'browser-jwxk-token', studentCode: '2026000001', savedAt: '2026-12-24T00:00:00.000Z' }
        };
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-spa' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
          if (parsed.searchParams.has('ticket')) {
            return new Response(null, {
              status: 302,
              headers: {
                location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do',
                'set-cookie': 'WEU=jwxk-http-weu; Path=/; HttpOnly'
              }
            });
          }
          // JS-only shell with no number/token in HTML
          return new Response('<html><script src="/xsxkapp/bundle.js"></script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          assert.equal(init.headers?.token, 'browser-jwxk-token');
          assert.match(String(init.headers?.Cookie ?? ''), /WEU=jwxk-browser-weu/);
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    });
    assert.equal(browserCalls2, 1);
    assert.equal(res2.count, 3);

    // 3. Stale jwxk cookie WITHOUT state.jwxk + valid CASTGC -> GET / returns 200 shell without hints -> allowCasFallback:true triggers CAS + register.do -> succeeds!
    const res3 = await listJwxkRounds({
      state: {
        cookies: [
          casCookie,
          { name: 'WEU', value: 'stale-weu', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
        ]
      },
      browserSsoImpl: null,
      persist: false,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
          if (cookie.includes('WEU=stale-weu')) {
            return new Response('<html>stale shell</html>', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          if (cookie.includes('WEU=fresh-weu-3')) {
            return new Response('<html><script>fetch("/xsxkapp/sys/xsxkapp/student/register.do?number=ENC_3");</script></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-3' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jwxk.jnu.edu.cn/',
              'set-cookie': 'WEU=fresh-weu-3; Path=/; HttpOnly'
            }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
          assert.equal(parsed.searchParams.get('number'), 'ENC_3');
          return new Response(JSON.stringify({ code: '1', data: { token: 'fresh-token-3', number: '2026000001' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          assert.equal(init.headers?.token, 'fresh-token-3');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    });
    assert.equal(res3.count, 3);

    // 4. Mid-request empty 200 body with stale cached token -> emptyBodyMeansAuthExpired triggers CAS -> afterCasExchange refreshes token -> retries with fresh token!
    let studentHits4 = 0;
    const res4 = await listJwxkRounds({
      state: {
        cookies: [
          casCookie,
          { name: 'WEU', value: 'stale-weu-4', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
        ],
        jwxk: { token: 'stale-token-4', studentCode: '2026000001' }
      },
      browserSsoImpl: null,
      persist: false,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          studentHits4 += 1;
          if (init.headers?.token === 'stale-token-4') {
            return new Response('', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          assert.equal(init.headers?.token, 'fresh-token-4');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.origin === 'https://jwxk.jnu.edu.cn' && parsed.pathname === '/') {
          if (cookie.includes('WEU=fresh-weu-4')) {
            return new Response('<html><script>var url="/xsxkapp/sys/xsxkapp/student/register.do?number=ENC_4";</script></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2Fxsxkapp%2Fsys%2Fxsxkapp%2F*default%2Findex.do' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do?ticket=ST-4' }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/*default/index.do') {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jwxk.jnu.edu.cn/',
              'set-cookie': 'WEU=fresh-weu-4; Path=/; HttpOnly'
            }
          });
        }
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/register.do') {
          return new Response(JSON.stringify({ code: '1', data: { token: 'fresh-token-4', number: '2026000001' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    });
    assert.equal(studentHits4, 2);
    assert.equal(res4.count, 3);

    // 5. Mid-request keyExpired:true when pure HTTP gets JS-only shell -> falls back to browserSsoImpl -> retries with fresh token!
    let browserCalls5 = 0;
    const res5 = await listJwxkRounds({
      state: {
        cookies: [
          casCookie,
          { name: 'WEU', value: 'valid-weu-5', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
        ],
        jwxk: { token: 'expired-token-5', studentCode: '2026000001' }
      },
      persist: false,
      browserSsoImpl: async ({ service }) => {
        browserCalls5 += 1;
        assert.equal(service, 'jwxk');
        return {
          ok: true,
          cookies: [
            casCookie,
            { name: 'WEU', value: 'browser-weu-5', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }
          ],
          jwxk: { token: 'browser-token-5', studentCode: '2026000001' }
        };
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/xsxkapp/sys/xsxkapp/student/2026000001.do') {
          if (init.headers?.token === 'expired-token-5') {
            return new Response(JSON.stringify({ code: '0', keyExpired: true, msg: 'token已过期' }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          assert.equal(init.headers?.token, 'browser-token-5');
          return new Response(JSON.stringify(makeStudentPayload()), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.pathname === '/') {
          return new Response('<html><script src="/app.js"></script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    });
    assert.equal(browserCalls5, 1);
    assert.equal(res5.count, 3);
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});
