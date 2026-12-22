import assert from 'node:assert/strict';
import test from 'node:test';

import { JwxtClient, STUDENT_ROLE_ID } from '../src/lib/jwxt.js';
import { searchCatalog } from '../src/modules/catalog.js';
import { completionCourses, completionSummary } from '../src/modules/completion.js';
import { evalStatus, listEvaluations } from '../src/modules/eval.js';
import { listDeferredExams } from '../src/modules/exam.js';
import { viewProfile } from '../src/modules/profile.js';
import { searchPrograms, viewProgram } from '../src/modules/program.js';

const SESSION_COOKIE = {
  name: 'MOD_AMP_AUTH',
  value: 'mock',
  domain: '.jnu.edu.cn',
  path: '/',
  expires: -1
};

function createReplayClient(routes) {
  const requests = [];
  const client = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    persist: false,
    fetchImpl: async (url, init) => {
      const target = new URL(url);
      requests.push({ url: target, init });
      const handler = routes[target.pathname];
      if (!handler) {
        return new Response(JSON.stringify({ code: 404, message: `missing mock ${target.pathname}` }), {
          status: 404,
          headers: { 'content-type': 'application/json' }
        });
      }
      const body = typeof handler === 'function' ? handler(target, init) : handler;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  return { client, requests };
}

test('profile view replays xjxxbg cxxsjbxx.do with resolved XH and redacts sensitive PII', async () => {
  const { client, requests } = createReplayClient({
    '/jsonp/userDesktopInfo.json': { hasLogin: true, userId: '23000001', userName: '张三' },
    '/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do': {
      code: '0',
      datas: {
        cxxsjbxx: {
          rows: [{
            XH: '23000001',
            XSBH: '23000001',
            XM: '张三',
            XMPY: 'ZHANG San',
            XBDM_DISPLAY: '男',
            XZNJ: '2023',
            XZNJ_DISPLAY: '2023级',
            YXDM_DISPLAY: '信息科学技术学院',
            TGYXDM_DISPLAY: '信息科学技术学院',
            ZYDM: '080901',
            ZYDM_DISPLAY: '计算机科学与技术',
            ZYFXDM_DISPLAY: '人工智能方向',
            BJMC: '2023级计算机科学与技术内招生主修',
            XXXQDM_DISPLAY: '番禺校区',
            XZ: '4',
            PYCCDM_DISPLAY: '本科',
            XXXSDM_DISPLAY: '普通全日制',
            XSLBDM_DISPLAY: '内招生',
            ZXXWDM_DISPLAY: '工学学士学位',
            RXNY: '2023-09-08',
            YJBYRQ: '2027-07-01',
            XJZTDM_DISPLAY: '在校',
            SFZX: '1',
            SFZJ: '1',
            SFZJH: '44010020000101000X',
            JTDZ: '广东省/广州市/天河区/测试路1号',
            KSH: '230000010001'
          }]
        }
      }
    }
  });

  const result = await viewProfile(client, { raw: true });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url.pathname, '/jsonp/userDesktopInfo.json');
  assert.equal(requests[1].url.pathname, '/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do');
  assert.equal(new URLSearchParams(requests[1].init.body).get('XH'), '23000001');
  assert.equal(requests[1].init.headers.Referer, 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do#/xsxxbgsq');

  assert.equal(result.profile.studentNumber, '23000001');
  assert.equal(result.profile.name, '张三');
  assert.equal(result.profile.major, '计算机科学与技术');
  assert.equal(result.profile.inSchool, true);
  assert.equal(result.profile.registered, true);
  assert.equal(Object.hasOwn(result.profile, 'SFZJH'), false);
  assert.equal(Object.hasOwn(result.profile, 'JTDZ'), false);
  assert.equal(Object.hasOwn(result.profile, 'KSH'), false);

  assert.equal(result.raw.SFZJH, '<redacted>');
  assert.equal(result.raw.JTDZ, '<redacted>');
  assert.equal(result.raw.KSH, '<redacted>');
  assert.equal(result.raw.XM, '张三');
});

test('catalog search replays kcbcx dqxnxq + qxfbkccx with exact querySetting and client filters', async () => {
  const { client, requests } = createReplayClient({
    '/jwapp/sys/kcbcx/modules/bjkcb/dqxnxq.do': {
      code: '0',
      datas: { dqxnxq: { rows: [{ DM: '2026-2027-1' }] } }
    },
    '/jwapp/sys/kcbcx/modules/qxkcb/qxfbkccx.do': {
      code: '0',
      datas: {
        qxfbkccx: {
          totalSize: 2,
          rows: [
            {
              JXBID: '2627100001',
              KXH: '01',
              XNXQDM: '2026-2027-1',
              KCH: 'DCS201',
              KCM: '数据结构与算法',
              XF: 4,
              XS: 64,
              SKXS: 48,
              SYXS: 16,
              KKDWDM: '0008',
              KKDWDM_DISPLAY: '计算机学院',
              XXXQDM: '2',
              XXXQDM_DISPLAY: '番禺校区',
              SKJS: '张老师',
              SKBJ: '2023级计算机班',
              YPSJDD: '1-16周 星期一 第1节-第2节',
              KRL: 90,
              XKZRS: 72,
              SFXGXK: '0'
            },
            {
              JXBID: '2627100002',
              KXH: '02',
              XNXQDM: '2026-2027-1',
              KCH: 'ENG101',
              KCM: '大学英语',
              XF: 2,
              XS: 36,
              SKXS: 36,
              SYXS: 0,
              KKDWDM: '0030',
              KKDWDM_DISPLAY: '外国语学院',
              XXXQDM: '0',
              XXXQDM_DISPLAY: '石牌校区',
              SKJS: '李老师',
              SKBJ: '2023级英语班',
              YPSJDD: '1-16周 星期三 第3节-第4节',
              KRL: 60,
              XKZRS: 55,
              SFXGXK: '1'
            }
          ]
        }
      }
    }
  });

  const res = await searchCatalog(client, { name: '数据', campus: '番禺', department: '计算机' });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url.pathname, '/jwapp/sys/kcbcx/modules/bjkcb/dqxnxq.do');
  assert.equal(requests[1].url.pathname, '/jwapp/sys/kcbcx/modules/qxkcb/qxfbkccx.do');
  assert.equal(requests[1].init.headers.Referer, 'https://jw.jnu.edu.cn/jwapp/sys/kcbcx/*default/index.do#/qxkcb');

  const form = new URLSearchParams(requests[1].init.body);
  assert.equal(form.get('*order'), '+KKDWDM,+KCH,+KXH');
  assert.equal(form.get('pageSize'), '100');
  assert.deepEqual(JSON.parse(form.get('querySetting')), [
    { name: 'XNXQDM', value: '2026-2027-1', linkOpt: 'and', builder: 'equal' },
    [
      { name: 'RWZTDM', value: '1', linkOpt: 'and', builder: 'equal' },
      { name: 'RWZTDM', linkOpt: 'or', builder: 'isNull' }
    ],
    { name: 'KCM', value: '数据', linkOpt: 'and', builder: 'include' }
  ]);

  assert.equal(res.term, '2026-1');
  assert.equal(res.count, 1);
  assert.equal(res.courses[0].courseCode, 'DCS201');
  assert.equal(res.courses[0].isGeneralElective, false);
});

