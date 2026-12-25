import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { waitForSession } from '../src/lib/browser-sso.js';
import { exitCodeFor } from '../src/lib/errors.js';
import { run } from '../src/main.js';
import {
  PYSD_ACT_INFO_PATH,
  PYSD_BILL_INFO_PATH,
  PYSD_BILL_MONTH_INFO_PATH,
  PYSD_BILL_YEAR_TREND_PATH,
  PYSD_DAILY_TREND_PATH,
  PYSD_ENERGY_TREND_PATH,
  PYSD_ENTRY_URL,
  PYSD_MONTHLY_TREND_PATH,
  PYSD_ORIGIN,
  PYSD_PRICE_INFO_PATH,
  PYSD_RECHARGE_INFO_PATH,
  PYSD_SUBSIDY_INFO_PATH,
  getPysdBill,
  getPysdStatus,
  getPysdTrend,
  isPysdAuthExpiredJson,
  listPysdRecharges,
  unwrapPysdResponse
} from '../src/modules/pysd.js';
import {
  extractSafeOrderId,
  formatPysdTimestamp,
  parsePysdCurrentBill,
  parsePysdMonthBill,
  parsePysdRecharges,
  parsePysdStatus,
  parsePysdTimestamp,
  parsePysdTrend,
  parsePysdYearBill,
  resolvePysdZone,
  sanitizePysdRaw,
  sumMoney
} from '../src/parsers/pysd-parser.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');
const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-pysd-'));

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

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Parser unit tests
// ---------------------------------------------------------------------------

