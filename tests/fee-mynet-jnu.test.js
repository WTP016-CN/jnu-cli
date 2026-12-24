import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';

import { exitCodeFor } from '../src/lib/errors.js';
import { run } from '../src/main.js';
import { recordResponse } from '../src/modules/dev.js';
import { listFeeOrders, listPaidFees, listUnpaidFees } from '../src/modules/fee.js';
import { createMynetPayment, getMynetStatus } from '../src/modules/mynet.js';
import {
  parseFeeInfoList,
  parseOrderRecords,
  parsePaidRecords,
  sanitizeFeeInfoRaw,
  sanitizePaidRecordsRaw
} from '../src/parsers/fee-parser.js';
import {
  parseJnuTimestamp,
  parseMynetRenewOrder,
  parseMynetRenewQuote,
  parseMynetStatus,
  sanitizeMynetRaw
} from '../src/parsers/mynet-parser.js';

const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-fee-mynet-'));

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

async function invoke(args, env = {}) {
  const previous = {};
  const merged = {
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

test('fee parsers normalize bills, paid records, and orders while redacting PII', () => {
  const rawFee = {
    extdata: true,
    total: 1,
    data: [
      {
        Id: 2000001,
        Key: '2026-001-244080',
        Year: 2026,
        FeeRange: { Code: '001', Name: '学年' },
        ChargeProject: { Code: '244080', Name: '高等学校住宿费' },
        Amount: { Amount: 1800, Currency: { Code: 'CNY' } },
        Receivable: 1800,
        NowReceivable: 1800,
        Paid: 0,
        ReceivableBalance: 1800,
        Reduce: 0,
        Delay: 0,
        Loan: 0,
        Overdue: 0,
        IsLocked: false,
        Person: {
          Code: '2026000001',
          Name: '测试同学',
          CodeAndName: '2026000001-测试同学',
          CitizenId: '4400****0000',
          Email: 'test@example.com',
          Mobile: '13800000000',
          DepartmentCode: '0100001',
          DepartmentName: '测试学院'
        }
      }
    ]
  };

  const parsedBills = parseFeeInfoList(rawFee);
  assert.equal(parsedBills.total, 1);
  assert.equal(parsedBills.totalUnpaid, 1800);
  assert.equal(parsedBills.items[0].feeName, '高等学校住宿费');
  assert.equal(parsedBills.items[0].status, '未交费');
  assert.equal(Object.hasOwn(parsedBills.items[0], 'Person'), false);

  const safeFeeRaw = sanitizeFeeInfoRaw(rawFee);
  assert.equal(safeFeeRaw.data[0].Person.Code, '<redacted>');
  assert.equal(safeFeeRaw.data[0].Person.Name, '<redacted>');
  assert.equal(safeFeeRaw.data[0].Person.CitizenId, '<redacted>');
  assert.equal(safeFeeRaw.data[0].Person.Email, '<redacted>');
  assert.equal(safeFeeRaw.data[0].Person.Mobile, '<redacted>');
  assert.equal(safeFeeRaw.data[0].Person.DepartmentName, '测试学院');

  const rawPaid = {
    total: 1,
    data: [
      {
        rybh: '2026000001',
        rymc: '测试同学',
        xmbh: '243060',
        sfnd: 2026,
        xmmc: '高等学校学费',
        sfqjbh: '001',
        sfqjmc: '学年',
        je: 6850,
        yysje: 6850,
        sffsmc: '微信支付',
        cjsj: '2026-09-01',
        dzpjh: '0099000001',
        dzpjpch: '00010001',
        dzjym: 'abc123',
        ywdh: '202609010000000000000000001'
      }
    ]
  };
  const parsedPaid = parsePaidRecords(rawPaid);
  assert.equal(parsedPaid.totalAmount, 6850);
  assert.equal(parsedPaid.records[0].receiptNo, '0099000001');
  assert.equal(Object.hasOwn(parsedPaid.records[0], 'rybh'), false);
  const safePaidRaw = sanitizePaidRecordsRaw(rawPaid);
  assert.equal(safePaidRaw.data[0].rybh, '<redacted>');
  assert.equal(safePaidRaw.data[0].rymc, '<redacted>');

  const parsedOrders = parseOrderRecords({
    total: 1,
    data: [
      {
        OrderNo: '20260901000000001',
        CreateDate: '2026-09-01',
        Amount: 6850,
        PayAmount: 6850,
        ChargeType: { Code: '00009', Name: '微信支付' },
        OrderStatus: '已支付',
        OrderDetailList: [
          {
            ID: 9000001,
            Year: 2026,
            FeeRange: { Name: '学年' },
            Project: { Code: '243060', Name: '高等学校学费' },
            Amount: 6850,
            PayAmount: 6850,
            IsHaveToCharge: true
          }
        ]
      }
    ]
  });
  assert.equal(parsedOrders.orders[0].orderNo, '20260901000000001');
  assert.equal(parsedOrders.orders[0].details[0].mandatory, true);
});

test('fee module replays cw.jnu.edu.cn endpoints via direct CAS ticket exchange and maps auth/429 errors', async () => {
  const casState = {
    cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/', expires: -1 }]
  };
  const calls = [];

  const replayFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ method: init.method ?? 'GET', url: parsed.href, body: init.body ?? null });

    if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/PayList.html') {
      if (parsed.searchParams.has('ticket') || String(init.headers?.Cookie ?? '').includes('ASP.NET_SessionId=fee-session')) {
        return new Response('<html>PayList</html>', {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'ASP.NET_SessionId=fee-session; Path=/; HttpOnly'
          }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee%2FPayList.html' }
      });
    }
    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://cw.jnu.edu.cn/fee/PayList.html?ticket=ST-fee-mock' }
      });
    }
    if (parsed.pathname === '/fee/passport/islogined') {
      return new Response('true', {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      });
    }
    if (parsed.pathname === '/fee/sf/Home/QueryFeeInfo') {
      return new Response(JSON.stringify({
        total: 1,
        data: [
          {
            Id: 2000001,
            Key: '2026-001-244080',
            Year: 2026,
            FeeRange: { Code: '001', Name: '学年' },
            ChargeProject: { Code: '244080', Name: '高等学校住宿费' },
            Amount: { Amount: 1800, Currency: { Code: 'CNY' } },
            Receivable: 1800,
            Paid: 0,
            ReceivableBalance: 1800,
            Person: { Code: '2026000001', Name: '测试同学' }
          }
        ]
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'ASP.NET_SessionId=fee-session; Path=/; HttpOnly'
        }
      });
    }
    if (parsed.pathname === '/fee/sf/Home/QueryPaidRecords') {
      return new Response(JSON.stringify({
        total: 1,
        data: [{ rybh: '2026000001', rymc: '测试同学', xmbh: '243060', sfnd: 2026, xmmc: '高等学校学费', sfqjmc: '学年', je: 6850, sffsmc: '微信支付', cjsj: '2026-09-01' }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/fee/sf/home/GetOrderRecord') {
      return new Response(JSON.stringify({
        total: 1,
        data: [{ OrderNo: '20260901000000001', CreateDate: '2026-09-01', Amount: 6850, PayAmount: 6850, OrderStatus: '已支付', OrderDetailList: [] }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('unexpected', { status: 404 });
  };

  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  try {
    const unpaid = await listUnpaidFees({ includePaid: true, raw: true, state: casState, fetchImpl: replayFetch, persist: false });
    assert.equal(unpaid.count, 1);
    assert.equal(unpaid.items[0].feeName, '高等学校住宿费');
    assert.equal(unpaid.raw.data[0].Person.Code, '<redacted>');
    assert.equal(calls[0].url, 'https://cw.jnu.edu.cn/fee/PayList.html');
    const feeInfoCall = calls.find((c) => c.url.endsWith('/fee/sf/Home/QueryFeeInfo'));
    assert.equal(feeInfoCall.method, 'POST');
    assert.match(feeInfoCall.body, /showPaid=true/);
    assert.match(feeInfoCall.body, /pageIndex=0/);

    const paid = await listPaidFees({ year: 2026, projectCode: '243060', state: casState, fetchImpl: replayFetch, persist: false });
    assert.equal(paid.records[0].feeName, '高等学校学费');
    const paidCall = calls.find((c) => c.url.endsWith('/fee/sf/Home/QueryPaidRecords'));
    assert.match(paidCall.body, /conditions%5B0%5D\.name=xmbh/);
    assert.match(paidCall.body, /conditions%5B0%5D\.value=243060/);
    assert.match(paidCall.body, /conditions%5B1%5D\.value=2026/);

    const orders = await listFeeOrders({ state: casState, fetchImpl: replayFetch, persist: false });
    assert.equal(orders.orders[0].orderNo, '20260901000000001');
    const orderCall = calls.find((c) => c.url.includes('/fee/sf/home/GetOrderRecord'));
    assert.match(orderCall.body, /qa\.pageIndex=0/);
    assert.equal(orderCall.url, 'https://cw.jnu.edu.cn/fee/sf/home/GetOrderRecord');

    await assert.rejects(
      () => listUnpaidFees({
        state: { cookies: [{ name: 'ASP.NET_SessionId', value: 'expired', domain: 'cw.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://icas.jnu.edu.cn/cas/login' } }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listUnpaidFees({
        state: { cookies: [{ name: 'ASP.NET_SessionId', value: 'ok', domain: 'cw.jnu.edu.cn', path: '/' }] },
        fetchImpl: async () => new Response('too many', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED'
    );

    await assert.rejects(
      () => listPaidFees({
        state: {
          cookies: [
            { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/', expires: -1 },
            { name: 'MOD_AMP_AUTH', value: 'jwxt', domain: '.jnu.edu.cn', path: '/', expires: -1 }
          ]
        },
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/PayList.html') {
            return new Response('<html><script>location="/cas"</script></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          return new Response('unexpected', { status: 500 });
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listPaidFees({
        state: { cookies: [{ name: 'ASP.NET_SessionId', value: 'unauth', domain: 'cw.jnu.edu.cn', path: '/' }] },
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          if (parsed.pathname === '/fee/passport/islogined') {
            return new Response('false', { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response('', { status: 200 });
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    await assert.rejects(
      () => listPaidFees({
        state: { cookies: [{ name: 'ASP.NET_SessionId', value: 'stale', domain: 'cw.jnu.edu.cn', path: '/' }] },
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          if (parsed.pathname === '/fee/passport/islogined') {
            return new Response('true', { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (parsed.pathname === '/fee/sf/Home/QueryPaidRecords') {
            return new Response('', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          return new Response('unexpected', { status: 404 });
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // Stale ASP.NET_SessionId + valid CASTGC + HTTP 200 islogined=false -> auto CAS exchange & single retry succeeds.
    const staleFeeCalls = [];
    const staleFeeRes = await listUnpaidFees({
      state: {
        cookies: [
          { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
          { name: 'ASP.NET_SessionId', value: 'expired-fee', domain: 'cw.jnu.edu.cn', path: '/', expires: -1 }
        ]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        staleFeeCalls.push({ url: parsed.href, cookie });
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/passport/islogined') {
          const active = cookie.includes('ASP.NET_SessionId=fee-refreshed');
          return new Response(active ? 'true' : 'false', {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/PayList.html') {
          if (parsed.searchParams.get('ticket') === 'ST-fee-retry') {
            return new Response('<html>PayList</html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'set-cookie': 'ASP.NET_SessionId=fee-refreshed; Path=/; HttpOnly'
              }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee%2FPayList.html' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://cw.jnu.edu.cn/fee/PayList.html?ticket=ST-fee-retry' }
          });
        }
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/sf/Home/QueryFeeInfo') {
          assert.match(cookie, /ASP\.NET_SessionId=fee-refreshed/);
          return new Response(JSON.stringify({
            total: 1,
            data: [{ Id: 2000002, Year: 2026, ChargeProject: { Code: '244080', Name: '高等学校住宿费' }, Receivable: 1800, Paid: 0, ReceivableBalance: 1800 }]
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('unexpected', { status: 404 });
      },
      persist: false
    });
    assert.equal(staleFeeRes.count, 1);
    assert.equal(staleFeeCalls.filter((c) => c.url.includes('icas.jnu.edu.cn')).length, 1);

    // Static HTML JS redirect (location="/cas") succeeds via pure HTTP CAS exchange.
    const jsRedirectCalls = [];
    const jsRedirectRes = await listUnpaidFees({
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        jsRedirectCalls.push(parsed.href);
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/PayList.html') {
          if (parsed.searchParams.get('ticket') === 'ST-fee-js') {
            return new Response('<html>PayList ready</html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'set-cookie': 'ASP.NET_SessionId=fee-js-session; Path=/; HttpOnly'
              }
            });
          }
          return new Response('<html><script>location="/cas"</script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/cas') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee%2FPayList.html' }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://cw.jnu.edu.cn/fee/PayList.html?ticket=ST-fee-js' }
          });
        }
        if (parsed.pathname === '/fee/passport/islogined') {
          return new Response(cookie.includes('ASP.NET_SessionId=fee-js-session') ? 'true' : 'false', {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.pathname === '/fee/sf/Home/QueryFeeInfo') {
          return new Response(JSON.stringify({
            total: 1,
            data: [{ Id: 2000003, Year: 2026, ChargeProject: { Code: '243060', Name: '高等学校学费' }, Receivable: 6850, Paid: 0, ReceivableBalance: 6850 }]
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('unexpected', { status: 404 });
      },
      persist: false
    });
    assert.equal(jsRedirectRes.count, 1);
    assert.equal(jsRedirectRes.items[0].feeName, '高等学校学费');
    assert.ok(jsRedirectCalls.includes('https://cw.jnu.edu.cn/cas'));

    // Pure SPA PayList.html without inline redirect falls back once to browserSsoImpl and succeeds.
    let browserSsoCalls = 0;
    const browserFallbackRes = await listUnpaidFees({
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        if (parsed.origin === 'https://cw.jnu.edu.cn' && parsed.pathname === '/fee/PayList.html') {
          return new Response('<html><body><div id="app">Loading...</div></body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (parsed.pathname === '/fee/passport/islogined') {
          return new Response(cookie.includes('ASP.NET_SessionId=fee-browser') ? 'true' : 'false', {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (parsed.pathname === '/fee/sf/Home/QueryFeeInfo') {
          return new Response(JSON.stringify({
            total: 1,
            data: [{ Id: 2000004, Year: 2026, ChargeProject: { Code: '244080', Name: '高等学校住宿费' }, Receivable: 1800, Paid: 0, ReceivableBalance: 1800 }]
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('unexpected', { status: 404 });
      },
      browserSsoImpl: async ({ service }) => {
        browserSsoCalls += 1;
        assert.equal(service, 'fee');
        return {
          ok: true,
          cookies: [
            { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
            { name: 'ASP.NET_SessionId', value: 'fee-browser', domain: 'cw.jnu.edu.cn', path: '/', expires: -1 }
          ]
        };
      },
      persist: false
    });
    assert.equal(browserSsoCalls, 1);
    assert.equal(browserFallbackRes.count, 1);
    assert.equal(browserFallbackRes.items[0].feeName, '高等学校住宿费');
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('mynet parsers handle CST timestamps, omit/redact PII, and parse renew quotes', () => {
  const expiryMs = parseJnuTimestamp('2027-01-01 00:00:00');
  assert.equal(expiryMs, Date.parse('2027-01-01T00:00:00+08:00'));

  const rawList = {
    msg: 'success',
    code: 0,
    ip: '10.0.0.1',
    topImg: 'data:image/jpeg;base64,AAA',
    isSubidies: false,
    page: {
      list: [
        {
          id: 100001,
          accountKey: '2026000001-1',
          jnuid: '2026000001',
          loginAccount: '2026000001',
          serviceAccount: '2026000001',
          networkTypeId: 130,
          fromDate: '2026-09-01 00:00:00',
          toDate: '2027-01-01 00:00:00',
          campus: '番禺校区',
          building: '番禺校区学生宿舍T1',
          roomNo: '101房1床',
          serviceType: 'internet',
          networkTypeName: '网络接入服务(双终端)',
          username: '测试同学',
          mynetHasPrivileges: true,
          mynetHasRenewPrivileges: true
        },
        {
          id: 100002,
          loginAccount: 'demo@stu2026.jnu.edu.cn',
          serviceType: 'extmail',
          networkTypeName: '学子邮',
          campus: '番禺校区',
          fromDate: '2026-08-01 00:00:00',
          toDate: '2076-08-01 00:00:00',
          username: '测试同学',
          mynetHasRenewPrivileges: false
        }
      ]
    },
    user: {
      username: '测试同学',
      tel: '13800000000',
      email: 'test@example.com',
      roomNo: '101',
      building: 'T1'
    }
  };
  const netType = {
    code: 0,
    networkType: { id: 130, campus: '番禺校区', serviceName: '网络接入服务(双终端)', serviceMoney: 30, yearFee: 300 }
  };

  const now = Date.parse('2026-12-22T00:00:00+08:00');
  const status = parseMynetStatus(rawList, netType, { now });
  assert.equal(status.daysRemaining, 10);
  assert.equal(status.monthlyFee, 30);
  assert.equal(status.yearFee, 300);
  assert.equal(status.services.length, 2);
  const statusJson = JSON.stringify(status);
  assert.doesNotMatch(statusJson, /测试同学|101房1床|番禺校区学生宿舍T1|demo@stu2026\.jnu\.edu\.cn/);

  const sanitized = sanitizeMynetRaw(rawList);
  assert.equal(sanitized.ip, '<redacted>');
  assert.equal(sanitized.topImg, '<omitted>');
  assert.equal(sanitized.page.list[0].username, '<redacted>');
  assert.equal(sanitized.page.list[0].roomNo, '<redacted>');
  assert.equal(sanitized.page.list[0].building, '<redacted>');
  assert.equal(sanitized.page.list[0].accountKey, '<redacted>');
  assert.equal(sanitized.page.list[1].loginAccount, '<redacted>');
  assert.equal(sanitized.user.tel, '<redacted>');
  assert.equal(sanitized.user.email, '<redacted>');

  const quotePayload = {
    code: 0,
    serviceRecord: {
      id: 100001,
      networkTypeId: 130,
      networkTypeName: '网络接入服务(双终端)',
      campus: '番禺校区',
      toDate: '2027-01-01 00:00:00',
      serviceTime: 12,
      serviceMoney: 300,
      memo: '300.0元(12个月)'
    }
  };
  const quote = parseMynetRenewQuote(quotePayload);
  assert.equal(quote.months, 12);
  assert.equal(quote.amount, 300);
  assert.equal(quote.memo, '300.0元(12个月)');

  const parsedOrder = parseMynetRenewOrder(
    { code: 0, msg: 'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=90000001' },
    quotePayload
  );
  assert.equal(parsedOrder.payway, 'alipay');
  assert.equal(parsedOrder.paidImmediately, false);
  assert.equal(parsedOrder.orderId, '90000001');
  assert.equal(parsedOrder.payPlatform, 'pay.jnu.edu.cn');
  assert.equal(parsedOrder.months, 12);
  assert.equal(parsedOrder.amount, 300);

  const immediateOrder = parseMynetRenewOrder({ code: 200, msg: '操作成功' }, quotePayload);
  assert.equal(immediateOrder.paidImmediately, true);
  assert.equal(immediateOrder.paymentUrl, null);
  assert.equal(immediateOrder.orderId, null);
  assert.equal(immediateOrder.payPlatform, null);

  assert.throws(
    () => parseMynetRenewOrder({ code: 0, msg: 'https://evil.example.com/pay' }, quotePayload),
    { code: 'UPSTREAM_CHANGED' }
  );
});

test('mynet real-mode replay handles CAS exchange, status, quote, and renewSaveOrder QR', async () => {
  const casState = {
    cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/', expires: -1 }]
  };
  const calls = [];
  let mynetStage = 0;
  let renewHandler = null;
  let saveOrderHandler = null;
  const replayFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ method: init.method ?? 'GET', url: parsed.href, body: init.body ?? null });

    if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/') {
      if (mynetStage === 0) {
        mynetStage = 1;
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=mock1' }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://mynet.jnu.edu.cn/app/login' }
      });
    }
    if (parsed.origin === 'https://auth4.jnu.edu.cn' && parsed.pathname === '/cas_auth/public/casLogin') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=auth4' }
      });
    }
    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      if (parsed.searchParams.get('service') === 'auth4') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://mynet.jnu.edu.cn/jnu_authentication/public/verify?verifyID=mock2' }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://mynet.jnu.edu.cn/app/login?ticket=ST-mynet-mock' }
      });
    }
    if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/jnu_authentication/public/verify') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://mynet.jnu.edu.cn/' }
      });
    }
    if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/app/login') {
      if (parsed.searchParams.has('ticket')) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://mynet.jnu.edu.cn/app/login',
            'set-cookie': 'JSESSIONID=mynet-sess; Domain=mynet.jnu.edu.cn; Path=/'
          }
        });
      }
      if (String(init.headers?.Cookie ?? '').includes('JSESSIONID=mynet-sess')) {
        return new Response('<html>mynet login</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fmynet.jnu.edu.cn%2Fapp%2Flogin' }
      });
    }
    if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/app/sys/login') {
      assert.equal(init.method, 'POST');
      assert.equal(init.body, 'username=&password=&captcha=');
      return new Response(JSON.stringify({ msg: 'success', code: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/app/customer/servicerecord/list') {
      return new Response(JSON.stringify({
        code: 0,
        page: {
          list: [
            {
              id: 100001,
              serviceAccount: '2026000001',
              networkTypeId: 130,
              networkTypeName: '网络接入服务(双终端)',
              fromDate: '2026-09-01 00:00:00',
              toDate: '2027-01-01 00:00:00',
              campus: '番禺校区',
              building: 'T1',
              roomNo: '101',
              username: '测试同学',
              serviceType: 'internet',
              mynetHasPrivileges: true,
              mynetHasRenewPrivileges: true
            }
          ]
        }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/app/customer/networktype/info/130') {
      return new Response(JSON.stringify({
        code: 0,
        networkType: { id: 130, campus: '番禺校区', serviceName: '网络接入服务(双终端)', serviceMoney: 30, yearFee: 300 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/app/customer/servicerecord/renew') {
      const sent = JSON.parse(init.body);
      if (renewHandler) return renewHandler(sent);
      assert.equal(sent.serviceTime, 12);
      return new Response(JSON.stringify({
        code: 0,
        serviceRecord: { ...sent, serviceMoney: 300, memo: '300.0元(12个月)' }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/app/customer/servicerecord/renewSaveOrder') {
      const sent = JSON.parse(init.body);
      if (saveOrderHandler) return saveOrderHandler(sent);
      assert.equal(sent.payway, 'alipay');
      assert.equal(sent.serviceTime, 12);
      assert.equal(sent.serviceMoney, 300);
      return new Response(JSON.stringify({
        code: 0,
        msg: 'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=90000001'
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('missing', { status: 404 });
  };

  const prevEnv = process.env.JNU_BACKEND;
  const prevHome = process.env.JNU_CLI_HOME;
  delete process.env.JNU_BACKEND;
  try {
    const statusHome = mkdtempSync(join(tempHome, 'mynet-main-'));
    process.env.JNU_CLI_HOME = statusHome;

    const status = await getMynetStatus({ raw: true, state: casState, fetchImpl: replayFetch, persist: false });
    assert.equal(status.planName, '网络接入服务(双终端)');
    assert.equal(status.monthlyFee, 30);
    assert.equal(status.yearFee, 300);
    assert.equal(status.raw.serviceRecordList.page.list[0].username, '<redacted>');
    assert.equal(calls[0].url, 'https://mynet.jnu.edu.cn/');
    const sysLoginIndex = calls.findIndex((c) => c.url === 'https://mynet.jnu.edu.cn/app/sys/login');
    const listIndex = calls.findIndex((c) => c.url.includes('/app/customer/servicerecord/list'));
    assert.notEqual(sysLoginIndex, -1);
    assert.equal(calls[sysLoginIndex].body, 'username=&password=&captcha=');
    assert.ok(sysLoginIndex < listIndex);

    const quote = await createMynetPayment({ months: 12, quote: true, state: casState, fetchImpl: replayFetch, persist: false });
    assert.equal(quote.quoteOnly, true);
    assert.equal(quote.amount, 300);
    assert.equal(quote.months, 12);

    const realQrSvgPath = join(statusHome, 'real-mynet-pay.svg');
    const order = await createMynetPayment({
      months: 12,
      qrOut: realQrSvgPath,
      raw: true,
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(order.quoteOnly, false);
    assert.equal(order.paidImmediately, false);
    assert.equal(order.payway, 'alipay');
    assert.equal(order.orderId, '90000001');
    assert.equal(order.amount, 300);
    assert.equal(order.months, 12);
    assert.equal(order.paymentUrl, 'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=90000001');
    assert.equal(order.payPlatform, 'pay.jnu.edu.cn');
    assert.ok(order.qr.terminal.length > 0);
    assert.equal(order.qr.svgPath, realQrSvgPath);
    assert.equal(existsSync(realQrSvgPath), true);
    assert.match(readFileSync(realQrSvgPath, 'utf8'), /<svg /);
    assert.equal(order.raw.renew.serviceRecord.username, '<redacted>');

    await assert.rejects(
      () => createMynetPayment({ months: 12, state: casState, fetchImpl: replayFetch, persist: false }),
      (err) => err.code === 'RATE_LIMITED' && exitCodeFor(err.code) === 4
    );

    const amountHome = mkdtempSync(join(tempHome, 'mynet-amount-'));
    process.env.JNU_CLI_HOME = amountHome;
    const beforeAmountCalls = calls.length;
    await assert.rejects(
      () => createMynetPayment({ months: 12, amount: '300', state: casState, fetchImpl: replayFetch, persist: false }),
      (err) => err.code === 'INVALID_ARGUMENT' && exitCodeFor(err.code) === 2
    );
    assert.equal(calls.length, beforeAmountCalls);

    const badUrlHome = mkdtempSync(join(tempHome, 'mynet-bad-url-'));
    process.env.JNU_CLI_HOME = badUrlHome;
    const rejectedQrPath = join(badUrlHome, 'rejected.svg');
    saveOrderHandler = () => new Response(JSON.stringify({
      code: 0,
      msg: 'https://evil.example.com/static/checkout-counter/pay?pt_seq_id=99'
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    await assert.rejects(
      () => createMynetPayment({ months: 12, qrOut: rejectedQrPath, state: casState, fetchImpl: replayFetch, persist: false }),
      (err) => err.code === 'UPSTREAM_CHANGED'
    );
    assert.equal(existsSync(rejectedQrPath), false);

    const immediateHome = mkdtempSync(join(tempHome, 'mynet-immediate-'));
    process.env.JNU_CLI_HOME = immediateHome;
    const immediateQrPath = join(immediateHome, 'immediate.svg');
    saveOrderHandler = () => new Response(JSON.stringify({ code: 200, msg: '操作成功' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
    const immediate = await createMynetPayment({
      months: 12,
      qrOut: immediateQrPath,
      state: casState,
      fetchImpl: replayFetch,
      persist: false
    });
    assert.equal(immediate.paidImmediately, true);
    assert.equal(immediate.paymentUrl, null);
    assert.equal(immediate.qr, null);
    assert.equal(existsSync(immediateQrPath), false);

    const overdueHome = mkdtempSync(join(tempHome, 'mynet-overdue-'));
    process.env.JNU_CLI_HOME = overdueHome;
    saveOrderHandler = null;
    renewHandler = () => new Response(JSON.stringify({
      code: 500,
      msg: '您存在欠费的订单，可在订单列表支付费用！'
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const callsBeforeOverdue = calls.length;
    await assert.rejects(
      () => createMynetPayment({ months: 12, state: casState, fetchImpl: replayFetch, persist: false }),
      (err) => err.code === 'UPSTREAM_ERROR' && err.message.includes('您存在欠费的订单')
    );
    assert.equal(
      calls.slice(callsBeforeOverdue).some((c) => c.url.includes('renewSaveOrder')),
      false
    );

    // Stale JSESSIONID + valid CASTGC + HTTP 200 code=401 -> triggers CAS + Shiro login + single retry.
    const makeMynetRetryFetch = (staleResponseFactory) => {
      let shiroAuthed = false;
      const seen = [];
      return {
        seen,
        fetchImpl: async (url, init = {}) => {
          const parsed = new URL(url);
          const cookie = String(init.headers?.Cookie ?? '');
          seen.push({ method: init.method ?? 'GET', url: parsed.href });
          if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fmynet.jnu.edu.cn%2Fapp%2Flogin' }
            });
          }
          if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://mynet.jnu.edu.cn/app/login?ticket=ST-mynet-retry' }
            });
          }
          if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/app/login') {
            if (parsed.searchParams.has('ticket')) {
              return new Response(null, {
                status: 302,
                headers: {
                  location: 'https://mynet.jnu.edu.cn/app/login',
                  'set-cookie': 'JSESSIONID=mynet-fresh; Path=/; HttpOnly'
                }
              });
            }
            return new Response('<html>mynet login</html>', { status: 200, headers: { 'content-type': 'text/html' } });
          }
          if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/app/sys/login') {
            assert.match(cookie, /JSESSIONID=mynet-fresh/);
            shiroAuthed = true;
            return new Response(JSON.stringify({ code: 0, msg: 'success' }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          if (parsed.pathname === '/app/customer/servicerecord/list') {
            if (!shiroAuthed || !cookie.includes('JSESSIONID=mynet-fresh')) {
              return staleResponseFactory();
            }
            return new Response(JSON.stringify({
              code: 0,
              page: {
                list: [{
                  id: 100001,
                  serviceAccount: '2026000001',
                  networkTypeId: 130,
                  networkTypeName: '网络接入服务(双终端)',
                  fromDate: '2026-09-01 00:00:00',
                  toDate: '2027-01-01 00:00:00',
                  campus: '番禺校区',
                  serviceType: 'internet',
                  mynetHasPrivileges: true,
                  mynetHasRenewPrivileges: true
                }]
              }
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (parsed.pathname === '/app/customer/networktype/info/130') {
            return new Response(JSON.stringify({
              code: 0,
              networkType: { id: 130, campus: '番禺校区', serviceName: '网络接入服务(双终端)', serviceMoney: 30, yearFee: 300 }
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response('missing', { status: 404 });
        }
      };
    };

    const staleMynetState = {
      cookies: [
        { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
        { name: 'JSESSIONID', value: 'mynet-stale', domain: 'mynet.jnu.edu.cn', path: '/', expires: -1 }
      ]
    };
    const json401Run = makeMynetRetryFetch(() => new Response(JSON.stringify({ code: 401, msg: '请先登录' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }));
    const recovered401 = await getMynetStatus({
      state: staleMynetState,
      fetchImpl: json401Run.fetchImpl,
      persist: false
    });
    assert.equal(recovered401.planName, '网络接入服务(双终端)');
    assert.ok(json401Run.seen.some((entry) => entry.url === 'https://mynet.jnu.edu.cn/app/sys/login'));

    const emptyBodyRun = makeMynetRetryFetch(() => new Response('', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    }));
    const recoveredEmpty = await getMynetStatus({
      state: staleMynetState,
      fetchImpl: emptyBodyRun.fetchImpl,
      persist: false
    });
    assert.equal(recoveredEmpty.planName, '网络接入服务(双终端)');
    assert.ok(emptyBodyRun.seen.some((entry) => entry.url === 'https://mynet.jnu.edu.cn/app/sys/login'));

    // When browserSsoImpl authenticates mynet (viaBrowser: true), completeMynetShiroLogin skips redundant POST /app/sys/login.
    const browserSeen = [];
    const browserStatus = await getMynetStatus({
      state: casState,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url);
        const cookie = String(init.headers?.Cookie ?? '');
        browserSeen.push(parsed.pathname);
        if (parsed.origin === 'https://mynet.jnu.edu.cn' && parsed.pathname === '/') {
          return new Response('<html>spa</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (parsed.pathname === '/app/customer/servicerecord/list') {
          assert.match(cookie, /JSESSIONID=mynet-browser/);
          return new Response(JSON.stringify({
            code: 0,
            page: {
              list: [{
                id: 100001,
                serviceAccount: '2026000001',
                networkTypeId: 130,
                networkTypeName: '网络接入服务(双终端)',
                fromDate: '2026-09-01 00:00:00',
                toDate: '2027-01-01 00:00:00',
                campus: '番禺校区',
                serviceType: 'internet',
                mynetHasPrivileges: true,
                mynetHasRenewPrivileges: true
              }]
            }
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.pathname === '/app/customer/networktype/info/130') {
          return new Response(JSON.stringify({
            code: 0,
            networkType: { id: 130, campus: '番禺校区', serviceName: '网络接入服务(双终端)', serviceMoney: 30, yearFee: 300 }
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('unexpected', { status: 404 });
      },
      browserSsoImpl: async ({ service }) => {
        assert.equal(service, 'mynet');
        return {
          ok: true,
          cookies: [
            { name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
            { name: 'JSESSIONID', value: 'mynet-browser', domain: 'mynet.jnu.edu.cn', path: '/', expires: -1 }
          ]
        };
      },
      persist: false
    });
    assert.equal(browserStatus.planName, '网络接入服务(双终端)');
    assert.equal(browserSeen.includes('/app/sys/login'), false);
  } finally {
    if (prevHome === undefined) delete process.env.JNU_CLI_HOME;
    else process.env.JNU_CLI_HOME = prevHome;
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('dev capture and dev import-har record non-auth JNU 3xx redirects only when --include-html is enabled', async () => {
  const makeRedirectResponse = ({ url, status = 302, location, resourceType = 'document' }) => ({
    url: () => url,
    status: () => status,
    headers: () => ({ location }),
    text: async () => {
      throw new Error('redirect response has no readable body');
    },
    request: () => ({
      method: () => 'GET',
      url: () => url,
      resourceType: () => resourceType,
      headers: () => ({}),
      postData: () => null
    })
  });

  const mynetRedirect = makeRedirectResponse({
    url: 'https://mynet.jnu.edu.cn/app/order/submit',
    location: 'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=90000001&token=secret',
    resourceType: 'xhr'
  });
  assert.equal(await recordResponse(mynetRedirect), null);

  const capturedRedirect = await recordResponse(mynetRedirect, { includeHtml: true });
  assert.equal(capturedRedirect.status, 302);
  assert.equal(
    capturedRedirect.redirectLocation,
    'https://pay.jnu.edu.cn/static/checkout-counter/pay?pt_seq_id=90000001&token=%3Credacted%3E'
  );
  assert.equal(capturedRedirect.body, null);

  const authRedirect = await recordResponse(
    makeRedirectResponse({
      url: 'https://icas.jnu.edu.cn/cas/login',
      location: 'https://mynet.jnu.edu.cn/'
    }),
    { includeHtml: true }
  );
  assert.equal(authRedirect, null);

  const externalRedirect = await recordResponse(
    makeRedirectResponse({
      url: 'https://evil.example.com/bounce',
      location: 'https://pay.jnu.edu.cn/'
    }),
    { includeHtml: true }
  );
  assert.equal(externalRedirect, null);

  const harFile = join(tempHome, 'redirect.har');
  const outFile = join(tempHome, 'redirect-capture.json');
  writeFileSync(harFile, JSON.stringify({
    log: {
      version: '1.2',
      entries: [
        {
          startedDateTime: '2026-10-26T05:00:00.000Z',
          _resourceType: 'document',
          request: { method: 'GET', url: 'https://mynet.jnu.edu.cn/app/pay/go', headers: [] },
          response: {
            status: 302,
            headers: [{ name: 'Location', value: '/static/checkout?ticket=secret-st' }],
            redirectURL: '/static/checkout?ticket=secret-st',
            content: {}
          }
        },
        {
          startedDateTime: '2026-10-26T05:00:01.000Z',
          _resourceType: 'document',
          request: { method: 'GET', url: 'https://icas.jnu.edu.cn/cas/login', headers: [] },
          response: {
            status: 302,
            headers: [{ name: 'Location', value: 'https://mynet.jnu.edu.cn/' }],
            content: {}
          }
        }
      ]
    }
  }), 'utf8');

  const imported = await invoke(['dev', 'import-har', '--file', harFile, '--out', outFile, '--include-html']);
  assert.equal(imported.code, 0);
  assert.equal(imported.body.data.count, 1);
  const capture = JSON.parse(readFileSync(outFile, 'utf8'));
  assert.equal(
    capture.entries[0].redirectLocation,
    'https://mynet.jnu.edu.cn/static/checkout?ticket=%3Credacted%3E'
  );
  assert.equal(capture.entries[0].body, null);

  const failedBodyXhr = {
    url: () => 'https://mynet.jnu.edu.cn/app/customer/servicerecord/renewSaveOrder',
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json' }),
    text: async () => {
      throw new Error('response body evicted by navigation');
    },
    request: () => ({
      method: () => 'POST',
      url: () => 'https://mynet.jnu.edu.cn/app/customer/servicerecord/renewSaveOrder',
      resourceType: () => 'xhr',
      headers: () => ({ 'content-type': 'application/x-www-form-urlencoded' }),
      postData: () => 'months=1&token=secret-tok'
    })
  };
  const preservedFailedXhr = await recordResponse(failedBodyXhr);
  assert.equal(preservedFailedXhr.url, 'https://mynet.jnu.edu.cn/app/customer/servicerecord/renewSaveOrder');
  assert.equal(preservedFailedXhr.body, null);
  assert.equal(preservedFailedXhr.bodyUnavailable, true);
  assert.deepEqual(preservedFailedXhr.postData, { months: '1', token: '<redacted>' });

  const makeTextXhr = ({ url, body }) => ({
    url: () => url,
    status: () => 200,
    headers: () => ({ 'content-type': 'text/plain; charset=utf-8' }),
    text: async () => body,
    request: () => ({
      method: () => 'POST',
      url: () => url,
      resourceType: () => 'xhr',
      headers: () => ({}),
      postData: () => null
    })
  });
  const textJsonXhr = makeTextXhr({ url: 'https://mynet.jnu.edu.cn/app/sys/login', body: '{"code":0}' });
  assert.equal(await recordResponse(textJsonXhr, { includeHtml: false }), null);
  assert.deepEqual((await recordResponse(textJsonXhr, { includeHtml: true })).body, { code: 0 });

  const textSecretXhr = makeTextXhr({
    url: 'https://mynet.jnu.edu.cn/app/pay/form',
    body: '<form action="https://pay.jnu.edu.cn/go?token=secret-1&ok=1"><input type="hidden" name="csrf" value="abc"></form>'
  });
  const capturedText = await recordResponse(textSecretXhr, { includeHtml: true });
  assert.doesNotMatch(capturedText.body, /secret-1|abc/);
  assert.match(capturedText.body, /token=<redacted>/);
  assert.match(capturedText.body, /value="<redacted>"/);

  assert.equal(
    await recordResponse(makeTextXhr({ url: 'https://icas.jnu.edu.cn/cas/check', body: 'ok' }), { includeHtml: true }),
    null
  );
  assert.equal(
    await recordResponse(makeTextXhr({ url: 'https://evil.example.com/api', body: 'ok' }), { includeHtml: true }),
    null
  );
});
