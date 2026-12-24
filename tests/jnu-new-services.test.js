import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exitCodeFor } from '../src/lib/errors.js';
import {
  computeFormatBits,
  computeVersionBits,
  encodeQrMatrix,
  renderQrSvg,
  renderQrTerminal,
  verifyRsBlocks
} from '../src/lib/qrcode.js';
import { run } from '../src/main.js';
import { listDutySchedules, viewDutyRoster } from '../src/modules/duty.js';
import { listEhallServices } from '../src/modules/ehall.js';
import { buildLibrarySearchBody, searchLibrary } from '../src/modules/library.js';
import { downloadNoticeAttachment, listNotices, viewNotice } from '../src/modules/notice.js';
import { getWebvpnStatus, listWebvpnResources } from '../src/modules/webvpn.js';
import {
  buildDutyUnitUrl,
  parseDutyDirectoryHtml,
  parseDutyRosterHtml,
  parseDutyScheduleListHtml,
  parseDutyUnitRosterHtml
} from '../src/parsers/duty-parser.js';
import { parseEhallServices } from '../src/parsers/ehall-parser.js';
import { parseJwxkCourses, parseJwxkRounds } from '../src/parsers/jwxk-parser.js';
import { parseLibrarySearchResponse } from '../src/parsers/library-parser.js';
import { parseMynetPayment, parseMynetStatus, validatePaymentUrl } from '../src/parsers/mynet-parser.js';
import {
  buildNoticeListUrl,
  parseNoticeDetailHtml,
  parseNoticeListHtml,
  parseNoticeListPage,
  resolveNoticeAttachmentUrl,
  resolveNoticeDepartment,
  resolveNoticeDetailTarget,
  sanitizeDownloadFilename
} from '../src/parsers/notice-parser.js';
import {
  parseWebvpnPortalGroups,
  parseWebvpnStatus,
  resolveWebvpnUrl,
  sanitizeWebvpnRaw
} from '../src/parsers/webvpn-parser.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');
const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-new-services-'));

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

test('notice-parser extracts department, normalized ISO date, and resolved URL while ignoring pagination', () => {
  const html = `
    <ul>
      <li><span>[本科生院]</span><a href="/2026/1025/page.htm">选课通知</a><span>2026-10-25</span></li>
      <li><a href="/tz/list2.psp">下一页</a></li>
      <li><a href="/2026/1025/page.htm">重复链接</a><span>2026-10-25</span></li>
    </ul>
  `;
  const parsed = parseNoticeListHtml(html);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].department, '本科生院');
  assert.equal(parsed[0].date, '2026-10-25');
  assert.equal(parsed[0].url, 'https://www.jnu.edu.cn/2026/1025/page.htm');
});

test('duty-parser extracts schedule list and roster rows with rowspan unit inheritance', () => {
  const listHtml = `<ul><li><a href="/2017sjgdwzbhz/detail/test-1">2026年国庆值班安排</a><span>2026-09-28</span></li></ul>`;
  const list = parseDutyScheduleListHtml(listHtml);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'test-1');
  assert.equal(list[0].url, 'https://www.jnu.edu.cn/2017sjgdwzbhz/detail/test-1');

  const tableHtml = `
    <table>
      <tr><th>单位</th><th>值班日期</th><th>值班教师</th><th>联络电话</th><th>值班地点</th></tr>
      <tr><td rowspan="2">总值班室</td><td>2026-10-01</td><td>陈老师</td><td>020-85220001</td><td>行政楼101</td></tr>
      <tr><td>2026-10-02</td><td>李老师</td><td>020-85220002</td><td>行政楼101</td></tr>
    </table>
  `;
  const entries = parseDutyRosterHtml(tableHtml);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].unit, '总值班室');
  assert.equal(entries[1].unit, '总值班室');
  assert.equal(entries[1].teacher, '李老师');
  assert.equal(entries[1].phone, '020-85220002');
  assert.equal(entries[1].location, '行政楼101');
});

test('jwxk, ehall, and mynet parsers normalize payloads and enforce https *.jnu.edu.cn payment URLs', () => {
  const rounds = parseJwxkRounds({ data: [{ roundId: 'R1', roundName: '正选', term: '2026-1', sfkq: '1' }] });
  assert.equal(rounds[0].roundId, 'R1');
  assert.equal(rounds[0].active, true);

  const courses = parseJwxkCourses({ rows: [{ kch: 'CS101', kcm: '计算机导论', jxbrl: 100, yxzrs: 85 }] });
  assert.equal(courses[0].courseCode, 'CS101');
  assert.equal(courses[0].remaining, 15);

  const services = parseEhallServices({
    services: [
      { id: 'S1', name: '在读证明', category: '学籍', studentVisible: true },
      { id: 'S2', name: '内部审批', studentVisible: false }
    ]
  });
  assert.equal(services.length, 1);
  assert.equal(services[0].serviceId, 'S1');

  const infoplusServices = parseEhallServices({
    success: true,
    errno: 0,
    entities: [
      {
        id: 'app-1',
        code: 'PYXQXCDYY',
        name: '番禺校区场地预约',
        uri: 'https://ehall.jnu.edu.cn/infoplus/form/PYXQXCDYY/start',
        tags: '番禺校区,场地服务',
        department: null,
        rating: 60,
        rated: 3,
        visible: true,
        ready: true,
        release: true,
        favorite: false
      },
      {
        id: 'app-2',
        code: 'UNREL',
        name: '未发布测试',
        uri: 'https://ehall.jnu.edu.cn/infoplus/form/UNREL/start',
        visible: true,
        ready: true,
        release: false
      },
      {
        id: 'app-3',
        code: 'HIDDEN',
        name: '隐藏流程',
        visible: false,
        ready: true,
        release: true
      }
    ]
  });
  assert.equal(infoplusServices.length, 1);
  assert.equal(infoplusServices[0].code, 'PYXQXCDYY');
  assert.deepEqual(infoplusServices[0].tags, ['番禺校区', '场地服务']);
  assert.equal(infoplusServices[0].url, 'https://ehall.jnu.edu.cn/infoplus/form/PYXQXCDYY/start');
  assert.equal(infoplusServices[0].rating, 60);

  const status = parseMynetStatus({ account: '23000001', planName: '包月', status: '正常', expiresAt: '2099-12-31' });
  assert.equal(status.account, '23000001');
  assert.equal(status.daysRemaining > 0, true);

  assert.throws(() => validatePaymentUrl('http://cw.jnu.edu.cn/pay'), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => validatePaymentUrl('https://evil.example.com/pay'), { code: 'UPSTREAM_CHANGED' });
  const payment = parseMynetPayment({ orderId: 'ORD1', amount: 20, months: 1, paymentUrl: 'https://cw.jnu.edu.cn/fee/PayList.html?orderNo=ORD1' });
  assert.equal(payment.payPlatform, 'cw.jnu.edu.cn');
});

