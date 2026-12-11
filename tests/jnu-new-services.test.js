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
import { listEhallServices } from '../src/modules/ehall.js';
import { parseDutyRosterHtml, parseDutyScheduleListHtml } from '../src/parsers/duty-parser.js';
import { parseEhallServices } from '../src/parsers/ehall-parser.js';
import { parseJwxkCourses, parseJwxkRounds } from '../src/parsers/jwxk-parser.js';
import { parseMynetPayment, parseMynetStatus, validatePaymentUrl } from '../src/parsers/mynet-parser.js';
import { parseNoticeListHtml } from '../src/parsers/notice-parser.js';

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

  const dutyList = await invoke(['duty', 'list']);
  assert.equal(dutyList.code, 0);
  assert.equal(dutyList.body.data.count, 2);
  assert.equal(dutyList.body.data.schedules[0].id, '2026-summer');

  const dutyView = await invoke(['duty', 'view', '--unit', '本科生院']);
  assert.equal(dutyView.code, 0);
  assert.equal(dutyView.body.data.count, 2);
  assert.equal(dutyView.body.data.entries[0].phone, '020-85220001');
  assert.equal(dutyView.body.data.entries[1].location, '番禺校区行政楼108');

  const rounds = await invoke(['jwxk', 'rounds']);
  assert.equal(rounds.code, 0);
  assert.equal(rounds.body.data.rounds[0].roundId, 'JWXK-2026-1-01');

  const selected = await invoke(['jwxk', 'selected']);
  assert.equal(selected.code, 0);
  assert.equal(selected.body.data.courses[0].courseCode, 'DCS201');

  const courses = await invoke(['jwxk', 'courses', '--campus', '番禺']);
  assert.equal(courses.code, 0);
  assert.equal(courses.body.data.count, 1);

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

  for (const args of [
    ['notice', 'list'],
    ['duty', 'list'],
    ['jwxk', 'rounds'],
    ['ehall', 'services'],
    ['mynet', 'status'],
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
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});