test('pysd-parser resolves _1/_2 (hot-water)/_3 (cold-water)/unknown zones and normalizes status, bills, trends, and recharges', () => {
  // Zone mapping (explicitly verifying _2 = hot water, _3 = cold water)
  assert.deepEqual(resolvePysdZone('4401000001_1'), {
    zoneCode: '4401000001_1',
    utility: 'electricity',
    utilityName: '电',
    unit: 'kWh'
  });
  assert.deepEqual(resolvePysdZone('4401000001_2'), {
    zoneCode: '4401000001_2',
    utility: 'hot-water',
    utilityName: '热水',
    unit: 'm³'
  });
  assert.deepEqual(resolvePysdZone('4401000001_3'), {
    zoneCode: '4401000001_3',
    utility: 'cold-water',
    utilityName: '冷水',
    unit: 'm³'
  });
  assert.deepEqual(resolvePysdZone('9999000002_2'), {
    zoneCode: '9999000002_2',
    utility: 'hot-water',
    utilityName: '热水',
    unit: 'm³'
  });
  assert.deepEqual(resolvePysdZone('4401000001_9'), {
    zoneCode: '4401000001_9',
    utility: 'unknown',
    utilityName: '4401000001_9',
    unit: null
  });
  assert.deepEqual(resolvePysdZone(null), {
    zoneCode: null,
    utility: 'unknown',
    utilityName: '未知',
    unit: null
  });

  // Money & timestamp helpers
  assert.equal(sumMoney([62.59, 31.3, 50, 18.96]), 162.85);
  assert.equal(sumMoney([-0, 0]), 0);
  assert.equal(formatPysdTimestamp('2026-12-20 18:30:00'), '2026-12-20T18:30:00+08:00');
  assert.equal(parsePysdTimestamp('2026-12-20 18:30:00'), Date.parse('2026-12-20T18:30:00+08:00'));
  assert.equal(formatPysdTimestamp('2026-02-30 10:00:00'), null);
  assert.equal(parsePysdTimestamp('not-a-date'), null);
  assert.equal(
    extractSafeOrderId('a1b2c3d4e5f60718293a4b5c6d7e8f90_2026000001_测试同学'),
    'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  );
  assert.equal(extractSafeOrderId('plainhex001'), 'plainhex001');
  assert.equal(extractSafeOrderId('测试同学'), '<redacted>');
  assert.equal(extractSafeOrderId('_2026000001_测试同学'), null);

  // parsePysdStatus
  const status = parsePysdStatus(
    { success: true, reason: null, data: { actCode: 'T010101001', balance: 120.5, ownerName: '101房', ownerId: 'T010101' } },
    { success: true, reason: null, data: { headCount: 4, elecSubsidyBalance: 0, coldWaterSubsidyBalance: 0, hotWaterSubsidyBalance: 100 } },
    { success: true, reason: null, data: { elecPrice: 0.6259, coldWaterPrice: 3.16, hotWaterPrice: 25 } }
  );
  assert.deepEqual(status, {
    account: {
      accountCode: 'T010101001',
      ownerId: 'T010101',
      roomName: '101房',
      balance: 120.5,
      currency: 'CNY'
    },
    subsidy: {
      headCount: 4,
      electricityBalance: 0,
      coldWaterBalance: 0,
      hotWaterBalance: 100
    },
    prices: {
      electricity: { price: 0.6259, unit: 'CNY/kWh' },
      coldWater: { price: 3.16, unit: 'CNY/m³' },
      hotWater: { price: 25, unit: 'CNY/m³' }
    }
  });

  // parsePysdCurrentBill (all + filtered by utility)
  const currentBillPayload = {
    success: true,
    reason: null,
    data: {
      totalAmt: 162.85,
      totalUseAmt: 162.85,
      totalFreeAmt: 0,
      list: [
        { item: '101房电表', zoneCode: '4401000001_1', startVal: 100, endVal: 200, totalUse: 100, price1: 0.6259, totalAmt: 62.59, useAmt: 62.59, freeAmt: 0, flag: 1 },
        { item: '101房空调', zoneCode: '4401000001_1', startVal: 50, endVal: 100, totalUse: 50, price1: 0.6259, totalAmt: 31.3, useAmt: 31.3, freeAmt: 0, flag: 1 },
        { item: '101房热水表', zoneCode: '4401000001_2', startVal: 2, endVal: 4, totalUse: 2, price1: 25, totalAmt: 50, useAmt: 50, freeAmt: 0, flag: 1 },
        { item: '101房冷水表', zoneCode: '4401000001_3', startVal: 10, endVal: 16, totalUse: 6, price1: 3.16, totalAmt: 18.96, useAmt: 18.96, freeAmt: 0, flag: 1 }
      ]
    }
  };
  const currentAll = parsePysdCurrentBill(currentBillPayload);
  assert.equal(currentAll.scope, 'current');
  assert.equal(currentAll.count, 4);
  assert.deepEqual(currentAll.meterTotals, { grossAmount: 162.85, usageAmount: 162.85, waivedAmount: 0 });
  assert.equal(currentAll.meters[2].utility, 'hot-water');
  assert.equal(currentAll.meters[2].unitPrice, 25);
  assert.equal(currentAll.meters[3].utility, 'cold-water');
  assert.equal(currentAll.meters[3].unitPrice, 3.16);

  const currentHot = parsePysdCurrentBill(currentBillPayload, { type: 'hot-water' });
  assert.equal(currentHot.count, 1);
  assert.equal(currentHot.meters[0].item, '101房热水表');
  assert.deepEqual(currentHot.meterTotals, { grossAmount: 50, usageAmount: 50, waivedAmount: 0 });

  // parsePysdMonthBill with freeAmt > 0 waived charges & negative subsidyAmt (gross vs net math)
  const waivedMonthPayload = {
    success: true,
    reason: null,
    data: {
      month: '2026-09',
      totalAmt: 117.64,
      totalUseAmt: 96.98,
      totalFreeAmt: 20.66,
      summary: [
        { zoneCode: '4401000001_1', useAmt: 62.5, subsidyAmt: -20, totalAmt: 42.5 },
        { zoneCode: '4401000001_3', useAmt: 9.48, subsidyAmt: -9.48, totalAmt: 0 },
        { zoneCode: '4401000001_2', useAmt: 25, subsidyAmt: -25, totalAmt: 0 }
      ],
      total: { useAmt: 96.98, subsidyAmt: -54.48, totalAmt: 42.5 },
      list: [
        { item: '101房电表', zoneCode: '4401000001_1', startVal: 20, endVal: 100, totalUse: 80, totalAmt: 50, useAmt: 37.5, freeAmt: 12.5, flag: 1 },
        { item: '101房空调', zoneCode: '4401000001_1', startVal: 2, endVal: 50, totalUse: 48, totalAmt: 30, useAmt: 25, freeAmt: 5, flag: 1 },
        { item: '101房热水表', zoneCode: '4401000001_2', startVal: 1, endVal: 2, totalUse: 1, totalAmt: 25, useAmt: 25, freeAmt: 0, flag: 1 },
        { item: '101房冷水表', zoneCode: '4401000001_3', startVal: 6, endVal: 10, totalUse: 4, totalAmt: 12.64, useAmt: 9.48, freeAmt: 3.16, flag: 1 }
      ]
    }
  };
  const monthAll = parsePysdMonthBill(waivedMonthPayload);
  assert.equal(monthAll.scope, 'month');
  assert.equal(monthAll.month, '2026-09');
  assert.deepEqual(monthAll.meterTotals, { grossAmount: 117.64, usageAmount: 96.98, waivedAmount: 20.66 });
  assert.deepEqual(monthAll.netTotal, { usageAmount: 96.98, subsidyAmount: -54.48, payableAmount: 42.5 });
  assert.equal(Object.hasOwn(monthAll.meters[0], 'unitPrice'), false);
  assert.equal(monthAll.meters[0].waivedAmount, 12.5);
  assert.equal(monthAll.meters[0].grossAmount, 50);
  assert.equal(monthAll.meters[0].usageAmount, 37.5);

  const monthElec = parsePysdMonthBill(waivedMonthPayload, { type: 'electricity' });
  assert.equal(monthElec.count, 2);
  assert.deepEqual(monthElec.meterTotals, { grossAmount: 80, usageAmount: 62.5, waivedAmount: 17.5 });
  assert.deepEqual(monthElec.netTotal, { usageAmount: 62.5, subsidyAmount: -20, payableAmount: 42.5 });

  // parsePysdYearBill
  const yearBill = parsePysdYearBill({
    success: true,
    reason: null,
    data: {
      year: '2026',
      list: [
        { dt: '12', totalAmt: 0, zoneCode: '4401000001_3' },
        { dt: '11', totalAmt: 111.72, zoneCode: '4401000001_1' },
        { dt: '11', totalAmt: 0, zoneCode: '4401000001_2' },
        { dt: '12', totalAmt: 73.86, zoneCode: '4401000001_1' },
        { zoneCode: '4401000001_3' }
      ]
    }
  });
  assert.equal(yearBill.scope, 'year');
  assert.equal(yearBill.year, '2026');
  assert.equal(yearBill.count, 4);
  assert.equal(yearBill.totalPayableAmount, 185.58);
  assert.deepEqual(yearBill.totalsByUtility, {
    electricity: 185.58,
    'hot-water': 0,
    'cold-water': 0
  });
  assert.deepEqual(yearBill.byMonth, [
    { month: '11', period: '2026-11', payableAmount: 111.72, byUtility: { electricity: 111.72, 'hot-water': 0 } },
    { month: '12', period: '2026-12', payableAmount: 73.86, byUtility: { electricity: 73.86, 'cold-water': 0 } }
  ]);

  // parsePysdTrend: skips bare placeholders lacking dt/totalUse and handles sparse dt
  const trend = parsePysdTrend(
    {
      success: true,
      reason: null,
      data: {
        mode: 'month',
        list: [
          { dt: '01', totalUse: 1, zoneCode: '4401000001_2' },
          { zoneCode: '4401000001_3' },
          { dt: '02', zoneCode: '4401000001_3' },
          { dt: '1', totalUse: 12.5, zoneCode: '4401000001_1' },
          { dt: '03', totalUse: 14.2, zoneCode: '4401000001_1' }
        ]
      }
    },
    { date: '2026-11' }
  );
  assert.equal(trend.mode, 'month');
  assert.equal(trend.granularity, 'day');
  assert.equal(trend.count, 3);
  assert.deepEqual(
    trend.points.map((p) => `${p.period}:${p.utility}:${p.usage}`),
    ['2026-11-01:electricity:12.5', '2026-11-01:hot-water:1', '2026-11-03:electricity:14.2']
  );
  assert.equal(trend.totalsByUtility.electricity.totalUsage, 26.7);
  assert.equal(trend.totalsByUtility.electricity.count, 2);
  assert.equal(trend.totalsByUtility['hot-water'].totalUsage, 1);
  assert.equal(Object.hasOwn(trend.totalsByUtility, 'cold-water'), false);

  // parsePysdRecharges: +08:00 timestamp, numeric payType/transType preserved, orderId stripped of _<studentId>_<name>
  const recharges = parsePysdRecharges(
    {
      success: true,
      reason: null,
      data: {
        list: [
          {
            payType: 4,
            orderNo: 'a1b2c3d4e5f60718293a4b5c6d7e8f90_2026000001_测试同学',
            transType: 1,
            dealDt: '2026-12-20 18:30:00',
            dealAmt: 200
          },
          {
            payType: 4,
            orderNo: '11223344556677889900aabbccddeeff_2026000001_测试同学',
            transType: 1,
            dealDt: '2026-11-05 09:15:20',
            dealAmt: 100
          }
        ]
      }
    },
    { limit: 1 }
  );
  assert.equal(recharges.total, 2);
  assert.equal(recharges.count, 1);
  assert.equal(recharges.totalAmount, 200);
  assert.deepEqual(recharges.records[0], {
    orderId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    dealAt: '2026-12-20T18:30:00+08:00',
    dealTimestamp: Date.parse('2026-12-20T18:30:00+08:00'),
    amount: 200,
    currency: 'CNY',
    payType: 4,
    transType: 1
  });
  assert.doesNotMatch(JSON.stringify(recharges), /2026000001|测试同学/);
});

test('sanitizePysdRaw does not mutate input, redacts orderNo suffixes and sensitive keys, and malformed shapes throw UPSTREAM_CHANGED', () => {
  const original = {
    success: true,
    reason: null,
    data: {
      username: '测试同学',
      userId: '2026000001',
      studentId: '2026000001',
      xh: '2026000001',
      realName: '测试同学',
      phone: '13800000000',
      mobile: '13800000001',
      email: 'student@example.invalid',
      idCard: '44010020000101000X',
      openId: 'wx-openid-123',
      roomNo: '101',
      building: 'T1',
      ip: '10.0.0.1',
      token: 'secret-token',
      ticket: 'ST-secret',
      accountKey: 'acct-key-1',
      avatar: `data:image/png;base64,${'A'.repeat(160)}`,
      rawBlob: 'B'.repeat(600),
      list: [
        {
          orderNo: 'a1b2c3d4e5f60718293a4b5c6d7e8f90_2026000001_测试同学',
          order_no: 'plainSensitiveOrderNo',
          dealAmt: 200
        }
      ]
    }
  };
  const snapshot = structuredClone(original);
  const sanitized = sanitizePysdRaw(original);

  // Non-mutating check
  assert.deepEqual(original, snapshot);

  // Redaction checks
  assert.equal(sanitized.data.username, '<redacted>');
  assert.equal(sanitized.data.userId, '<redacted>');
  assert.equal(sanitized.data.studentId, '<redacted>');
  assert.equal(sanitized.data.xh, '<redacted>');
  assert.equal(sanitized.data.realName, '<redacted>');
  assert.equal(sanitized.data.phone, '<redacted>');
  assert.equal(sanitized.data.mobile, '<redacted>');
  assert.equal(sanitized.data.email, '<redacted>');
  assert.equal(sanitized.data.idCard, '<redacted>');
  assert.equal(sanitized.data.openId, '<redacted>');
  assert.equal(sanitized.data.roomNo, '<redacted>');
  assert.equal(sanitized.data.building, '<redacted>');
  assert.equal(sanitized.data.ip, '<redacted>');
  assert.equal(sanitized.data.token, '<redacted>');
  assert.equal(sanitized.data.ticket, '<redacted>');
  assert.equal(sanitized.data.accountKey, '<redacted>');
  assert.equal(sanitized.data.avatar, '<omitted>');
  assert.equal(sanitized.data.rawBlob, '<omitted>');
  assert.equal(sanitized.data.list[0].orderNo, 'a1b2c3d4e5f60718293a4b5c6d7e8f90_<redacted>');
  assert.equal(sanitized.data.list[0].order_no, '<redacted>');
  assert.equal(sanitized.data.list[0].dealAmt, 200);
  assert.doesNotMatch(JSON.stringify(sanitized), /2026000001|测试同学/);

  // Malformed shapes -> UPSTREAM_CHANGED
  const validAct = { actCode: 'T1', balance: 1, ownerName: '101房', ownerId: 'T1' };
  const validSub = { headCount: 4, elecSubsidyBalance: 0, coldWaterSubsidyBalance: 0, hotWaterSubsidyBalance: 0 };
  const validPrice = { elecPrice: 0.6, coldWaterPrice: 3, hotWaterPrice: 25 };

  assert.throws(() => parsePysdStatus({}, validSub, validPrice), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdStatus(validAct, {}, validPrice), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdStatus(validAct, validSub, {}), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdStatus({ success: false, data: validAct }, validSub, validPrice), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdCurrentBill({ list: 'bad' }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdMonthBill({ list: [], summary: 'bad' }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdMonthBill({ list: [], total: [] }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdYearBill({ year: '2026' }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdTrend({ mode: 'month' }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdRecharges({ list: null }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parsePysdRecharges({ list: [] }, { limit: 0 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => parsePysdCurrentBill({ list: [] }, { type: 'gas' }), { code: 'INVALID_ARGUMENT' });

  // Envelope helper sanity checks
  assert.equal(isPysdAuthExpiredJson({ success: false, reason: '未登录或会话已过期' }), true);
  assert.equal(isPysdAuthExpiredJson({ success: false, code: 401 }), true);
  assert.equal(isPysdAuthExpiredJson({ success: false, reason: '系统维护中' }), false);
  assert.equal(isPysdAuthExpiredJson({ success: true, data: {} }), false);
  assert.throws(() => unwrapPysdResponse(null, PYSD_ACT_INFO_PATH), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => unwrapPysdResponse({ success: true, data: [] }, PYSD_ACT_INFO_PATH), { code: 'UPSTREAM_CHANGED' });
});

// ---------------------------------------------------------------------------
// 2. Mock CLI contract tests (invoke)
// ---------------------------------------------------------------------------

test('CLI mock contract covers auth --service pysd, all 4 pysd commands, --raw redaction, invalid args, and logged-out errors', async () => {
  const authPysd = await invoke(['auth', 'login', '--service', 'pysd']);
  assert.equal(authPysd.code, 0);
  assert.equal(authPysd.body.ok, true);
  assert.equal(authPysd.body.data.service, 'pysd');
  assert.equal(authPysd.body.data.entryUrl, PYSD_ENTRY_URL);

  // pysd status (+ --raw)
  const statusRes = await invoke(['pysd', 'status', '--raw']);
  assert.equal(statusRes.code, 0);
  assert.equal(statusRes.body.ok, true);
  assert.equal(statusRes.body.command, 'pysd status');
  assert.equal(statusRes.body.data.entryUrl, PYSD_ENTRY_URL);
  assert.equal(statusRes.body.data.account.accountCode, 'T010101001');
  assert.equal(statusRes.body.data.account.balance, 120.5);
  assert.equal(statusRes.body.data.subsidy.headCount, 4);
  assert.equal(statusRes.body.data.subsidy.hotWaterBalance, 100);
  assert.equal(statusRes.body.data.prices.electricity.price, 0.6259);
  assert.equal(statusRes.body.data.prices.hotWater.price, 25);
  assert.equal(statusRes.body.data.prices.coldWater.price, 3.16);
  assert.equal(statusRes.body.data.raw.actInfo.data.actCode, 'T010101001');
  assert.equal(statusRes.body.data.raw.subsidyInfo.data.headCount, 4);
  assert.equal(statusRes.body.data.raw.priceInfo.data.elecPrice, 0.6259);
  assert.doesNotMatch(JSON.stringify(statusRes.body), /2026000001|测试同学/);

  // pysd bill: default, --month 2026-12, --month 2026-09 (waived), --year, --type, --raw
  const billCurrent = await invoke(['pysd', 'bill', '--raw']);
  assert.equal(billCurrent.code, 0);
  assert.equal(billCurrent.body.command, 'pysd bill');
  assert.equal(billCurrent.body.data.endpoint, PYSD_BILL_INFO_PATH);
  assert.equal(billCurrent.body.data.scope, 'current');
  assert.equal(billCurrent.body.data.count, 4);
  assert.equal(billCurrent.body.data.meterTotals.grossAmount, 162.85);
  assert.equal(billCurrent.body.data.meters[0].unitPrice, 0.6259);
  assert.equal(billCurrent.body.data.raw.data.totalAmt, 162.85);
  assert.doesNotMatch(JSON.stringify(billCurrent.body), /2026000001|测试同学/);

  const billMonthDec = await invoke(['pysd', 'bill', '--month', '2026-12']);
  assert.equal(billMonthDec.code, 0);
  assert.equal(billMonthDec.body.data.endpoint, PYSD_BILL_MONTH_INFO_PATH);
  assert.equal(billMonthDec.body.data.scope, 'month');
  assert.equal(billMonthDec.body.data.month, '2026-12');
  assert.equal(billMonthDec.body.data.meterTotals.grossAmount, 162.85);
  assert.equal(billMonthDec.body.data.netTotal.subsidyAmount, -88.99);
  assert.equal(billMonthDec.body.data.netTotal.payableAmount, 73.86);

  const billMonthSep = await invoke(['pysd', 'bill', '--month', '2026-09', '--raw']);
  assert.equal(billMonthSep.code, 0);
  assert.equal(billMonthSep.body.data.month, '2026-09');
  assert.deepEqual(billMonthSep.body.data.meterTotals, {
    grossAmount: 117.64,
    usageAmount: 96.98,
    waivedAmount: 20.66
  });
  assert.deepEqual(billMonthSep.body.data.netTotal, {
    usageAmount: 96.98,
    subsidyAmount: -54.48,
    payableAmount: 42.5
  });
  assert.doesNotMatch(JSON.stringify(billMonthSep.body), /2026000001|测试同学/);

  const billHotWater = await invoke(['pysd', 'bill', '--type', 'hot-water']);
  assert.equal(billHotWater.code, 0);
  assert.equal(billHotWater.body.data.type, 'hot-water');
  assert.equal(billHotWater.body.data.count, 1);
  assert.equal(billHotWater.body.data.meters[0].zoneCode, '4401000001_2');
  assert.equal(billHotWater.body.data.meterTotals.grossAmount, 50);

  const billYear = await invoke(['pysd', 'bill', '--year', '2026', '--type', 'electricity']);
  assert.equal(billYear.code, 0);
  assert.equal(billYear.body.data.endpoint, PYSD_BILL_YEAR_TREND_PATH);
  assert.equal(billYear.body.data.scope, 'year');
  assert.equal(billYear.body.data.year, '2026');
  assert.equal(billYear.body.data.totalPayableAmount, 185.58);
  assert.equal(billYear.body.data.count, 2);

  // pysd trend: default, --mode year, --month, --year, --type, --raw
  const trendDefault = await invoke(['pysd', 'trend', '--raw']);
  assert.equal(trendDefault.code, 0);
  assert.equal(trendDefault.body.command, 'pysd trend');
  assert.equal(trendDefault.body.data.endpoint, PYSD_DAILY_TREND_PATH);
  assert.equal(trendDefault.body.data.mode, 'month');
  assert.equal(trendDefault.body.data.granularity, 'day');
  assert.equal(trendDefault.body.data.count, 4);
  assert.equal(trendDefault.body.data.raw.success, true);
  assert.doesNotMatch(JSON.stringify(trendDefault.body), /2026000001|测试同学/);

  const trendModeYear = await invoke(['pysd', 'trend', '--mode', 'year']);
  assert.equal(trendModeYear.code, 0);
  assert.equal(trendModeYear.body.data.endpoint, PYSD_MONTHLY_TREND_PATH);
  assert.equal(trendModeYear.body.data.mode, 'year');
  assert.equal(trendModeYear.body.data.granularity, 'month');
  assert.equal(trendModeYear.body.data.count, 5);

  const trendHistMonth = await invoke(['pysd', 'trend', '--month', '2026-11', '--raw']);
  assert.equal(trendHistMonth.code, 0);
  assert.equal(trendHistMonth.body.data.endpoint, PYSD_ENERGY_TREND_PATH);
  assert.equal(trendHistMonth.body.data.mode, 'month');
  assert.equal(trendHistMonth.body.data.date, '2026-11');
  // Bare { zoneCode: '4401000001_3' } placeholder is skipped -> 3 points
  assert.equal(trendHistMonth.body.data.count, 3);
  assert.equal(trendHistMonth.body.data.points[0].period, '2026-11-01');
  assert.doesNotMatch(JSON.stringify(trendHistMonth.body), /2026000001|测试同学/);

  const trendHistYear = await invoke(['pysd', 'trend', '--year', '2026', '--type', 'cold-water']);
  assert.equal(trendHistYear.code, 0);
  assert.equal(trendHistYear.body.data.endpoint, PYSD_ENERGY_TREND_PATH);
  assert.equal(trendHistYear.body.data.mode, 'year');
  assert.equal(trendHistYear.body.data.date, '2026');
  assert.equal(trendHistYear.body.data.count, 1);
  assert.equal(trendHistYear.body.data.points[0].zoneCode, '4401000001_3');
  assert.equal(trendHistYear.body.data.points[0].usage, 6);

  // pysd recharges: default, --limit, --raw (zero leak of synthetic student ID / name)
  const rechargesAll = await invoke(['pysd', 'recharges', '--raw']);
  assert.equal(rechargesAll.code, 0);
  assert.equal(rechargesAll.body.command, 'pysd recharges');
  assert.equal(rechargesAll.body.data.endpoint, PYSD_RECHARGE_INFO_PATH);
  assert.equal(rechargesAll.body.data.total, 2);
  assert.equal(rechargesAll.body.data.count, 2);
  assert.equal(rechargesAll.body.data.totalAmount, 300);
  assert.equal(rechargesAll.body.data.records[0].orderId, 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
  assert.equal(rechargesAll.body.data.records[0].dealAt, '2026-12-20T18:30:00+08:00');
  assert.equal(rechargesAll.body.data.records[0].payType, 4);
  assert.equal(rechargesAll.body.data.records[0].transType, 1);
  assert.equal(rechargesAll.body.data.raw.data.list[0].orderNo, 'a1b2c3d4e5f60718293a4b5c6d7e8f90_<redacted>');
  assert.doesNotMatch(JSON.stringify(rechargesAll.body), /2026000001|测试同学/);

  const rechargesLimited = await invoke(['pysd', 'recharges', '--limit', '1']);
  assert.equal(rechargesLimited.code, 0);
  assert.equal(rechargesLimited.body.data.limit, 1);
  assert.equal(rechargesLimited.body.data.total, 2);
  assert.equal(rechargesLimited.body.data.count, 1);
  assert.equal(rechargesLimited.body.data.totalAmount, 200);

  // Invalid / conflicting arguments -> exit 2 (INVALID_ARGUMENT)
  for (const badArgs of [
    ['pysd', 'bill', '--month', '2026-12', '--year', '2026'],
    ['pysd', 'bill', '--month', '2026-13'],
    ['pysd', 'bill', '--month', 'not-a-month'],
    ['pysd', 'bill', '--year', '26'],
    ['pysd', 'bill', '--type', 'gas'],
    ['pysd', 'trend', '--month', '2026-12', '--year', '2026'],
    ['pysd', 'trend', '--month', '2026-12', '--mode', 'year'],
    ['pysd', 'trend', '--year', '2026', '--mode', 'month'],
    ['pysd', 'trend', '--mode', 'week'],
    ['pysd', 'trend', '--type', 'steam'],
    ['pysd', 'recharges', '--limit', '0']
  ]) {
    const res = await invoke(badArgs);
    assert.equal(res.code, 2, `${badArgs.join(' ')} must exit with 2`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error.code, 'INVALID_ARGUMENT');
  }

  // Logged-out mock mode -> exit 3 (LOGIN_REQUIRED)
  for (const args of [
    ['pysd', 'status'],
    ['pysd', 'bill'],
    ['pysd', 'trend'],
    ['pysd', 'recharges']
  ]) {
    const res = await invoke(args, { JNU_MOCK_LOGGED_OUT: '1' });
    assert.equal(res.code, 3, `${args.join(' ')} must exit 3 when JNU_MOCK_LOGGED_OUT=1`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error.code, 'LOGIN_REQUIRED');
  }
});

// ---------------------------------------------------------------------------
// 3. Real-mode HTTP replay tests
// ---------------------------------------------------------------------------

test('pysd real-mode replay performs direct-URL CAS exchange, preserves Referer & exact form payloads, and redacts PII', async () => {
  await withEnv({ JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: '1' }, async () => {
    const casOnlyState = {
      cookies: [{ name: 'CASTGC', value: 'TGT-pysd-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
    };
    const calls = [];

    const replayFetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      const cookie = String(init.headers?.Cookie ?? '');
      calls.push({
        method: init.method ?? 'GET',
        url: parsed.href,
        headers: init.headers ?? {},
        body: init.body ?? null
      });

      if (parsed.origin === PYSD_ORIGIN && parsed.pathname === '/weoverview/overview/index.do') {
        if (parsed.searchParams.get('ticket') === 'ST-pysd-1') {
          return new Response(null, {
            status: 302,
            headers: {
              location: PYSD_ENTRY_URL,
              'set-cookie': 'JSESSIONID=pysd-session-1; Path=/weoverview; HttpOnly'
            }
          });
        }
        if (cookie.includes('JSESSIONID=pysd-session-1')) {
          return new Response('<html><title>暨南大学用量查询</title><script>var PageTip = "";</script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=UTF-8' }
          });
        }
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(PYSD_ENTRY_URL)}`
          }
        });
      }
      if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
        assert.match(cookie, /CASTGC=TGT-pysd-mock/);
        return new Response(null, {
          status: 302,
          headers: { location: `${PYSD_ENTRY_URL}?ticket=ST-pysd-1` }
        });
      }

      assert.match(cookie, /JSESSIONID=pysd-session-1/);
      assert.equal(init.method, 'POST');
      assert.equal(init.headers?.Referer, PYSD_ENTRY_URL);
      assert.equal(init.headers?.Origin, PYSD_ORIGIN);
      assert.equal(init.headers?.['X-Requested-With'], 'XMLHttpRequest');

      if (parsed.pathname === PYSD_ACT_INFO_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: { actCode: 'T010101001', balance: 120.5, ownerName: '101房', ownerId: 'T010101' }
        });
      }
      if (parsed.pathname === PYSD_SUBSIDY_INFO_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: { headCount: 4, elecSubsidyBalance: 0, coldWaterSubsidyBalance: 0, hotWaterSubsidyBalance: 100 }
        });
      }
      if (parsed.pathname === PYSD_PRICE_INFO_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: { elecPrice: 0.6259, coldWaterPrice: 3.16, hotWaterPrice: 25 }
        });
      }
      if (parsed.pathname === PYSD_BILL_MONTH_INFO_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: {
            month: '2026-09',
            totalAmt: 50,
            totalUseAmt: 37.5,
            totalFreeAmt: 12.5,
            summary: [{ zoneCode: '4401000001_1', useAmt: 37.5, subsidyAmt: -10, totalAmt: 27.5 }],
            total: { useAmt: 37.5, subsidyAmt: -10, totalAmt: 27.5 },
            list: [{ item: '101房电表', zoneCode: '4401000001_1', startVal: 20, endVal: 100, totalUse: 80, totalAmt: 50, useAmt: 37.5, freeAmt: 12.5, flag: 1 }]
          }
        });
      }
      if (parsed.pathname === PYSD_BILL_YEAR_TREND_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: {
            year: '2026',
            list: [{ dt: '12', totalAmt: 73.86, zoneCode: '4401000001_1' }]
          }
        });
      }
      if (parsed.pathname === PYSD_ENERGY_TREND_PATH) {
        const sent = new URLSearchParams(String(init.body ?? ''));
        if (sent.get('mode') === 'year') {
          return jsonResponse({
            success: true,
            reason: null,
            data: {
              mode: 'year',
              list: [{ dt: '12', totalUse: 150, zoneCode: '4401000001_1' }]
            }
          });
        }
        return jsonResponse({
          success: true,
          reason: null,
          data: {
            mode: 'month',
            list: [
              { zoneCode: '4401000001_3' },
              { dt: '01', totalUse: 12.5, zoneCode: '4401000001_1' }
            ]
          }
        });
      }
      if (parsed.pathname === PYSD_RECHARGE_INFO_PATH) {
        return jsonResponse({
          success: true,
          reason: null,
          data: {
            list: [
              {
                payType: 4,
                orderNo: 'deadbeef00112233445566778899aabb_2026000001_测试同学',
                transType: 1,
                dealDt: '2026-12-20 18:30:00',
                dealAmt: 200
              }
            ]
          }
        });
      }
      return new Response('not found', { status: 404 });
    };

    // 1. Direct-URL CAS exchange + 3 sequential POSTs for status
    const status = await getPysdStatus({ state: casOnlyState, fetchImpl: replayFetch, persist: false });
    assert.equal(calls[0].url, PYSD_ENTRY_URL);
    assert.equal(calls[0].url.includes('icas.jnu.edu.cn'), false);
    assert.equal(status.account.balance, 120.5);
    assert.equal(status.subsidy.headCount, 4);
    assert.equal(status.prices.hotWater.price, 25);

    const postPaths = calls.filter((c) => c.method === 'POST').map((c) => new URL(c.url).pathname);
    assert.deepEqual(postPaths, [PYSD_ACT_INFO_PATH, PYSD_SUBSIDY_INFO_PATH, PYSD_PRICE_INFO_PATH]);

    // 2. Active host cookie -> exact form payloads & PII redaction
    const activeState = {
      cookies: [{ name: 'JSESSIONID', value: 'pysd-session-1', domain: 'pysd.jnu.edu.cn', path: '/weoverview', expires: -1 }]
    };
    const bill = await getPysdBill({ month: '2026-09', state: activeState, fetchImpl: replayFetch, persist: false });
    assert.equal(bill.netTotal.payableAmount, 27.5);
    const billCall = calls.find((c) => c.url.endsWith(PYSD_BILL_MONTH_INFO_PATH));
    assert.equal(billCall.body, 'date=2026-09');
    assert.equal(billCall.headers['Content-Type'], 'application/x-www-form-urlencoded; charset=UTF-8');

    const yearBill = await getPysdBill({ year: '2026', state: activeState, fetchImpl: replayFetch, persist: false });
    assert.equal(yearBill.totalPayableAmount, 73.86);
    const yearBillCall = calls.find((c) => c.url.endsWith(PYSD_BILL_YEAR_TREND_PATH));
    assert.equal(yearBillCall.body, 'date=2026');

    const trend = await getPysdTrend({ month: '2026-11', state: activeState, fetchImpl: replayFetch, persist: false });
    assert.equal(trend.count, 1);
    const trendMonthCall = calls.find((c) => c.url.endsWith(PYSD_ENERGY_TREND_PATH) && c.body === 'mode=month&date=2026-11');
    assert.ok(trendMonthCall);

    const yearTrend = await getPysdTrend({ year: '2026', state: activeState, fetchImpl: replayFetch, persist: false });
    assert.equal(yearTrend.granularity, 'month');
    assert.equal(yearTrend.points[0].usage, 150);
    const trendYearCall = calls.find((c) => c.url.endsWith(PYSD_ENERGY_TREND_PATH) && c.body === 'mode=year&date=2026');
    assert.ok(trendYearCall);

    const recharges = await listPysdRecharges({ raw: true, state: activeState, fetchImpl: replayFetch, persist: false });
    assert.equal(recharges.records[0].orderId, 'deadbeef00112233445566778899aabb');
    assert.equal(recharges.raw.data.list[0].orderNo, 'deadbeef00112233445566778899aabb_<redacted>');
    assert.doesNotMatch(JSON.stringify(recharges), /2026000001|测试同学/);
  });
});

test('pysd real-mode handles HTTP 200 auth-expired envelope retry, one-shot browserSsoImpl fallback, and standard error mapping', async () => {
  await withEnv({ JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: '1' }, async () => {
    // 1. HTTP 200 { success: false, reason: '未登录或会话已过期' } triggers one-shot CAS retry and recovers with valid CASTGC
    const retryCalls = [];
    const recovered = await listPysdRecharges({
      state: {
        cookies: [
          { name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
          { name: 'JSESSIONID', value: 'stale-pysd', domain: 'pysd.jnu.edu.cn', path: '/weoverview', expires: -1 }
        ]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(String(url));
        const cookie = String(init.headers?.Cookie ?? '');
        retryCalls.push({ url: parsed.href, method: init.method ?? 'GET', cookie });

        if (parsed.pathname === PYSD_RECHARGE_INFO_PATH) {
          if (cookie.includes('JSESSIONID=fresh-pysd')) {
            return jsonResponse({
              success: true,
              reason: null,
              data: { list: [{ payType: 4, orderNo: 'abcd1234_2026000001_测试同学', transType: 1, dealDt: '2026-12-20 18:30:00', dealAmt: 50 }] }
            });
          }
          return jsonResponse({ success: false, reason: '未登录或会话已过期', data: null });
        }
        if (parsed.origin === PYSD_ORIGIN && parsed.pathname === '/weoverview/overview/index.do') {
          if (parsed.searchParams.get('ticket') === 'ST-fresh') {
            return new Response('<html>ok</html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'set-cookie': 'JSESSIONID=fresh-pysd; Path=/weoverview; HttpOnly'
              }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: `https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(PYSD_ENTRY_URL)}` }
          });
        }
        if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
          return new Response(null, {
            status: 302,
            headers: { location: `${PYSD_ENTRY_URL}?ticket=ST-fresh` }
          });
        }
        return new Response('unexpected', { status: 404 });
      },
      persist: false
    });
    assert.equal(recovered.count, 1);
    assert.equal(recovered.records[0].orderId, 'abcd1234');
    assert.equal(retryCalls.filter((c) => c.url.includes('icas.jnu.edu.cn')).length, 1);

    // 2. HTTP 200 auth-expired envelope WITHOUT CASTGC fails with LOGIN_REQUIRED (exit 3)
    const hostOnlyState = {
      cookies: [{ name: 'JSESSIONID', value: 'stale-only', domain: 'pysd.jnu.edu.cn', path: '/weoverview', expires: -1 }]
    };
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => jsonResponse({ success: false, reason: '未登录或会话已过期', data: null }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // 3. One-shot browserSsoImpl silent fallback succeeds when pure-HTTP CAS cannot establish session
    let browserSsoCalls = 0;
    const browserFallbackRes = await listPysdRecharges({
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(String(url));
        const cookie = String(init.headers?.Cookie ?? '');
        if (parsed.origin === PYSD_ORIGIN && parsed.pathname === '/weoverview/overview/index.do') {
          return new Response('<html><body><div id="app">Loading...</div></body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (parsed.pathname === PYSD_RECHARGE_INFO_PATH && cookie.includes('JSESSIONID=pysd-browser')) {
          return jsonResponse({
            success: true,
            reason: null,
            data: { list: [] }
          });
        }
        return new Response('unexpected', { status: 404 });
      },
      browserSsoImpl: async ({ service }) => {
        browserSsoCalls += 1;
        assert.equal(service, 'pysd');
        return {
          ok: true,
          cookies: [
            { name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
            { name: 'JSESSIONID', value: 'pysd-browser', domain: 'pysd.jnu.edu.cn', path: '/weoverview', expires: -1 }
          ]
        };
      },
      persist: false
    });
    assert.equal(browserSsoCalls, 1);
    assert.equal(browserFallbackRes.count, 0);

    // 4. browserSsoImpl fails closed with LOGIN_REQUIRED when ICAS requires interactive login
    let failedBrowserCalls = 0;
    await assert.rejects(
      () => listPysdRecharges({
        state: {
          cookies: [{ name: 'CASTGC', value: 'TGT-expired', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
        },
        fetchImpl: async () => new Response('<html><body><div id="app">Loading...</div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        }),
        browserSsoImpl: async ({ service }) => {
          failedBrowserCalls += 1;
          assert.equal(service, 'pysd');
          return { ok: false, reason: 'cas-login-required', finalHost: 'icas.jnu.edu.cn', finalPath: '/cas/login' };
        },
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );
    assert.equal(failedBrowserCalls, 1);

    // 5. Standard error mapping
    // 302 to icas without CASTGC -> LOGIN_REQUIRED (3)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response(null, {
          status: 302,
          headers: { location: `https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(PYSD_ENTRY_URL)}` }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // 401 -> LOGIN_REQUIRED (3)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('unauthorized', { status: 401 }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // CAS login HTML -> LOGIN_REQUIRED (3)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('<html><head><title>暨南大学统一身份认证</title></head><body><form action="/cas/login"></form></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=UTF-8' }
        }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // Empty body -> LOGIN_REQUIRED (3)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('', { status: 200, headers: { 'content-type': 'text/html' } }),
        persist: false
      }),
      (err) => err.code === 'LOGIN_REQUIRED' && exitCodeFor(err.code) === 3
    );

    // 429 -> RATE_LIMITED (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('too many requests', { status: 429 }),
        persist: false
      }),
      (err) => err.code === 'RATE_LIMITED' && exitCodeFor(err.code) === 4
    );

    // 403 -> PERMISSION_DENIED (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('forbidden', { status: 403 }),
        persist: false
      }),
      (err) => err.code === 'PERMISSION_DENIED' && exitCodeFor(err.code) === 4
    );

    // 500 -> UPSTREAM_ERROR (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('internal error', { status: 500 }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_ERROR' && exitCodeFor(err.code) === 4
    );

    // Non-auth { success: false, reason } -> UPSTREAM_ERROR (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => jsonResponse({ success: false, reason: '房间账单结算中', data: null }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_ERROR' && exitCodeFor(err.code) === 4
    );

    // Non-JSON HTML -> UPSTREAM_CHANGED (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => new Response('<html><body>unexpected markup</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_CHANGED' && exitCodeFor(err.code) === 4
    );

    // Malformed envelope -> UPSTREAM_CHANGED (4)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => jsonResponse({ ok: true, list: [] }),
        persist: false
      }),
      (err) => err.code === 'UPSTREAM_CHANGED' && exitCodeFor(err.code) === 4
    );

    // Network throw -> NETWORK_ERROR (5)
    await assert.rejects(
      () => listPysdRecharges({
        state: hostOnlyState,
        fetchImpl: async () => {
          throw new TypeError('fetch failed');
        },
        persist: false
      }),
      (err) => err.code === 'NETWORK_ERROR' && exitCodeFor(err.code) === 5
    );
  });
});

// ---------------------------------------------------------------------------
// 4. waitForSession (pysd.jnu.edu.cn) tests
// ---------------------------------------------------------------------------

test('waitForSession accepts pysd 200 { success: true, data } with empty PageTip and rejects PageTip/failure/array/302', async () => {
  // Happy path: empty PageTip + 200 { success: true, data: {...} }
  const seenProbe = [];
  const okContext = {
    once: () => {},
    request: {
      post: async (url, options) => {
        seenProbe.push({ url, options });
        return {
          status: () => 200,
          ok: () => true,
          json: async () => ({
            success: true,
            reason: null,
            data: { actCode: 'T010101001', balance: 120.5, ownerName: '101房', ownerId: 'T010101' }
          })
        };
      }
    }
  };
  const okPage = {
    isClosed: () => false,
    url: () => PYSD_ENTRY_URL,
    evaluate: async () => ''
  };
  const okOutcome = await waitForSession(okContext, okPage, {
    targetUrl: PYSD_ENTRY_URL,
    timeoutMs: 3000,
    failFastOnLoginForm: true
  });
  assert.equal(okOutcome, 'authenticated');
  assert.equal(seenProbe.length, 1);
  assert.equal(seenProbe[0].url, `${PYSD_ORIGIN}${PYSD_ACT_INFO_PATH}`);
  assert.equal(seenProbe[0].options.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.equal(seenProbe[0].options.headers.Referer, PYSD_ENTRY_URL);
  assert.equal(seenProbe[0].options.maxRedirects, 0);

  // Rejection cases run in parallel (single poll each, short deadline)
  let pageTipPostCalls = 0;
  const [tipOutcome, failOutcome, arrayOutcome, redirectOutcome] = await Promise.all([
    // 1. Non-empty PageTip must reject without probing actInfo.do
    waitForSession(
      {
        once: () => {},
        request: {
          post: async () => {
            pageTipPostCalls += 1;
            return { status: () => 200, ok: () => true, json: async () => ({ success: true, data: {} }) };
          }
        }
      },
      {
        isClosed: () => false,
        url: () => PYSD_ENTRY_URL,
        evaluate: async () => '未绑定宿舍账户'
      },
      { targetUrl: PYSD_ENTRY_URL, timeoutMs: 120, failFastOnLoginForm: true }
    ),
    // 2. success: false
    waitForSession(
      {
        once: () => {},
        request: {
          post: async () => ({
            status: () => 200,
            ok: () => true,
            json: async () => ({ success: false, reason: '未登录', data: null })
          })
        }
      },
      { isClosed: () => false, url: () => PYSD_ENTRY_URL, evaluate: async () => '' },
      { targetUrl: PYSD_ENTRY_URL, timeoutMs: 120, failFastOnLoginForm: true }
    ),
    // 3. Array data
    waitForSession(
      {
        once: () => {},
        request: {
          post: async () => ({
            status: () => 200,
            ok: () => true,
            json: async () => ({ success: true, data: [] })
          })
        }
      },
      { isClosed: () => false, url: () => PYSD_ENTRY_URL, evaluate: async () => '' },
      { targetUrl: PYSD_ENTRY_URL, timeoutMs: 120, failFastOnLoginForm: true }
    ),
    // 4. HTTP 302 redirect
    waitForSession(
      {
        once: () => {},
        request: {
          post: async () => ({
            status: () => 302,
            ok: () => false,
            json: async () => ({ success: true, data: {} })
          })
        }
      },
      { isClosed: () => false, url: () => PYSD_ENTRY_URL, evaluate: async () => '' },
      { targetUrl: PYSD_ENTRY_URL, timeoutMs: 120, failFastOnLoginForm: true }
    )
  ]);

  assert.equal(tipOutcome, 'timeout');
  assert.equal(pageTipPostCalls, 0);
  assert.equal(failOutcome, 'timeout');
  assert.equal(arrayOutcome, 'timeout');
  assert.equal(redirectOutcome, 'timeout');
});

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=UTF-8', ...headers }
  });
}