test('program view & search bootstrap xywccx before qxfacx sequentially and support --program-id', async () => {
  const { client, requests } = createReplayClient({
    '/jsonp/userDesktopInfo.json': { hasLogin: true, userId: '23000001', userName: '张三' },
    [`/jwapp/sys/funauthapp/api/changeAppRole/xywccx/${STUDENT_ROLE_ID}.do`]: { success: true },
    [`/jwapp/sys/funauthapp/api/changeAppRole/qxfacx/${STUDENT_ROLE_ID}.do`]: { success: true },
    '/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do': {
      code: '0',
      datas: {
        grpyfacx: {
          rows: [{
            XH: '23000001',
            PYFADM: 'MOCK-PROG-001',
            PYFAMC: '2023级计算机学院计算机科学与技术内招生主修培养方案',
            ZYDM: '080901',
            XZNJ: '2023',
            XDLXDM_DISPLAY: '主修'
          }]
        }
      }
    },
    '/jwapp/sys/jwpubapp/modules/pyfa/qxpyfacx.do': {
      code: '0',
      datas: {
        qxpyfacx: {
          rows: [{
            PYFADM: 'MOCK-PROG-001',
            PYFAMC: '2023级计算机学院计算机科学与技术内招生主修培养方案',
            NJDM: '2023',
            DWDM_DISPLAY: '信息科学技术学院',
            ZYDM: '080901',
            ZYDM_DISPLAY: '计算机科学与技术',
            XZNX: 4,
            ZSYQXF: 160,
            XWDM_DISPLAY: '工学学士学位'
          }]
        }
      }
    },
    '/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do': {
      code: '0',
      datas: {
        kzcx: {
          rows: [{
            KZH: 'G-REQ',
            FKZH: '-1',
            KZM: '通识教育必修课',
            KCLBDM: '01',
            KZLXDM_DISPLAY: '课组',
            ZSXDXF: 27,
            KCZXF: 27,
            KCZMS: 1,
            KCZXS: 36
          }]
        }
      }
    },
    '/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do': {
      code: '0',
      datas: {
        kzkccx: {
          rows: [{
            KCH: 'FL101',
            KCM: '大学外语（I）',
            KZH: 'G-REQ',
            KZM: '通识教育必修课',
            KCXZDM_DISPLAY: '必修',
            XF: '2.0',
            XS: '36.0',
            KTJSXS: 36,
            SYXS: 0,
            KCSJXS: 0,
            KKDWDM_DISPLAY: '外国语学院',
            KSLXDM_DISPLAY: '笔试',
            XNXQ_DISPLAY: '2026-2027学年 第1学期',
            XDXQ: '1',
            SFZGKC: '0'
          }]
        }
      }
    },
    '/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do': {
      code: '0',
      datas: {
        qxpyfacxzl: {
          totalSize: 1,
          rows: [{
            PYFADM: 'MOCK-PROG-001',
            PYFAMC: '2023级计算机学院计算机科学与技术内招生主修培养方案',
            NJDM: '2023',
            NJDM_DISPLAY: '2023级',
            DWDM: '08',
            DWDM_DISPLAY: '信息科学技术学院',
            ZYDM: '080901',
            ZYDM_DISPLAY: '计算机科学与技术',
            XDLXDM_DISPLAY: '主修',
            PYCCDM_DISPLAY: '本科',
            XWDM_DISPLAY: '工学学士学位',
            XZNX: 4,
            ZSYQXF: 160
          }]
        }
      }
    }
  });

  const viewRes = await viewProgram(client, { category: '01', search: '外语' });
  const paths = requests.map((r) => r.url.pathname);
  assert.deepEqual(paths, [
    `/jwapp/sys/funauthapp/api/changeAppRole/xywccx/${STUDENT_ROLE_ID}.do`,
    '/jsonp/userDesktopInfo.json',
    '/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do',
    `/jwapp/sys/funauthapp/api/changeAppRole/qxfacx/${STUDENT_ROLE_ID}.do`,
    '/jwapp/sys/jwpubapp/modules/pyfa/qxpyfacx.do',
    '/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do',
    '/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do'
  ]);
  assert.equal(viewRes.student.programId, 'MOCK-PROG-001');
  assert.equal(viewRes.basic.minGraduationCredits, 160);
  assert.equal(viewRes.totalCourses, 1);
  assert.equal(viewRes.courseGroups['通识教育必修课'].courses[0].categoryCode, '01');

  requests.length = 0;
  const byId = await viewProgram(client, { programId: 'MOCK-PROG-001' });
  assert.equal(byId.student, null);
  assert.deepEqual(requests.map((r) => r.url.pathname), [
    `/jwapp/sys/funauthapp/api/changeAppRole/qxfacx/${STUDENT_ROLE_ID}.do`,
    '/jwapp/sys/jwpubapp/modules/pyfa/qxpyfacx.do',
    '/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do',
    '/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do'
  ]);

  requests.length = 0;
  const searchRes = await searchPrograms(client, { grade: '2023级', name: '计算机' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.pathname, '/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do');
  const form = new URLSearchParams(requests[0].init.body);
  assert.equal(form.get('*order'), '-NJDM,+DWDM,+ZYDM');
  assert.deepEqual(JSON.parse(form.get('querySetting')), [
    { name: 'FAZTDM', caption: '', builder: 'equal', linkOpt: 'AND', value: '99' },
    { name: 'PYFAMC', builder: 'include', linkOpt: 'AND', value: '计算机' },
    { name: 'NJDM', builder: 'equal', linkOpt: 'AND', value: '2023' }
  ]);
  assert.equal(searchRes.count, 1);
  assert.equal(searchRes.programs[0].programId, 'MOCK-PROG-001');
});

test('completion summary replays xywccx endpoints, supports needsCalculation fallback, and completion courses fails closed', async () => {
  let auditRows = [{
    XH: '23000001',
    PYFADM: 'MOCK-PROG-001',
    PYFAMC: '2023级计算机学院计算机科学与技术内招生主修培养方案',
    XDLXDM: '01',
    YQXF: '160.0',
    WCXF: '120.0',
    XKXF: 12,
    PJJD: '3.95',
    JSSFTG: '0',
    CZSJ: '2026-12-07 16:00:00'
  }];

  const { client, requests } = createReplayClient({
    '/jsonp/userDesktopInfo.json': { hasLogin: true, userId: '23000001', userName: '张三' },
    '/jwapp/sys/xywccx/modules/xywccx/cxdqxnxq.do': {
      code: '0',
      datas: { cxdqxnxq: { rows: [{ DM: '2026-2027-1' }] } }
    },
    '/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do': {
      code: '0',
      datas: {
        grpyfacx: {
          rows: [{
            XH: '23000001',
            PYFADM: 'MOCK-PROG-001',
            PYFAMC: '2023级计算机学院计算机科学与技术内招生主修培养方案',
            ZYDM: '080901',
            XZNJ: '2023',
            XDLXDM: '01',
            XDLXDM_DISPLAY: '主修',
            ZSYQXF: 160,
            YWCXF: 0
          }]
        }
      }
    },
    '/jwapp/sys/xywccx/modules/xywccx/cxscfa.do': () => ({
      code: '0',
      datas: { cxscfa: { rows: auditRows } }
    }),
    '/jwapp/sys/xywccx/modules/xywccx/cxscfakz.do': {
      code: '0',
      datas: {
        cxscfakz: {
          rows: [{
            KZH: 'G-REQ',
            FKZH: '-1',
            KZM: '通识教育必修课',
            KCLBDM: '01',
            KZLXDM: '01',
            YQXF: '27.0',
            WCXF: '27.0',
            XKXF: 0,
            SFTG: '1',
            WCMS: 2,
            YQMS: 2
          }]
        }
      }
    },
    '/jwapp/sys/xywccx/modules/xywccx/cxfakzyxxfgj.do': {
      code: '0',
      datas: { cxfakzyxxfgj: { rows: [{ XKXF: 18 }] } }
    }
  });

  const summary = await completionSummary(client);
  assert.equal(summary.term, '2026-1');
  assert.equal(summary.overview.completionRate, 75);
  assert.equal(summary.overview.enrolledCredits, 18);
  assert.equal(summary.overview.needsCalculation, false);
  assert.equal(summary.categories.length, 1);
  assert.equal(requests.filter((r) => r.url.pathname.endsWith('cxfakzyxxfgj.do')).length, 1);

  auditRows = [];
  const uncalculated = await completionSummary(client);
  assert.equal(uncalculated.overview.needsCalculation, true);
  assert.equal(uncalculated.overview.finishedCredits, 0);
  assert.equal(uncalculated.overview.completionRate, 0);
  assert.deepEqual(uncalculated.categories, []);

  let touched = false;
  await assert.rejects(
    () => completionCourses({ post: () => { touched = true; } }),
    { code: 'UPSTREAM_NOT_CAPTURED' }
  );
  assert.equal(touched, false);
});

test('exam deferred replays hksq cxcs and hksqcx without leaking student PII', async () => {
  const { client, requests } = createReplayClient({
    '/jsonp/userDesktopInfo.json': { hasLogin: true, userId: '23000001', userName: '张三' },
    '/jwapp/sys/hksq/modules/hksq/cxcs.do': {
      code: '0',
      datas: {
        cxcs: {
          rows: [{
            SFQY: '1',
            CSSM: '2026-2027-1',
            CSZA: '2026-12-20 08:00:00',
            CSZB: '2027-01-20 23:58:59',
            CSZC: '请及时提交证明材料。'
          }]
        }
      }
    },
    '/jwapp/sys/hksq/modules/hksq/hksqcx.do': {
      code: '0',
      datas: {
        hksqcx: {
          totalSize: 1,
          rows: [{
            WID: 'MOCK-HKSQ-001',
            XNXQDM: '2026-2027-1',
            XH: '23000001',
            XM: '张三',
            JXBID: '2627100001',
            KCH: 'DCS201',
            KCM: '数据结构与算法',
            KXH: '01',
            XF: '4.0',
            SKJS: '张老师',
            KKDWDM_DISPLAY: '信息科学技术学院',
            KSSJMS: '2027-01-19 10:20-12:10',
            KSDD: '番禺教学大楼214室',
            HKYY_DISPLAY: '病假',
            SQYY: '急性肠胃炎住院',
            SFYGHK: '0',
            SQZTDM_DISPLAY: '待审核',
            SFSHTG: null,
            CZSJ: '2026-12-07 10:00:00',
            CZIP: '10.0.0.1'
          }]
        }
      }
    }
  });

  const res = await listDeferredExams(client);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url.pathname, '/jwapp/sys/hksq/modules/hksq/cxcs.do');
  assert.equal(requests[1].url.pathname, '/jsonp/userDesktopInfo.json');
  assert.equal(requests[2].url.pathname, '/jwapp/sys/hksq/modules/hksq/hksqcx.do');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(requests[2].init.body).get('querySetting')),
    [
      { name: 'XNXQDM', value: '2026-2027-1', linkOpt: 'and', builder: 'equal' },
      { name: 'XH', value: '23000001', linkOpt: 'and', builder: 'equal' },
      { name: 'TSYYDM', value: 0, linkOpt: 'and', builder: 'equal' }
    ]
  );

  assert.equal(res.term, '2026-1');
  assert.equal(res.window.enabled, true);
  assert.equal(res.window.configuredTerm, '2026-1');
  assert.equal(res.applications.length, 1);
  assert.equal(res.applications[0].courseName, '数据结构与算法');
  assert.equal(res.applications[0].location, '番禺校区教学楼214室');
  assert.equal(Object.hasOwn(res.applications[0], 'XH'), false);
  assert.equal(Object.hasOwn(res.applications[0], 'XM'), false);
  assert.equal(Object.hasOwn(res.applications[0], 'CZIP'), false);
});