test('pure-JS QR encoder produces valid RS syndromes, finders, format bits, and SVG across V1..V10', () => {
  assert.equal(computeFormatBits(0), 0x77c4);
  assert.equal(computeVersionBits(7), 0x07c94);

  for (const payload of [
    'https://cw.jnu.edu.cn',
    'https://cw.jnu.edu.cn/fee/PayList.html?orderNo=MOCK-NET-20261026',
    `https://cw.jnu.edu.cn/fee/PayList.html?orderNo=${'A'.repeat(180)}`
  ]) {
    const qr = encodeQrMatrix(payload);
    assert.equal(qr.size, 17 + 4 * qr.version);
    assert.equal(verifyRsBlocks(qr.blocks), true);
    assert.equal(qr.modules[4 * qr.version + 9][8], true);
    assert.equal(qr.modules[0][0], true);
    assert.equal(qr.modules[3][3], true);
    assert.equal(qr.modules[1][1], false);
  }

  const termQr = renderQrTerminal('https://cw.jnu.edu.cn/fee/PayList.html?orderNo=MOCK');
  assert.equal(termQr.split('\n').length > 10, true);
  const svgQr = renderQrSvg('https://cw.jnu.edu.cn/fee/PayList.html?orderNo=MOCK');
  assert.match(svgQr, /^<\?xml version="1\.0"/);
  assert.match(svgQr, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
});

test('CLI contract: duty, jwxk, ehall, mynet, auth --service, and logged-out checks in mock mode', async () => {
  const authSilab = await invoke(['auth', 'login', '--service', 'silab']);
  assert.equal(authSilab.code, 0);
  assert.equal(authSilab.body.data.entryUrl, 'https://silab.jnu.edu.cn');

  const authWebvpn = await invoke(['auth', 'login', '--service', 'webvpn']);
  assert.equal(authWebvpn.code, 0);
  assert.equal(authWebvpn.body.data.entryUrl, 'https://webvpn.jnu.edu.cn/');

  const dutyList = await invoke(['duty', 'list']);
  assert.equal(dutyList.code, 0);
  assert.equal(dutyList.body.data.sourceUrl, 'https://webapi4.jnu.edu.cn/jqzb/');
  assert.equal(dutyList.body.data.title, '2027年元旦节各单位值班汇总');
  assert.equal(dutyList.body.data.totalUnits, 4);
  assert.equal(dutyList.body.data.availableUnits, 2);
  assert.equal(dutyList.body.data.count, 4);

  const dutyAvailable = await invoke(['duty', 'list', '--available']);
  assert.equal(dutyAvailable.code, 0);
  assert.equal(dutyAvailable.body.data.count, 2);
  assert.equal(dutyAvailable.body.data.units[0].unitId, '157');
  assert.equal(dutyAvailable.body.data.units[0].unit, '图书馆');

  const dutyView = await invoke(['duty', 'view', '--unit', '图书馆']);
  assert.equal(dutyView.code, 0);
  assert.equal(dutyView.body.data.unitId, '157');
  assert.equal(dutyView.body.data.unitRemark, '假期开馆时间调整，请联系值班室');
  assert.equal(dutyView.body.data.count, 2);
  assert.equal(dutyView.body.data.entries[0].phone, '020-85220001');
  assert.equal(dutyView.body.data.entries[0].mobile, '13800000001');
  assert.equal(dutyView.body.data.entries[0].leader, '林老师');
  assert.equal(dutyView.body.data.entries[0].leaderPhone, '13800000002');
  assert.equal(dutyView.body.data.entries[1].location, '番禺图书馆208');

  const dutyPending = await invoke(['duty', 'view', '--unit', '本科生院']);
  assert.equal(dutyPending.code, 0);
  assert.equal(dutyPending.body.data.hasData, false);
  assert.equal(dutyPending.body.data.count, 0);

  const rounds = await invoke(['jwxk', 'rounds']);
  assert.equal(rounds.code, 0);
  assert.equal(rounds.body.data.count, 3);
  assert.equal(rounds.body.data.rounds[0].roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(rounds.body.data.student.campusName, '番禺校区');

  const selected = await invoke(['jwxk', 'selected']);
  assert.equal(selected.code, 0);
  assert.equal(selected.body.data.roundId, 'MOCK-ROUND-MAIN-02');
  assert.equal(selected.body.data.courses[0].courseCode, 'DCS201');
  assert.equal(selected.body.data.creditSummary.selectedCredits, 18);

  const courses = await invoke(['jwxk', 'courses', '--campus', '番禺']);
  assert.equal(courses.code, 0);
  assert.equal(courses.body.data.courseListType, 'TJKC');
  assert.equal(courses.body.data.count, 2);

  const classDetail = await invoke(['jwxk', 'detail', '--class-id', '2627200001']);
  assert.equal(classDetail.code, 0);
  assert.equal(classDetail.body.data.detail.courseCode, 'DCS201');
  assert.equal(classDetail.body.data.detail.limits.length, 2);

  const services = await invoke(['ehall', 'services', '--search', '场地']);
  assert.equal(services.code, 0);
  assert.equal(services.body.data.total, 3);
  assert.equal(services.body.data.count, 1);
  assert.equal(services.body.data.services[0].code, 'PYXQXCDYY');
  assert.equal(services.body.data.services[0].name, '番禺校区场地预约');

  const taggedServices = await invoke(['ehall', 'services', '--category', '信息化']);
  assert.equal(taggedServices.code, 0);
  assert.equal(taggedServices.body.data.count, 1);
  assert.equal(taggedServices.body.data.services[0].code, 'JNUYXSYZP');

  const netStatus = await invoke(['mynet', 'status']);
  assert.equal(netStatus.code, 0);
  assert.equal(netStatus.body.data.expiresAt, '2027-01-01 00:00:00');
  assert.equal(netStatus.body.data.planName, '网络接入服务(双终端)');
  assert.equal(netStatus.body.data.monthlyFee, 30);
  assert.equal(netStatus.body.data.yearFee, 300);
  assert.equal(netStatus.body.data.canRenew, true);
  assert.equal(netStatus.body.data.services.length, 2);

  const netQuote = await invoke(['mynet', 'pay', '--months', '1', '--quote']);
  assert.equal(netQuote.code, 0);
  assert.equal(netQuote.body.data.quoteOnly, true);
  assert.equal(netQuote.body.data.amount, 30);
  assert.equal(netQuote.body.data.months, 1);

  const qrSvgPath = join(tempHome, 'mynet-pay.svg');
  const netPay = await invoke(['mynet', 'pay', '--months', '1', '--qr-out', qrSvgPath]);
  assert.equal(netPay.code, 0);
  assert.equal(netPay.body.data.quoteOnly, false);
  assert.equal(netPay.body.data.orderId, 'MOCK-90000001');
  assert.equal(netPay.body.data.amount, 30);
  assert.equal(netPay.body.data.months, 1);
  assert.equal(netPay.body.data.paymentUrl, 'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=MOCK-90000001');
  assert.equal(netPay.body.data.payPlatform, 'pay.jnu.edu.cn');
  assert.equal(netPay.body.data.qr.svgPath, qrSvgPath);
  assert.equal(existsSync(qrSvgPath), true);
  assert.match(readFileSync(qrSvgPath, 'utf8'), /<svg /);

  const webvpnStatus = await invoke(['webvpn', 'status', '--raw']);
  assert.equal(webvpnStatus.code, 0);
  assert.equal(webvpnStatus.body.data.entryUrl, 'https://webvpn.jnu.edu.cn/');
  assert.equal(webvpnStatus.body.data.title, '电子资源远程访问系统');
  assert.equal(webvpnStatus.body.data.loggedIn, true);
  assert.equal(webvpnStatus.body.data.userType, 'out');
  assert.equal(webvpnStatus.body.data.selfAccess, false);
  assert.equal(webvpnStatus.body.data.username, undefined);
  assert.equal(webvpnStatus.body.data.raw.userInfo.username, '<redacted>');
  assert.equal(webvpnStatus.body.data.raw.userInfo.vpnParam1, '<redacted>');

  const webvpnResources = await invoke(['webvpn', 'resources', '--group', '图书馆', '--search', 'OPAC']);
  assert.equal(webvpnResources.code, 0);
  assert.equal(webvpnResources.body.data.total, 4);
  assert.equal(webvpnResources.body.data.totalMatched, 1);
  assert.equal(webvpnResources.body.data.count, 1);
  assert.equal(webvpnResources.body.data.groups.length, 2);
  assert.equal(webvpnResources.body.data.resources[0].name, 'OPAC馆藏书目检索');
  assert.equal(webvpnResources.body.data.resources[0].host, 'libjz.jnu.edu.cn');
  assert.match(webvpnResources.body.data.resources[0].vpnUrl, /^https:\/\/webvpn\.jnu\.edu\.cn\/https\//);

  for (const args of [
    ['notice', 'list'],
    ['duty', 'list'],
    ['jwxk', 'rounds'],
    ['jwxk', 'selected'],
    ['jwxk', 'courses'],
    ['jwxk', 'detail', '--class-id', '2627200001'],
    ['ehall', 'services'],
    ['mynet', 'status'],
    ['webvpn', 'status'],
    ['webvpn', 'resources'],
    ['fee', 'unpaid'],
    ['fee', 'paid'],
    ['fee', 'orders']
  ]) {
    const loggedOut = await invoke(args, { JNU_MOCK_LOGGED_OUT: '1' });
    assert.equal(loggedOut.code, 3, `${args.join(' ')} must require login when logged out`);
    assert.equal(loggedOut.body.error.code, 'LOGIN_REQUIRED');
  }

  const realQrPath = join(tempHome, 'should-not-exist.svg');
  const realPay = await invoke(['mynet', 'pay', '--qr-out', realQrPath], {
    JNU_BACKEND: undefined,
    JNU_MOCK_FILE: undefined
  });
  assert.equal(realPay.code, 3);
  assert.equal(realPay.body.error.code, 'LOGIN_REQUIRED');
  assert.equal(existsSync(realQrPath), false);
});

test('ehall services replays POST /taskcenter/api/me/apps via direct CAS exchange and maps errors', async () => {
  const casState = {
    cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/', expires: -1 }]
  };
  const calls = [];
  const replayFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ method: init.method ?? 'GET', url: parsed.href, headers: init.headers ?? {} });

    if (parsed.origin === 'https://ehall.jnu.edu.cn' && parsed.pathname === '/taskcenter/workflow/index') {
      if (parsed.searchParams.has('ticket') || String(init.headers?.Cookie ?? '').includes('JSESSIONID=ehall-sess')) {
        return new Response('<html>ehall</html>', {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'JSESSIONID=ehall-sess; Path=/; HttpOnly'
          }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fehall.jnu.edu.cn%2Ftaskcenter%2Fworkflow%2Findex' }
      });
    }
    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index?ticket=ST-ehall-mock' }
      });
    }
    if (parsed.origin === 'https://ehall.jnu.edu.cn' && parsed.pathname === '/taskcenter/api/me/apps') {
      return new Response(JSON.stringify({
        success: true,
        errno: 0,
        error: 'Succeed.',
        total: 3,
        nextToken: null,
        entities: [
          {
            id: 'app-1',
            code: 'PYXQXCDYY',
            name: '番禺校区场地预约',
            uri: 'https://ehall.jnu.edu.cn/infoplus/form/PYXQXCDYY/start',
            tags: '番禺校区',
            department: null,
            visible: true,
            ready: true,
            release: true,
            favorite: false
          },
          {
            id: 'app-2',
            code: 'XZXX',
            name: '暨南大学校长信箱',
            uri: 'https://ehall.jnu.edu.cn/infoplus/form/XZXX/start',
            tags: '党政办公室',
            department: '党政办公室',
            visible: true,
            ready: true,
            release: true,
            favorite: false
          },
          {
            id: 'app-3',
            code: 'UNREL',
            name: '未发布测试',
            uri: 'https://ehall.jnu.edu.cn/infoplus/form/UNREL/start',
            tags: '测试实例',
            visible: true,
            ready: true,
            release: false
          }
        ]
      }), { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' } });
    }
    return new Response('missing', { status: 404 });
  };

  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  try {
    const res = await listEhallServices({
      search: 'PYXQXCDYY',
      raw: true,
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(calls[0].url, 'https://ehall.jnu.edu.cn/taskcenter/workflow/index');
    const appsCall = calls.find((c) => c.url === 'https://ehall.jnu.edu.cn/taskcenter/api/me/apps');
    assert.equal(appsCall.method, 'POST');
    assert.equal(appsCall.headers.Referer, 'https://ehall.jnu.edu.cn/taskcenter/workflow/index');
    assert.equal(res.entryUrl, 'https://ehall.jnu.edu.cn/taskcenter/workflow/index');
    assert.equal(res.total, 2);
    assert.equal(res.totalMatched, 1);
    assert.equal(res.count, 1);
    assert.equal(res.services[0].name, '番禺校区场地预约');
    assert.equal(res.raw.errno, 0);

    await assert.rejects(
      () => listEhallServices({
        state: { cookies: [{ name: 'JSESSIONID', value: 'expired', domain: 'ehall.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://icas.jnu.edu.cn/cas/login' } }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listEhallServices({
        state: { cookies: [{ name: 'JSESSIONID', value: 'stale', domain: 'ehall.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response('', { status: 200 }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listEhallServices({
        state: { cookies: [{ name: 'JSESSIONID', value: 'unauth', domain: 'ehall.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(JSON.stringify({ success: false, errno: 401, error: 'Unauthorized' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listEhallServices({
        state: { cookies: [{ name: 'JSESSIONID', value: 'ok', domain: 'ehall.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response('too many', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED'
    );

    await assert.rejects(
      () => listEhallServices({
        state: { cookies: [{ name: 'JSESSIONID', value: 'ok', domain: 'ehall.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(JSON.stringify({ success: false, errno: 500, error: 'backend busy' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_ERROR' && err.message.includes('backend busy')
    );

    // Stale JSESSIONID + valid CASTGC + HTTP 200 {success:false, errno:401} -> triggers auto CAS exchange & retry.
    const ehallRetryCalls = [];
    const recoveredEhall = await listEhallServices({
      state: {
        cookies: [
          { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
          { name: 'JSESSIONID', value: 'ehall-stale', domain: 'ehall.jnu.edu.cn', path: '/', expires: -1 }
        ]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        ehallRetryCalls.push(parsed.href);
        if (parsed.origin === 'https://ehall.jnu.edu.cn' && parsed.pathname === '/taskcenter/api/me/apps') {
          if (!cookie.includes('JSESSIONID=ehall-fresh')) {
            return new Response(JSON.stringify({ success: false, errno: 401, error: 'Unauthorized' }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          return new Response(JSON.stringify({
            success: true,
            errno: 0,
            entities: [{
              id: 'app-1',
              code: 'PYXQXCDYY',
              name: '番禺校区场地预约',
              uri: 'https://ehall.jnu.edu.cn/infoplus/form/PYXQXCDYY/start',
              visible: true,
              ready: true,
              release: true
            }]
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.origin === 'https://ehall.jnu.edu.cn' && parsed.pathname === '/taskcenter/workflow/index') {
          if (parsed.searchParams.get('ticket') === 'ST-ehall-retry') {
            return new Response('<html>ehall</html>', {
              status: 200,
              headers: { 'content-type': 'text/html', 'set-cookie': 'JSESSIONID=ehall-fresh; Path=/; HttpOnly' }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fehall.jnu.edu.cn%2Ftaskcenter%2Fworkflow%2Findex' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index?ticket=ST-ehall-retry' }
          });
        }
        return new Response('missing', { status: 404 });
      },
      persist: false
    });
    assert.equal(recoveredEhall.count, 1);
    assert.equal(recoveredEhall.services[0].code, 'PYXQXCDYY');
    assert.equal(ehallRetryCalls.filter((u) => u.includes('icas.jnu.edu.cn')).length, 1);
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('webvpn parser validates redirect origin, normalizes portal groups, and redacts PII/secrets', () => {
  assert.equal(
    resolveWebvpnUrl('/https/777264/opac'),
    'https://webvpn.jnu.edu.cn/https/777264/opac'
  );
  assert.throws(() => resolveWebvpnUrl('https://evil.example.com/phish'), { code: 'UPSTREAM_CHANGED' });

  const status = parseWebvpnStatus(
    { username: '2026000001', userType: 'out', selfAccess: false, canVisitConnection: false, canVisitProtocol: [] },
    { data: { title: '电子资源远程访问系统', quick_access: false, show_quick_access: false }, success: true }
  );
  assert.equal(status.loggedIn, true);
  assert.equal(status.title, '电子资源远程访问系统');
  assert.equal(status.username, undefined);

  const sanitized = sanitizeWebvpnRaw({ username: '2026000001', vpnParam1: 'secret', csrf: 'tok', ok: true });
  assert.equal(sanitized.username, '<redacted>');
  assert.equal(sanitized.vpnParam1, '<redacted>');
  assert.equal(sanitized.csrf, '<redacted>');
  assert.equal(sanitized.ok, true);

  const parsed = parseWebvpnPortalGroups({
    data: [
      {
        group: { id: 3, group_name: '图书馆', type: 'common' },
        resource: [
          {
            id: 4,
            group_id: 3,
            resource_type: 'vpn',
            name: '图书馆首页',
            detail: 'lib.jnu.edu.cn',
            url: 'https://lib.jnu.edu.cn/',
            redirect: '/https/abc/'
          }
        ]
      }
    ],
    noAllAccess: false
  });
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].count, 1);
  assert.equal(parsed.resources[0].vpnUrl, 'https://webvpn.jnu.edu.cn/https/abc/');
});

test('webvpn status & resources replay captured endpoints via direct CAS exchange and map errors', async () => {
  const casState = {
    cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/', expires: -1 }]
  };
  const calls = [];
  const replayFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ method: init.method ?? 'GET', url: parsed.href, headers: init.headers ?? {} });

    if (parsed.origin === 'https://webvpn.jnu.edu.cn' && parsed.pathname === '/') {
      if (parsed.searchParams.has('ticket') || String(init.headers?.Cookie ?? '').includes('wengine_vpn_ticketwebvpn_jnu_edu_cn=sess')) {
        return new Response('<html>webvpn</html>', {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'wengine_vpn_ticketwebvpn_jnu_edu_cn=sess; Path=/; HttpOnly'
          }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fwebvpn.jnu.edu.cn%2F' }
      });
    }
    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://webvpn.jnu.edu.cn/?ticket=ST-webvpn-mock' }
      });
    }
    if (parsed.origin === 'https://webvpn.jnu.edu.cn' && parsed.pathname === '/user/info') {
      return new Response(JSON.stringify({
        canVisitConnection: false,
        canVisitProtocol: [],
        initPassword: false,
        selfAccess: false,
        showFAQ: false,
        userType: 'out',
        username: '2026000001',
        vpnParam1: 'wrdvpnisthebest!',
        vpnParam2: 'wrdvpnisthebest!',
        weekPassword: false
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }
    if (parsed.origin === 'https://webvpn.jnu.edu.cn' && parsed.pathname === '/config') {
      return new Response(JSON.stringify({
        data: {
          title: '电子资源远程访问系统',
          quick_access: false,
          show_quick_access: false
        },
        success: true
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }
    if (parsed.origin === 'https://webvpn.jnu.edu.cn' && parsed.pathname === '/user/portal_groups') {
      return new Response(JSON.stringify({
        bastion: [],
        data: [
          {
            id: 0,
            group: { id: 3, group_name: '图书馆', type: 'common' },
            resource: [
              {
                resource_type: 'vpn',
                name: '图书馆首页',
                detail: 'lib.jnu.edu.cn',
                url: 'https://lib.jnu.edu.cn/',
                redirect: '/https/77726476706e69737468656265737421fcfe43d22d3e7d1e7b0c9ce29b5b/',
                id: 4,
                group_id: 3,
                logo: ''
              }
            ],
            type: 'common'
          },
          {
            id: 0,
            group: { id: 2, group_name: '数据库', type: 'common' },
            resource: [
              {
                resource_type: 'vpn',
                name: '中国知网',
                detail: 'www.cnki.net',
                url: 'https://www.cnki.net',
                redirect: '/https/77726476706e69737468656265737421e7e056d2243e635930068cb8/',
                id: 1,
                group_id: 2,
                logo: ''
              }
            ],
            type: 'common'
          }
        ],
        noAllAccess: false
      }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } });
    }
    return new Response('missing', { status: 404 });
  };

  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  try {
    const statusRes = await getWebvpnStatus({
      raw: true,
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(calls[0].url, 'https://webvpn.jnu.edu.cn/');
    assert.equal(statusRes.loggedIn, true);
    assert.equal(statusRes.title, '电子资源远程访问系统');
    assert.equal(statusRes.userType, 'out');
    assert.equal(statusRes.raw.userInfo.username, '<redacted>');
    assert.equal(statusRes.raw.userInfo.vpnParam1, '<redacted>');

    const listRes = await listWebvpnResources({
      group: '2',
      search: 'cnki',
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(listRes.total, 2);
    assert.equal(listRes.totalMatched, 1);
    assert.equal(listRes.count, 1);
    assert.equal(listRes.resources[0].name, '中国知网');
    assert.equal(
      listRes.resources[0].vpnUrl,
      'https://webvpn.jnu.edu.cn/https/77726476706e69737468656265737421e7e056d2243e635930068cb8/'
    );

    await assert.rejects(
      () => getWebvpnStatus({
        state: { cookies: [{ name: 'wengine_vpn_ticketwebvpn_jnu_edu_cn', value: 'expired', domain: 'webvpn.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://icas.jnu.edu.cn/cas/login' } }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => getWebvpnStatus({
        state: { cookies: [{ name: 'wengine_vpn_ticketwebvpn_jnu_edu_cn', value: 'empty', domain: 'webvpn.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(JSON.stringify({ username: '' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listWebvpnResources({
        state: { cookies: [{ name: 'wengine_vpn_ticketwebvpn_jnu_edu_cn', value: 'ok', domain: 'webvpn.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response('too many', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED'
    );

    // Stale webvpn cookie + valid CASTGC + HTTP 200 {username:''} on /user/info and {code:401} on /user/portal_groups -> auto CAS retry succeeds.
    const makeWebvpnRetryFetch = () => async (url, init = {}) => {
      const parsed = new URL(url);
      const cookie = String(init.headers?.Cookie ?? '');
      const fresh = cookie.includes('wengine_vpn_ticketwebvpn_jnu_edu_cn=webvpn-fresh');
      if (parsed.origin === 'https://webvpn.jnu.edu.cn' && parsed.pathname === '/') {
        if (parsed.searchParams.get('ticket') === 'ST-webvpn-retry') {
          return new Response('<html>webvpn</html>', {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'wengine_vpn_ticketwebvpn_jnu_edu_cn=webvpn-fresh; Path=/; HttpOnly'
            }
          });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fwebvpn.jnu.edu.cn%2F' }
        });
      }
      if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://webvpn.jnu.edu.cn/?ticket=ST-webvpn-retry' }
        });
      }
      if (parsed.pathname === '/user/info') {
        return new Response(JSON.stringify(fresh ? { username: '2026000001', userType: 'out' } : { username: '' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (parsed.pathname === '/config') {
        return new Response(JSON.stringify({ data: { title: '电子资源远程访问系统' }, success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (parsed.pathname === '/user/portal_groups') {
        if (!fresh) {
          return new Response(JSON.stringify({ success: false, code: 401, message: 'unauthorized' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({
          data: [{
            group: { id: 3, group_name: '图书馆', type: 'common' },
            resource: [{ id: 4, group_id: 3, resource_type: 'vpn', name: '图书馆首页', detail: 'lib.jnu.edu.cn', url: 'https://lib.jnu.edu.cn/', redirect: '/https/abc/' }]
          }],
          noAllAccess: false
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('missing', { status: 404 });
    };

    const staleWebvpnState = {
      cookies: [
        { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
        { name: 'wengine_vpn_ticketwebvpn_jnu_edu_cn', value: 'webvpn-stale', domain: 'webvpn.jnu.edu.cn', path: '/', expires: -1 }
      ]
    };
    const recoveredWebvpnStatus = await getWebvpnStatus({
      state: staleWebvpnState,
      fetchImpl: makeWebvpnRetryFetch(),
      persist: false
    });
    assert.equal(recoveredWebvpnStatus.loggedIn, true);
    assert.equal(recoveredWebvpnStatus.userType, 'out');

    const recoveredWebvpnRes = await listWebvpnResources({
      state: staleWebvpnState,
      fetchImpl: makeWebvpnRetryFetch(),
      persist: false
    });
    assert.equal(recoveredWebvpnRes.count, 1);
    assert.equal(recoveredWebvpnRes.resources[0].name, '图书馆首页');
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('library parser normalizes asset-search@4 records, campuses, sources, and rejects bad envelopes', () => {
  const parsed = parseLibrarySearchResponse({
    statusCode: 200,
    succeeded: true,
    errors: null,
    data: {
      took: 95,
      filter4count: [
        { key: '(medium_owner:"jnu@1")', doc_count: 12 },
        { key: '(medium_owner:"jnu@2")', doc_count: 340 }
      ],
      hits: {
        total: 352,
        source: [
          {
            _id: 'doc-1',
            doc_type: 1,
            title: '<em>搜索</em>算法导论',
            author: '作者A;作者B',
            publisher: '机械工业出版社',
            pub_year_display: 2024,
            language: 'ZH',
            isbn: '978-7-111-00001-0',
            call_num: 'TP301/1',
            medium_owner: 'jnu@1;jnu@2',
            available_place: '本部四楼中文图书借阅区@jnu;华文学院图书馆流通图书@jnu',
            sourceCollection: [
              {
                title: 'CNKI期刊',
                provider: 'cnkijournal',
                originalAddress: 'https://kns.cnki.net/mock',
                rawUrl: 'https://lib.jnu.edu.cn/redirect?secret=1',
                isOA: false,
                isOwnerProvider: true
              }
            ]
          }
        ]
      }
    }
  });

  assert.equal(parsed.totalHits, 352);
  assert.deepEqual(parsed.counts, { paper: 12, electronic: 340 });
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, '搜索算法导论');
  assert.deepEqual(parsed.items[0].authors, ['作者A', '作者B']);
  assert.deepEqual(parsed.items[0].mediums, ['paper', 'electronic']);
  assert.deepEqual(parsed.items[0].availablePlaces, ['本部四楼中文图书借阅区', '华文学院图书馆流通图书']);
  assert.deepEqual(parsed.items[0].campuses, ['石牌校区', '华文校区']);
  assert.equal(parsed.items[0].sources[0].url, 'https://kns.cnki.net/mock');
  assert.equal(parsed.items[0].sources[0].rawUrl, undefined);

  assert.throws(
    () => parseLibrarySearchResponse({ statusCode: 500, succeeded: false, errors: 'gateway error' }),
    (err) => err.code === 'UPSTREAM_ERROR' && err.message.includes('gateway error')
  );
  assert.throws(
    () => parseLibrarySearchResponse({ statusCode: 200, succeeded: true, data: {} }),
    { code: 'UPSTREAM_CHANGED' }
  );
});

test('library search replays captured asset-search@4 endpoint without login and maps errors', async () => {
  const capturedRequests = [];
  const replayFetch = async (url, init = {}) => {
    capturedRequests.push({
      url,
      method: init.method,
      headers: init.headers,
      body: JSON.parse(init.body)
    });
    return new Response(JSON.stringify({
      statusCode: 200,
      succeeded: true,
      errors: null,
      data: {
        took: 80,
        filter4count: [
          { key: '(medium_owner:"jnu@1")', doc_count: 5 },
          { key: '(medium_owner:"jnu@2")', doc_count: 20 }
        ],
        hits: {
          total: 25,
          source: [
            {
              _id: 'art-zh',
              doc_type: 3,
              title: '中文检索测试',
              author: '张三',
              journal_name: '计算机学报',
              pub_year_display: 2026,
              language: 'ZH',
              medium_owner: 'jnu@2',
              sourceCollection: []
            },
            {
              _id: 'art-en',
              doc_type: 3,
              title: 'English Search Test',
              author: 'Alice',
              journal_name: 'IEEE Access',
              pub_year_display: 2025,
              language: 'EN',
              medium_owner: 'jnu@2',
              sourceCollection: []
            }
          ]
        }
      }
    }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  };

  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  try {
    const expectedBody = buildLibrarySearchBody({ keyword: '检索', fieldSymbol: 'T', page: 2, limit: 10 });
    assert.equal(expectedBody.rule.ruleBody, 'T=@T_1_0_f');
    assert.deepEqual(expectedBody.rule.ruleParameters, [{ key: '@T_1_0_f', value: '检索' }]);

    const res = await searchLibrary({
      query: '检索',
      field: 'title',
      lang: 'en',
      page: 2,
      limit: 10,
      raw: true,
      fetchImpl: replayFetch
    });

    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].url, 'https://lib.jnu.edu.cn/gateway/articlesearch/api/search/asset-search@4');
    assert.equal(capturedRequests[0].method, 'POST');
    assert.equal(capturedRequests[0].body.rule.ruleBody, 'T=@T_1_0_f');
    assert.equal(capturedRequests[0].body.pageIndex, 2);
    assert.equal(capturedRequests[0].body.pageSize, 10);
    assert.equal(capturedRequests[0].body.requestAggsType, 1);

    assert.equal(res.field, 'T');
    assert.equal(res.page, 2);
    assert.equal(res.limit, 10);
    assert.equal(res.langFilter, 'en');
    assert.equal(res.totalHits, 25);
    assert.equal(res.count, 1);
    assert.equal(res.items[0].docId, 'art-en');
    assert.equal(res.raw.statusCode, 200);

    await assert.rejects(
      () => searchLibrary({ query: '检索', fetchImpl: async () => new Response('rate limit', { status: 429 }) }),
      (err) => err.code === 'RATE_LIMITED'
    );

    await assert.rejects(
      () => searchLibrary({ query: '检索', fetchImpl: async () => new Response('<html>oops</html>', { status: 200 }) }),
      (err) => err.code === 'UPSTREAM_CHANGED'
    );

    await assert.rejects(
      () => searchLibrary({
        query: '检索',
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        }
      }),
      (err) => err.code === 'NETWORK_ERROR'
    );
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('notice-parser handles real www.jnu.edu.cn table markup, nested anchors, pagination, and detail pages', () => {
  const listHtml = `
    <header><ul class="menuNav"><li><a href="/2026/0101/c1a1/page.htm">导航链接</a>2026-01-01</li></ul></header>
    <div id="wp_news_w7">
      <div class="xnReportContent table-responsive">
        <table class="table table-striped">
          <tbody>
            <tr>
              <td class="reportTitle">
                <a href="/2026/1201/c2619a868115/page.htm">置顶通知：关于统一身份认证系统升级维护的通知</a>
              </td>
              <td class="unit"><a href="/_s85/wlyjyjszx/list.psp" title="网络与教育技术中心/网络安全工作部">网络与教育技术中心/网络安全工作部</a></td>
              <td class="time">2026-12-01</td>
              <td style="text-align:center;">(793)</td>
            </tr>
            <tr>
              <td class="reportTitle">
                <a href="/2026/1218/c6181a869500/page.htm"><a href='/2026/1218/c6181a869500/page.htm' title='关于申报2027-2028年度重点科研项目申报的通知'>关于申报2027-2028年度重点科研项目申报的...</a></a>
              </td>
              <!-- <td class="unit">社会科学研究处</td> -->
              <td class="unit"><a href="/_s85/shkxyjc/list.psp" title="社会科学研究处">社会科学研究处</a></td>
              <td class="time">2026-12-18</td>
              <td>(648)</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div id="wp_paging_w7">
      <em class="per_count">30</em><em class="all_count">16758</em>
      <a class="prev" href="/tz/list.htm">上一页</a>
      <a class="next" href="/tz/list3.htm">下一页</a>
      <em class="curr_page">2</em>/<em class="all_pages">559</em>
    </div>
  `;

  const parsed = parseNoticeListPage(listHtml, { baseUrl: 'https://www.jnu.edu.cn/tz/list2.psp' });
  assert.equal(parsed.notices.length, 2);
  // Preserves server display order (pinned item first even with earlier date).
  assert.equal(parsed.notices[0].id, '2026/1201/c2619a868115');
  assert.equal(parsed.notices[0].departmentCode, 'wlyjyjszx');
  assert.equal(parsed.notices[0].views, 793);
  // Prefers untruncated title attribute over shorter/equal-length truncated "..." text.
  assert.equal(parsed.notices[1].id, '2026/1218/c6181a869500');
  assert.equal(parsed.notices[1].title, '关于申报2027-2028年度重点科研项目申报的通知');
  assert.equal(parsed.notices[1].department, '社会科学研究处');
  assert.equal(parsed.notices[1].departmentCode, 'shkxyjc');
  assert.equal(parsed.notices[1].views, 648);
  assert.deepEqual(parsed.pagination, {
    page: 2,
    pageSize: 30,
    totalItems: 16758,
    totalPages: 559,
    hasPrev: true,
    hasNext: true
  });

  const detailHtml = `
    <html>
      <head>
        <title>暨南大学</title>
        <script>function doPrint(){var sprnstr="<!--startprint-->";var eprnstr="<!--endprint-->";}</script>
      </head>
      <body>
        <li class="home">
          <a href="/main.htm">首页</a>
          <a href="/xxntz/list.htm">新校内通知</a>
          <a href="/shkxyjc/list.htm">社会科学研究处</a>
        </li>
        <div class="informationTitle"><h3 class="text-left"><span>关于统一身份认证及项目申报的通知</span></h3></div>
        <div class="informationContent informationContent-6181">
          <!--startprint-->
          <p>各学院：</p>
          <p>请通过 icas.jnu.edu.cn 统一身份认证登录系统完成填报。</p>
          <p>
            <img class="sudy-attachment-icon" src="/_ueditor/themes/default/images/icon_doc.gif" />
            <a href="/_upload/article/files/ab/cd/guide.docx" title="附件1 申报指南.docx">附件1 申报指南.docx</a>
          </p>
          <p>
            <img data-layer="photo" src="/_upload/article/images/ab/cd/shot.png" original-src="/_upload/article/images/ab/cd/shot_d.png" sudyfile-attr="{'title':'界面截图.png'}" />
          </p>
          <!--endprint-->
        </div>
        <img src="/_visitcount?siteId=85&amp;type=3&amp;articleId=869500" />
      </body>
    </html>
  `;
  const detail = parseNoticeDetailHtml(detailHtml, {
    url: 'https://www.jnu.edu.cn/2026/1218/c6181a869500/page.psp'
  });
  assert.equal(detail.id, '2026/1218/c6181a869500');
  assert.equal(detail.articleId, '869500');
  assert.equal(detail.title, '关于统一身份认证及项目申报的通知');
  assert.equal(detail.department, '社会科学研究处');
  assert.equal(detail.departmentCode, 'shkxyjc');
  assert.equal(detail.date, '2026-12-18');
  assert.match(detail.content, /统一身份认证登录系统完成填报/);
  assert.doesNotMatch(detail.content, /eprnstr/);
  assert.deepEqual(detail.attachments, [
    {
      name: '附件1 申报指南.docx',
      url: 'https://www.jnu.edu.cn/_upload/article/files/ab/cd/guide.docx'
    }
  ]);
  assert.deepEqual(detail.images, [
    {
      title: '界面截图.png',
      url: 'https://www.jnu.edu.cn/_upload/article/images/ab/cd/shot_d.png'
    }
  ]);

  assert.equal(resolveNoticeDepartment('教务处')?.code, 'jwc');
  assert.equal(resolveNoticeDepartment('JWC')?.code, 'jwc');
  assert.equal(resolveNoticeDepartment('保卫处')?.code, 'bwc');
  assert.equal(resolveNoticeDepartment('办公室'), null);
  assert.equal(buildNoticeListUrl({ departmentCode: 'jwc', page: 2 }), 'https://www.jnu.edu.cn/jwc/list2.psp');

  assert.deepEqual(resolveNoticeDetailTarget({ id: '2026/1218/c6181a869500' }), {
    id: '2026/1218/c6181a869500',
    fetchUrl: 'https://www.jnu.edu.cn/2026/1218/c6181a869500/page.psp',
    pathname: '/2026/1218/c6181a869500/page.psp'
  });
  assert.equal(
    resolveNoticeDetailTarget({ url: 'https://www.jnu.edu.cn/2026/1218/c6181a869500/page.htm' }).fetchUrl,
    'https://www.jnu.edu.cn/2026/1218/c6181a869500/page.psp'
  );
  assert.throws(() => resolveNoticeDetailTarget({}), (err) => err.code === 'INVALID_ARGUMENT');
  assert.throws(
    () => resolveNoticeDetailTarget({ id: '2026/1218/c6181a869500', url: 'https://www.jnu.edu.cn/2026/1218/c6181a869500/page.psp' }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );
  assert.throws(
    () => resolveNoticeDetailTarget({ url: 'https://evil.example.com/2026/1218/c6181a869500/page.psp' }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );
  assert.throws(
    () => resolveNoticeDetailTarget({ id: '../etc/passwd' }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );
  assert.throws(
    () => resolveNoticeDetailTarget({ url: 'https://www.jnu.edu.cn/tz/list.psp' }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );
});

test('notice list and notice view real-mode replay handles CAS HTTPS upgrade, department routes, and errors', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const listHtml = `
    <div id="wp_news_w7"><div class="xnReportContent"><table><tbody>
      <tr>
        <td class="reportTitle"><a href="/2026/1217/c2619a869159/page.htm">关于统一身份认证系统演练的通知</a></td>
        <td class="unit"><a href="/_s85/jwc/list.psp" title="教务处">教务处</a></td>
        <td class="time">2026-12-17</td>
        <td>(120)</td>
      </tr>
    </tbody></table></div></div>
    <div id="wp_paging_w7"><em class="per_count">30</em><em class="all_count">30</em><em class="curr_page">1</em>/<em class="all_pages">1</em></div>
  `;
  const detailHtml = `
    <html><head><title>暨南大学</title></head><body>
      <div class="informationTitle"><h3><span>关于统一身份认证系统演练的通知</span></h3></div>
      <div class="informationContent"><!--startprint--><p>请通过 icas.jnu.edu.cn 统一身份认证核对信息。</p><!--endprint--></div>
    </body></html>
  `;

  try {
    // 1. Auto CAS ticket exchange from CASTGC with http://www.jnu.edu.cn -> https:// upgrade.
    const casRequests = [];
    const casFetch = async (url) => {
      casRequests.push(String(url));
      if (casRequests.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=http%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
        });
      }
      if (casRequests.length === 2) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://www.jnu.edu.cn/tz/list.psp?ticket=ST-notice-1' }
        });
      }
      if (casRequests.length === 3) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'http://www.jnu.edu.cn/tz/list.psp',
            'set-cookie': 'JSESSIONID=portal-ok; Path=/; HttpOnly'
          }
        });
      }
      if (casRequests.length === 4) {
        return new Response(listHtml, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
      }
      return new Response(listHtml, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
    };

    const deptResult = await listNotices({
      department: '教务处',
      page: 2,
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: casFetch,
      persist: false
    });
    assert.equal(casRequests[2], 'https://www.jnu.edu.cn/tz/list.psp?ticket=ST-notice-1');
    assert.equal(casRequests[3], 'https://www.jnu.edu.cn/tz/list.psp');
    assert.equal(casRequests[4], 'https://www.jnu.edu.cn/jwc/list2.psp');
    assert.equal(deptResult.resolvedDepartment.code, 'jwc');
    assert.equal(deptResult.count, 1);
    // Notice mentioning 统一身份认证 must not false-positive as LOGIN_REQUIRED.
    assert.equal(deptResult.notices[0].title, '关于统一身份认证系统演练的通知');

    // 2. viewNotice normalizes .htm -> .psp and fetches detail directly with exact-host cookie.
    const viewRequests = [];
    const portalState = {
      cookies: [{ name: 'JSESSIONID', value: 'portal-ok', domain: 'www.jnu.edu.cn', path: '/', expires: -1 }]
    };
    const viewed = await viewNotice({
      url: 'https://www.jnu.edu.cn/2026/1217/c2619a869159/page.htm',
      state: portalState,
      fetchImpl: async (url) => {
        viewRequests.push(String(url));
        return new Response(detailHtml, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
      },
      persist: false
    });
    assert.deepEqual(viewRequests, ['https://www.jnu.edu.cn/2026/1217/c2619a869159/page.psp']);
    assert.equal(viewed.id, '2026/1217/c2619a869159');
    assert.equal(viewed.title, '关于统一身份认证系统演练的通知');
    assert.match(viewed.content, /统一身份认证核对信息/);

    // 3. Error mapping: 302 to ICAS without CASTGC -> LOGIN_REQUIRED, 429 -> RATE_LIMITED, 404 -> UPSTREAM_ERROR, unexpected HTML -> UPSTREAM_CHANGED.
    await assert.rejects(
      () => listNotices({
        state: portalState,
        fetchImpl: async () => new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=http%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED'
    );

    await assert.rejects(
      () => listNotices({
        state: portalState,
        fetchImpl: async () => new Response('too many requests', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED'
    );

    await assert.rejects(
      () => listNotices({
        state: portalState,
        fetchImpl: async () => new Response('<html><body>maintenance</body></html>', { status: 200 }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_CHANGED'
    );

    await assert.rejects(
      () => viewNotice({
        id: '2026/1217/c2619a999999',
        state: portalState,
        fetchImpl: async () => new Response('not found', { status: 404 }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_ERROR'
    );
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('CLI contract: notice list department route and notice view succeed in mock mode', async () => {
  const jwcList = await invoke(['notice', 'list', '--department', '教务处']);
  assert.equal(jwcList.code, 0);
  assert.equal(jwcList.body.data.sourceUrl, 'https://www.jnu.edu.cn/jwc/list.psp');
  assert.equal(jwcList.body.data.resolvedDepartment.code, 'jwc');
  assert.equal(jwcList.body.data.notices[0].title, '关于开展2026年秋季学期本科课程期中教学检查工作的通知');
  assert.equal(jwcList.body.data.pagination.totalItems, 1);

  const viewed = await invoke(['notice', 'view', '--id', '2026/1023/c2619a100001']);
  assert.equal(viewed.code, 0);
  assert.equal(viewed.body.data.id, '2026/1023/c2619a100001');
  assert.equal(viewed.body.data.articleId, '100001');
  assert.equal(viewed.body.data.department, '教务处');
  assert.equal(viewed.body.data.attachmentCount, 1);
  assert.equal(viewed.body.data.imageCount, 1);
  assert.equal(viewed.body.data.images[0].url, 'https://www.jnu.edu.cn/_upload/article/images/mock/flow_d.png');

  const loggedOut = await invoke(['notice', 'view', '--id', '2026/1023/c2619a100001'], { JNU_MOCK_LOGGED_OUT: '1' });
  assert.equal(loggedOut.code, 3);
  assert.equal(loggedOut.body.error.code, 'LOGIN_REQUIRED');

  const dlDir = mkdtempSync(join(tmpdir(), 'jnu-cli-notice-dl-'));
  try {
    const byId = await invoke(['notice', 'download', '--id', '2026/1023/c2619a100001', '--out', dlDir]);
    assert.equal(byId.code, 0);
    assert.equal(byId.body.data.noticeId, '2026/1023/c2619a100001');
    assert.equal(byId.body.data.attachmentIndex, 1);
    assert.equal(byId.body.data.fileName, '附件1：海外交流申报指南.docx');
    assert.equal(byId.body.data.bytes, Buffer.from('UEsDBBQAAAAIAAA=', 'base64').length);
    assert.deepEqual(readFileSync(byId.body.data.file), Buffer.from('UEsDBBQAAAAIAAA=', 'base64'));

    const explicitFile = join(dlDir, 'custom.png');
    const byUrl = await invoke([
      'notice', 'download',
      '--url', 'https://www.jnu.edu.cn/_upload/article/images/mock/flow_d.png',
      '--out', explicitFile
    ]);
    assert.equal(byUrl.code, 0);
    assert.equal(byUrl.body.data.file, explicitFile);
    assert.equal(byUrl.body.data.contentType, 'image/png');
    assert.deepEqual(readFileSync(explicitFile), Buffer.from('iVBORw0KGgo=', 'base64'));

    const missingOut = await invoke(['notice', 'download', '--id', '2026/1023/c2619a100001']);
    assert.equal(missingOut.code, 2);
    assert.equal(missingOut.body.error.code, 'INVALID_ARGUMENT');

    const badIndex = await invoke(['notice', 'download', '--id', '2026/1023/c2619a100001', '--index', '2', '--out', dlDir]);
    assert.equal(badIndex.code, 2);
    assert.equal(badIndex.body.error.code, 'INVALID_ARGUMENT');
  } finally {
    rmSync(dlDir, { recursive: true, force: true });
  }
});

test('notice download validates URLs, sanitizes filenames, and replays CAS binary download in real mode', async () => {
  assert.equal(
    resolveNoticeAttachmentUrl('/_upload/article/files/ab/cd/guide.pdf').fetchUrl,
    'https://www.jnu.edu.cn/_upload/article/files/ab/cd/guide.pdf'
  );
  assert.throws(() => resolveNoticeAttachmentUrl('https://evil.example.com/a.pdf'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => resolveNoticeAttachmentUrl('https://www.jnu.edu.cn/2026/1023/c2619a1/page.psp'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => resolveNoticeAttachmentUrl('https://www.jnu.edu.cn/_upload/../secret.pdf'), { code: 'INVALID_ARGUMENT' });

  assert.equal(
    sanitizeDownloadFilename('附件1: 申报/指南', { extensionSource: 'guide.docx' }),
    '附件1_ 申报_指南.docx'
  );
  assert.equal(sanitizeDownloadFilename('..', { fallbackName: 'report.pdf' }), 'report.pdf');

  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  const outDir = mkdtempSync(join(tmpdir(), 'jnu-cli-notice-real-dl-'));
  try {
    const casOnlyState = {
      cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
    };
    const seenUrls = [];
    const filePayload = Buffer.from('%PDF-1.7\nmock-pdf-body');
    const detailHtml = `
      <html><head><title>暨南大学</title></head><body>
        <div class="informationTitle"><h3>测试通知</h3></div>
        <div class="informationContent">
          <p>正文内容</p>
          <a href="/_upload/article/files/test/notice-guide.pdf">附件1 指南</a>
        </div>
      </body></html>
    `;

    const fetchImpl = async (url, init = {}) => {
      seenUrls.push(String(url));
      const parsed = new URL(url);
      if (parsed.hostname === 'www.jnu.edu.cn' && parsed.pathname === '/tz/list.psp' && !String(init.headers?.Cookie ?? '').includes('JSESSIONID=')) {
        if (parsed.searchParams.get('ticket') === 'ST-mock-dl') {
          return new Response('<html><div class="xnReportContent"></div></html>', {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'JSESSIONID=portal-dl-ok; Path=/; HttpOnly'
            }
          });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=http%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
        });
      }
      if (parsed.hostname === 'icas.jnu.edu.cn') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://www.jnu.edu.cn/tz/list.psp?ticket=ST-mock-dl' }
        });
      }
      if (parsed.hostname === 'www.jnu.edu.cn' && parsed.pathname === '/2026/1223/c2619a555/page.psp') {
        return new Response(detailHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (parsed.hostname === 'www.jnu.edu.cn' && parsed.pathname === '/_upload/article/files/test/notice-guide.pdf') {
        return new Response(filePayload, {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-disposition': "attachment; filename*=UTF-8''notice-guide.pdf"
          }
        });
      }
      return new Response('not found', { status: 404 });
    };

    const result = await downloadNoticeAttachment({
      id: '2026/1223/c2619a555',
      out: outDir,
      state: casOnlyState,
      fetchImpl,
      persist: false
    });
    assert.equal(result.noticeId, '2026/1223/c2619a555');
    assert.equal(result.fileName, '附件1 指南.pdf');
    assert.equal(result.contentType, 'application/pdf');
    assert.equal(result.bytes, filePayload.length);
    assert.deepEqual(readFileSync(result.file), filePayload);
    // HTTPS upgrade preserved during CAS exchange and single session shared across detail + binary
    assert.ok(seenUrls.includes('https://www.jnu.edu.cn/tz/list.psp?ticket=ST-mock-dl'));
    assert.equal(seenUrls.filter((u) => u.includes('icas.jnu.edu.cn')).length, 1);

    // Login HTML returned for a file URL triggers LOGIN_REQUIRED
    const portalOnlyState = {
      cookies: [{ name: 'JSESSIONID', value: 'stale', domain: 'www.jnu.edu.cn', path: '/', expires: -1 }]
    };
    await assert.rejects(
      () => downloadNoticeAttachment({
        url: 'https://www.jnu.edu.cn/_upload/article/files/test/notice-guide.pdf',
        out: join(outDir, 'fail.pdf'),
        state: portalOnlyState,
        fetchImpl: async () => new Response('<html><head><title>统一身份认证</title></head><body>login</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        }),
        persist: false
      }),
      { code: 'LOGIN_REQUIRED' }
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('duty-parser parses webapi4.jnu.edu.cn/jqzb directory (--!> comments) and 9-column getUnits.php rosters', () => {
  const dirHtml = `
    <div class="contentNav">
      <div class="title"><h2><span>2027年元旦节各单位值班汇总</span></h2></div>
      <!--春节假期值班代码开始 --!>
      <!--<div><h3>国庆节总值班</h3><ul><li id='exits_data'><a href="javascript:" class="on_click">总值班</a></li></ul></div>-->
      <!-- 春节假期值班代码结束 --!>
      <div>
        <h3>党群机关</h3>
        <ul>
          <li>党政办公室</li>
          <li id = 'exits_data'><a href="javascript:" class="on_click"><input id="unitId" class="unitId_2019" type="hidden" value="2019">附属中学</a></li>
        </ul>
      </div>
      <div>
        <h3>校区/学院</h3>
        <ul>
          <li id = 'exits_data'><a href="javascript:" class="on_click"><input id="unitId" class="unitId_717" type="hidden" value="717">示例学院</a></li>
        </ul>
      </div>
    </div>
  `;
  const dir = parseDutyDirectoryHtml(dirHtml);
  assert.equal(dir.title, '2027年元旦节各单位值班汇总');
  assert.deepEqual(dir.categories, ['党群机关', '校区/学院']);
  assert.equal(dir.units.length, 3);
  assert.deepEqual(dir.units[0], {
    unitId: null,
    unit: '党政办公室',
    category: '党群机关',
    hasData: false,
    detailUrl: null
  });
  assert.deepEqual(dir.units[1], {
    unitId: '2019',
    unit: '附属中学',
    category: '党群机关',
    hasData: true,
    detailUrl: 'https://webapi4.jnu.edu.cn/jqzb/getUnits.php?unitId=2019'
  });

  const unitHtml = `
    <div id='show'>
      <h2><span>示例附属中学</span>元旦节值班表</h2>
      <!--<div style="min-width: 755px;">--> <div><span style="font-weight: bold;">单位备注：</span>假期实行封闭管理</div>
      <div class='table-responsive' id='table_show'>
        <table class='table'>
          <tr><th>序号</th><th>值班日期</th><th>值班人员</th><th>电话</th><th>手机号码</th><th>值班地点</th><th>带班领导</th><th>领导电话</th><th id="Bz">备注</th></tr>
          <tr><td>1</td><td>2027-01-01</td><td>张老师、李老师</td><td>85220099</td><td>13800001111</td><td>值班室101</td><td>王领导</td><td>13800002222</td><td>全天值守</td></tr>
        </table>
      </div>
    </div>
  `;
  const roster = parseDutyUnitRosterHtml(unitHtml, { unitId: '2019', fallbackUnit: '附属中学' });
  assert.equal(roster.unitId, '2019');
  assert.equal(roster.unit, '示例附属中学');
  assert.equal(roster.title, '示例附属中学元旦节值班表');
  assert.equal(roster.unitRemark, '假期实行封闭管理');
  assert.equal(roster.entries.length, 1);
  assert.deepEqual(roster.entries[0], {
    index: 1,
    unit: '示例附属中学',
    date: '2027-01-01',
    teacher: '张老师、李老师',
    phone: '85220099',
    mobile: '13800001111',
    location: '值班室101',
    leader: '王领导',
    leaderPhone: '13800002222',
    remark: '全天值守'
  });

  assert.equal(buildDutyUnitUrl('717'), 'https://webapi4.jnu.edu.cn/jqzb/getUnits.php?unitId=717');
  assert.throws(() => buildDutyUnitUrl('abc'), (err) => err.code === 'INVALID_ARGUMENT');
  assert.throws(() => buildDutyUnitUrl('../157'), (err) => err.code === 'INVALID_ARGUMENT');
});

test('duty list and duty view real-mode replay handles auth4 CAS exchange, unit lookup, filters, and errors', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const dirHtml = `
    <div class="contentNav">
      <div class="title"><h2><span>2027年元旦节各单位值班汇总</span></h2></div>
      <div><h3>直属单位</h3><ul>
        <li id='exits_data'><a href="javascript:" class="on_click"><input id="unitId" class="unitId_157" type="hidden" value="157">图书馆</a></li>
        <li id='exits_data'><a href="javascript:" class="on_click"><input id="unitId" class="unitId_160" type="hidden" value="160">网络中心</a></li>
        <li>医学部</li>
      </ul></div>
    </div>
  `;
  const unitHtml = `
    <div id='show'>
      <h2><span>图书馆</span>元旦节值班表</h2>
      <div><span style="font-weight: bold;">单位备注：</span>假期值班请提前联系</div>
      <div id='table_show'><table>
        <tr><th>序号</th><th>值班日期</th><th>值班人员</th><th>电话</th><th>手机号码</th><th>值班地点</th><th>带班领导</th><th>领导电话</th><th>备注</th></tr>
        <tr><td>1</td><td>2027-01-01</td><td>陈老师</td><td>85220001</td><td>13800000001</td><td>总馆101</td><td>林领导</td><td>13800000002</td><td></td></tr>
        <tr><td>2</td><td>2027-01-02</td><td>周老师</td><td>85220002</td><td>13800000003</td><td>总馆102</td><td>王领导</td><td>13800000004</td><td>下午</td></tr>
      </table></div>
    </div>
  `;

  try {
    // 1. Direct CAS ticket exchange via auth4 -> icas -> webapi4/jnu_authentication/public/verify -> /jqzb/.
    const casRequests = [];
    const casFetch = async (url) => {
      casRequests.push(String(url));
      if (casRequests.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=v1' }
        });
      }
      if (casRequests.length === 2) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fauth4.jnu.edu.cn%2Fcas_auth%2Fpublic%2FcasLogin%3FverifyID%3Dv1' }
        });
      }
      if (casRequests.length === 3) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://webapi4.jnu.edu.cn/jnu_authentication/public/verify?verifyID=v2' }
        });
      }
      if (casRequests.length === 4) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://webapi4.jnu.edu.cn/jqzb/',
            'set-cookie': 'PHPSESSID=duty-ok; Path=/; HttpOnly'
          }
        });
      }
      return new Response(dirHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    };

    const listed = await listDutySchedules({
      available: true,
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: casFetch,
      persist: false
    });
    assert.equal(casRequests[0], 'https://webapi4.jnu.edu.cn/jqzb/');
    assert.equal(casRequests[4], 'https://webapi4.jnu.edu.cn/jqzb/');
    assert.equal(listed.totalUnits, 3);
    assert.equal(listed.availableUnits, 2);
    assert.equal(listed.count, 2);

    // 2. viewDutyRoster by --unit resolves unitId, fetches getUnits.php, and filters by --date and --teacher (matching leader too).
    const sessionState = {
      cookies: [{ name: 'PHPSESSID', value: 'duty-ok', domain: 'webapi4.jnu.edu.cn', path: '/', expires: -1 }]
    };
    const seenUrls = [];
    const rosterFetch = async (url) => {
      seenUrls.push(String(url));
      if (String(url) === 'https://webapi4.jnu.edu.cn/jqzb/') {
        return new Response(dirHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (String(url) === 'https://webapi4.jnu.edu.cn/jqzb/getUnits.php?unitId=157') {
        return new Response(unitHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return new Response('', { status: 200 });
    };

    const byUnit = await viewDutyRoster({
      unit: '图书馆',
      teacher: '王领导',
      date: '2027-01-02',
      state: sessionState,
      fetchImpl: rosterFetch,
      persist: false
    });
    assert.deepEqual(seenUrls, [
      'https://webapi4.jnu.edu.cn/jqzb/',
      'https://webapi4.jnu.edu.cn/jqzb/getUnits.php?unitId=157'
    ]);
    assert.equal(byUnit.unitId, '157');
    assert.equal(byUnit.count, 1);
    assert.equal(byUnit.entries[0].teacher, '周老师');

    // 3. Unit without uploaded roster returns hasData: false without requesting getUnits.php.
    const pending = await viewDutyRoster({
      unit: '医学部',
      state: sessionState,
      fetchImpl: rosterFetch,
      persist: false
    });
    assert.equal(pending.hasData, false);
    assert.equal(pending.count, 0);

    // 4. Empty getUnits.php response for unknown numeric --id returns hasData: false cleanly.
    const emptyUnit = await viewDutyRoster({
      id: '999999',
      state: sessionState,
      fetchImpl: rosterFetch,
      persist: false
    });
    assert.equal(emptyUnit.hasData, false);
    assert.equal(emptyUnit.count, 0);

    // 5. Validation & upstream error mapping.
    await assert.rejects(() => viewDutyRoster({}), (err) => err.code === 'INVALID_ARGUMENT');
    await assert.rejects(
      () => viewDutyRoster({ id: '157', unit: '图书馆' }),
      (err) => err.code === 'INVALID_ARGUMENT'
    );
    await assert.rejects(
      () => listDutySchedules({
        state: sessionState,
        fetchImpl: async () => new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=v1' }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED'
    );
    await assert.rejects(
      () => listDutySchedules({
        state: sessionState,
        fetchImpl: async () => new Response('rate limit', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED'
    );

    // 6. Stale PHPSESSID + valid CASTGC: viewDutyRoster recovers when /jqzb/ returns empty body (--unit) or when getUnits.php returns empty body & /jqzb/ redirects (--id).
    const makeDutyRetryFetch = ({ emptyDirOnStale = false } = {}) => async (url, init = {}) => {
      const parsed = new URL(url);
      const cookie = String(init.headers?.Cookie ?? '');
      const fresh = cookie.includes('PHPSESSID=duty-fresh');
      if (parsed.origin === 'https://webapi4.jnu.edu.cn' && parsed.pathname === '/jqzb/') {
        if (fresh) {
          return new Response(dirHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        if (emptyDirOnStale && cookie.includes('PHPSESSID=duty-stale')) {
          return new Response('', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=v1' }
        });
      }
      if (parsed.origin === 'https://auth4.jnu.edu.cn') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fauth4.jnu.edu.cn%2Fcas_auth%2Fpublic%2FcasLogin%3FverifyID%3Dv1' }
        });
      }
      if (parsed.origin === 'https://icas.jnu.edu.cn') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://webapi4.jnu.edu.cn/jnu_authentication/public/verify?verifyID=v2' }
        });
      }
      if (parsed.origin === 'https://webapi4.jnu.edu.cn' && parsed.pathname === '/jnu_authentication/public/verify') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://webapi4.jnu.edu.cn/jqzb/',
            'set-cookie': 'PHPSESSID=duty-fresh; Path=/; HttpOnly'
          }
        });
      }
      if (parsed.origin === 'https://webapi4.jnu.edu.cn' && parsed.pathname === '/jqzb/getUnits.php') {
        if (!fresh) {
          return new Response('', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return new Response(unitHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return new Response('missing', { status: 404 });
    };

    const staleDutyState = {
      cookies: [
        { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
        { name: 'PHPSESSID', value: 'duty-stale', domain: 'webapi4.jnu.edu.cn', path: '/', expires: -1 }
      ]
    };
    const recoveredByUnit = await viewDutyRoster({
      unit: '图书馆',
      state: staleDutyState,
      fetchImpl: makeDutyRetryFetch({ emptyDirOnStale: true }),
      persist: false
    });
    assert.equal(recoveredByUnit.unitId, '157');
    assert.equal(recoveredByUnit.count, 2);

    const recoveredById = await viewDutyRoster({
      id: '157',
      state: staleDutyState,
      fetchImpl: makeDutyRetryFetch({ emptyDirOnStale: false }),
      persist: false
    });
    assert.equal(recoveredById.unitId, '157');
    assert.equal(recoveredById.count, 2);

    // Without CASTGC, an expired session returning empty getUnits.php + 302 /jqzb/ must throw LOGIN_REQUIRED (not hasData:false).
    await assert.rejects(
      () => viewDutyRoster({
        id: '157',
        state: { cookies: [{ name: 'PHPSESSID', value: 'duty-stale', domain: 'webapi4.jnu.edu.cn', path: '/', expires: -1 }] },
        fetchImpl: makeDutyRetryFetch({ emptyDirOnStale: false }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED'
    );
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});