test('eval status & list replay wspjyyapp endpoints, strip HTML, and split teachers', async () => {
  const { client, requests } = createReplayClient({
    '/jwapp/sys/wspjyyapp/modules/xspj/cxxtcs.do': {
      code: '0',
      datas: { cxxtcs: { rows: [{ CSZA: '2026-2027-1' }] } }
    },
    '/jwapp/sys/wspjyyapp/modules/xspj/cxxspjwcqk.do': {
      code: '0',
      datas: { cxxspjwcqk: { rows: [{ ZS: '2', YPS: '1', WPS: '1', GCXPJSL: '1', XSPJSL: '1' }] } }
    },
    '/jwapp/sys/wspjyyapp/modules/xspj/ggcsts.do': {
      code: '0',
      datas: { ggcsts: { rows: [{ WXTS: '<p>欢迎&nbsp;进入<br>课程评估。</p>' }] } }
    },
    '/jwapp/sys/wspjyyapp/modules/xspj/cxdwpj.do': {
      code: '0',
      datas: {
        cxdwpj: {
          rows: [{
            WJDM: 'MOCK-WJ-001',
            PCDM: 'MOCK-PC-001',
            WJMC: '学生评估课程',
            KCH: 'DCS201',
            KCM: '数据结构与算法',
            KXH: '01',
            JXBID: '2627100001',
            BPJS: '张老师,李老师',
            KSSJ: '2026-12-07 08:00:00',
            JSSJ: '2027-01-20 23:55:55',
            SFKF: '1',
            SFFB: '1',
            SFPG: '0',
            PGLXDM: '05',
            WXTS: '<p>请认真评价</p>'
          }]
        }
      }
    },
    '/jwapp/sys/wspjyyapp/modules/wj/T_PJGL_PC_QUERY.do': {
      code: '0',
      datas: { T_PJGL_PC_QUERY: { rows: [{ PCDM: 'MOCK-PC-001', PCMC: '26271课程评估' }] } }
    }
  });

  const status = await evalStatus(client);
  assert.equal(status.term, '2026-1');
  assert.equal(status.total, 2);
  assert.equal(status.completed, 1);
  assert.equal(status.pending, 1);
  assert.equal(status.allCompleted, false);
  assert.equal(status.notice, '欢迎 进入 课程评估。');

  requests.length = 0;
  const list = await listEvaluations(client, { term: '2026-1' });
  assert.deepEqual(requests.map((r) => r.url.pathname), [
    '/jwapp/sys/wspjyyapp/modules/xspj/cxdwpj.do',
    '/jwapp/sys/wspjyyapp/modules/wj/T_PJGL_PC_QUERY.do'
  ]);
  assert.equal(list.count, 1);
  assert.equal(list.evaluations[0].batchName, '26271课程评估');
  assert.deepEqual(list.evaluations[0].teachers, ['张老师', '李老师']);
  assert.equal(list.evaluations[0].notice, '请认真评价');
  assert.equal(list.evaluations[0].open, true);
  assert.equal(list.evaluations[0].evaluated, false);
});
