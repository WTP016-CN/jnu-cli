import { invalidArgument, upstreamChanged } from '../lib/errors.js';

export const PYSD_HOST = 'pysd.jnu.edu.cn';
export const PYSD_ORIGIN = `https://${PYSD_HOST}`;
export const PYSD_ENTRY_URL = `${PYSD_ORIGIN}/weoverview/overview/index.do`;

export const PYSD_UTILITY_TYPES = Object.freeze(['all', 'electricity', 'hot-water', 'cold-water']);
export const PYSD_TREND_MODES = Object.freeze(['month', 'year']);

const UTILITY_ORDER = Object.freeze({
  electricity: 1,
  'hot-water': 2,
  'cold-water': 3,
  unknown: 99
});

const REDACTED_KEYS = new Set([
  'username',
  'userName',
  'userId',
  'studentId',
  'xh',
  'name',
  'realName',
  'phone',
  'mobile',
  'tel',
  'email',
  'idCard',
  'idCardNum',
  'citizenId',
  'openId',
  'openid',
  'unionId',
  'unionid',
  'roomNo',
  'building',
  'ip',
  'token',
  'password',
  'secret',
  'ticket',
  'accountKey'
]);

const ORDER_NO_KEY_PATTERN = /^order_?no$/i;
const DATA_URI_BASE64_PATTERN = /^data:[^;,]+;base64,/i;
const RAW_BASE64_BLOB_PATTERN = /^[A-Za-z0-9+/=\r\n]+$/;
const JNU_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const SAFE_ASCII_TOKEN_PATTERN = /^[\x21-\x7e]+$/;

export function resolvePysdZone(zoneCode) {
  const code = textOrNull(zoneCode);
  if (code) {
    if (code === '4401000001_1' || code.endsWith('_1')) {
      return { zoneCode: code, utility: 'electricity', utilityName: '电', unit: 'kWh' };
    }
    if (code === '4401000001_2' || code.endsWith('_2')) {
      return { zoneCode: code, utility: 'hot-water', utilityName: '热水', unit: 'm³' };
    }
    if (code === '4401000001_3' || code.endsWith('_3')) {
      return { zoneCode: code, utility: 'cold-water', utilityName: '冷水', unit: 'm³' };
    }
  }
  return {
    zoneCode: code,
    utility: 'unknown',
    utilityName: code ?? '未知',
    unit: null
  };
}

export function extractSafeOrderId(rawOrderNo) {
  const text = textOrNull(rawOrderNo);
  if (!text) return null;
  const sepIndex = text.indexOf('_');
  if (sepIndex === -1) {
    return SAFE_ASCII_TOKEN_PATTERN.test(text) ? text : '<redacted>';
  }
  const prefix = text.slice(0, sepIndex).trim();
  if (!prefix || !SAFE_ASCII_TOKEN_PATTERN.test(prefix)) {
    return null;
  }
  return prefix;
}

export function formatPysdTimestamp(raw) {
  const text = textOrNull(raw);
  if (!text) return null;
  const match = text.match(JNU_DATETIME_PATTERN);
  if (match) {
    if (!isValidCalendarDateTime(match)) return null;
    const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}+08:00`;
    return Number.isFinite(Date.parse(iso)) ? iso : null;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? text : null;
}

export function parsePysdTimestamp(raw) {
  const formatted = formatPysdTimestamp(raw);
  if (!formatted) return null;
  const ms = Date.parse(formatted);
  return Number.isFinite(ms) ? ms : null;
}

export function sumMoney(values) {
  const sum = values.reduce(
    (acc, val) => (typeof val === 'number' && Number.isFinite(val) ? acc + val : acc),
    0
  );
  const rounded = Math.round(sum * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function sanitizePysdRaw(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePysdRaw(item));
  }
  if (typeof value === 'string') {
    if (DATA_URI_BASE64_PATTERN.test(value) && value.length > 128) {
      return '<omitted>';
    }
    if (value.length > 512 && RAW_BASE64_BLOB_PATTERN.test(value)) {
      return '<omitted>';
    }
    return value;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (ORDER_NO_KEY_PATTERN.test(key)) {
      out[key] = redactOrderNo(entryValue);
      continue;
    }
    if (REDACTED_KEYS.has(key)) {
      out[key] = redactValue(entryValue);
      continue;
    }
    out[key] = sanitizePysdRaw(entryValue);
  }
  return out;
}

export function parsePysdStatus(actPayload, subsidyPayload, pricePayload) {
  const act = unwrapParserData(actPayload, '/weoverview/overview/actInfo.do');
  const subsidy = unwrapParserData(subsidyPayload, '/weoverview/overview/subsidyInfo.do');
  const price = unwrapParserData(pricePayload, '/weoverview/overview/priceInfo.do');

  if (
    act.actCode === undefined &&
    act.balance === undefined &&
    act.ownerName === undefined &&
    act.ownerId === undefined
  ) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn actInfo.do response shape.');
  }
  if (
    subsidy.headCount === undefined &&
    subsidy.elecSubsidyBalance === undefined &&
    subsidy.coldWaterSubsidyBalance === undefined &&
    subsidy.hotWaterSubsidyBalance === undefined
  ) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn subsidyInfo.do response shape.');
  }
  if (
    price.elecPrice === undefined &&
    price.coldWaterPrice === undefined &&
    price.hotWaterPrice === undefined
  ) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn priceInfo.do response shape.');
  }

  return {
    account: {
      accountCode: textOrNull(act.actCode),
      ownerId: textOrNull(act.ownerId),
      roomName: textOrNull(act.ownerName),
      balance: numberOrNull(act.balance),
      currency: 'CNY'
    },
    subsidy: {
      headCount: numberOrNull(subsidy.headCount),
      electricityBalance: numberOrNull(subsidy.elecSubsidyBalance),
      coldWaterBalance: numberOrNull(subsidy.coldWaterSubsidyBalance),
      hotWaterBalance: numberOrNull(subsidy.hotWaterSubsidyBalance)
    },
    prices: {
      electricity: {
        price: numberOrNull(price.elecPrice),
        unit: 'CNY/kWh'
      },
      coldWater: {
        price: numberOrNull(price.coldWaterPrice),
        unit: 'CNY/m³'
      },
      hotWater: {
        price: numberOrNull(price.hotWaterPrice),
        unit: 'CNY/m³'
      }
    }
  };
}

export function parsePysdCurrentBill(payload, { type = 'all' } = {}) {
  const normalizedType = normalizeUtilityFilter(type);
  const data = unwrapParserData(payload, '/weoverview/overview/billInfo.do');
  if (!Array.isArray(data.list)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn billInfo.do response shape.');
  }

  const allMeters = data.list.filter(isPlainObject).map((row) => normalizeMeterRow(row, { includeUnitPrice: true }));
  const meters = normalizedType === 'all'
    ? allMeters
    : allMeters.filter((meter) => meter.utility === normalizedType);

  const meterTotals = normalizedType === 'all'
    ? {
        grossAmount: numberOrNull(data.totalAmt) ?? sumMoney(meters.map((m) => m.grossAmount)),
        usageAmount: numberOrNull(data.totalUseAmt) ?? sumMoney(meters.map((m) => m.usageAmount)),
        waivedAmount: numberOrNull(data.totalFreeAmt) ?? sumMoney(meters.map((m) => m.waivedAmount))
      }
    : {
        grossAmount: sumMoney(meters.map((m) => m.grossAmount)),
        usageAmount: sumMoney(meters.map((m) => m.usageAmount)),
        waivedAmount: sumMoney(meters.map((m) => m.waivedAmount))
      };

  return {
    scope: 'current',
    currency: 'CNY',
    type: normalizedType,
    count: meters.length,
    meterTotals,
    meters
  };
}

export function parsePysdMonthBill(payload, { type = 'all', month = null } = {}) {
  const normalizedType = normalizeUtilityFilter(type);
  const data = unwrapParserData(payload, '/weoverview/overview/billMonthInfo.do');
  if (!Array.isArray(data.list)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn billMonthInfo.do response shape.');
  }
  if (data.summary !== undefined && data.summary !== null && !Array.isArray(data.summary)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn billMonthInfo.do summary field.');
  }
  if (data.total !== undefined && data.total !== null && !isPlainObject(data.total)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn billMonthInfo.do total field.');
  }

  const allMeters = data.list.filter(isPlainObject).map((row) => normalizeMeterRow(row, { includeUnitPrice: false }));
  const meters = normalizedType === 'all'
    ? allMeters
    : allMeters.filter((meter) => meter.utility === normalizedType);

  const allSummary = (data.summary ?? []).filter(isPlainObject).map((row) => {
    const zone = resolvePysdZone(row.zoneCode);
    return {
      zoneCode: zone.zoneCode,
      utility: zone.utility,
      utilityName: zone.utilityName,
      unit: zone.unit,
      usageAmount: numberOrNull(row.useAmt),
      subsidyAmount: numberOrNull(row.subsidyAmt),
      payableAmount: numberOrNull(row.totalAmt)
    };
  });
  const summary = normalizedType === 'all'
    ? allSummary
    : allSummary.filter((entry) => entry.utility === normalizedType);

  const meterTotals = normalizedType === 'all'
    ? {
        grossAmount: numberOrNull(data.totalAmt) ?? sumMoney(meters.map((m) => m.grossAmount)),
        usageAmount: numberOrNull(data.totalUseAmt) ?? sumMoney(meters.map((m) => m.usageAmount)),
        waivedAmount: numberOrNull(data.totalFreeAmt) ?? sumMoney(meters.map((m) => m.waivedAmount))
      }
    : {
        grossAmount: sumMoney(meters.map((m) => m.grossAmount)),
        usageAmount: sumMoney(meters.map((m) => m.usageAmount)),
        waivedAmount: sumMoney(meters.map((m) => m.waivedAmount))
      };

  const netTotal = normalizedType === 'all' && isPlainObject(data.total)
    ? {
        usageAmount: numberOrNull(data.total.useAmt) ?? sumMoney(summary.map((s) => s.usageAmount)),
        subsidyAmount: numberOrNull(data.total.subsidyAmt) ?? sumMoney(summary.map((s) => s.subsidyAmount)),
        payableAmount: numberOrNull(data.total.totalAmt) ?? sumMoney(summary.map((s) => s.payableAmount))
      }
    : {
        usageAmount: sumMoney(summary.map((s) => s.usageAmount)),
        subsidyAmount: sumMoney(summary.map((s) => s.subsidyAmount)),
        payableAmount: sumMoney(summary.map((s) => s.payableAmount))
      };

  return {
    scope: 'month',
    month: textOrNull(data.month) ?? textOrNull(month),
    currency: 'CNY',
    type: normalizedType,
    count: meters.length,
    meterTotals,
    summary,
    netTotal,
    meters
  };
}

export function parsePysdYearBill(payload, { type = 'all', year = null } = {}) {
  const normalizedType = normalizeUtilityFilter(type);
  const data = unwrapParserData(payload, '/weoverview/overview/billYearTrend.do');
  if (!Array.isArray(data.list)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn billYearTrend.do response shape.');
  }

  const resolvedYear = textOrNull(data.year) ?? textOrNull(year);
  const items = [];

  for (const row of data.list) {
    if (!isPlainObject(row)) continue;
    const dt = normalizeDt(row.dt);
    const payableAmount = numberOrNull(row.totalAmt);
    if (!dt || payableAmount === null) continue;
    const zone = resolvePysdZone(row.zoneCode);
    if (normalizedType !== 'all' && zone.utility !== normalizedType) continue;
    items.push({
      month: dt,
      period: resolvedYear ? `${resolvedYear}-${dt}` : dt,
      zoneCode: zone.zoneCode,
      utility: zone.utility,
      utilityName: zone.utilityName,
      payableAmount
    });
  }

  items.sort(compareByPeriodAndZone);

  const monthMap = new Map();
  const utilityBuckets = new Map();

  for (const item of items) {
    const utilityKey = item.utility !== 'unknown' ? item.utility : (item.zoneCode ?? 'unknown');

    let monthBucket = monthMap.get(item.month);
    if (!monthBucket) {
      monthBucket = {
        month: item.month,
        period: item.period,
        amounts: [],
        utilityAmounts: new Map()
      };
      monthMap.set(item.month, monthBucket);
    }
    monthBucket.amounts.push(item.payableAmount);
    if (!monthBucket.utilityAmounts.has(utilityKey)) {
      monthBucket.utilityAmounts.set(utilityKey, []);
    }
    monthBucket.utilityAmounts.get(utilityKey).push(item.payableAmount);

    if (!utilityBuckets.has(utilityKey)) {
      utilityBuckets.set(utilityKey, []);
    }
    utilityBuckets.get(utilityKey).push(item.payableAmount);
  }

  const byMonth = Array.from(monthMap.values()).map((bucket) => ({
    month: bucket.month,
    period: bucket.period,
    payableAmount: sumMoney(bucket.amounts),
    byUtility: Object.fromEntries(
      Array.from(bucket.utilityAmounts.entries()).map(([key, amounts]) => [key, sumMoney(amounts)])
    )
  }));

  const totalsByUtility = Object.fromEntries(
    Array.from(utilityBuckets.entries()).map(([key, amounts]) => [key, sumMoney(amounts)])
  );

  return {
    scope: 'year',
    year: resolvedYear,
    currency: 'CNY',
    type: normalizedType,
    count: items.length,
    totalPayableAmount: sumMoney(items.map((item) => item.payableAmount)),
    totalsByUtility,
    byMonth,
    items
  };
}

export function parsePysdTrend(payload, { mode = null, date = null, type = 'all' } = {}) {
  const normalizedType = normalizeUtilityFilter(type);
  const data = unwrapParserData(payload, '/weoverview/overview/energyTrend.do');
  if (!Array.isArray(data.list)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn trend response shape.');
  }

  const resolvedMode = textOrNull(data.mode) ?? textOrNull(mode) ?? 'month';
  const granularity = resolvedMode === 'year' ? 'month' : 'day';
  const resolvedDate = textOrNull(date);

  const points = [];
  for (const row of data.list) {
    if (!isPlainObject(row)) continue;
    const dt = normalizeDt(row.dt);
    const usage = numberOrNull(row.totalUse);
    if (!dt || usage === null) continue;
    const zone = resolvePysdZone(row.zoneCode);
    if (normalizedType !== 'all' && zone.utility !== normalizedType) continue;
    points.push({
      dt,
      period: resolvedDate ? `${resolvedDate}-${dt}` : dt,
      zoneCode: zone.zoneCode,
      utility: zone.utility,
      utilityName: zone.utilityName,
      unit: zone.unit,
      usage
    });
  }

  points.sort(compareByPeriodAndZone);

  const summaryMap = new Map();
  for (const point of points) {
    const key = point.utility !== 'unknown' ? point.utility : (point.zoneCode ?? 'unknown');
    let entry = summaryMap.get(key);
    if (!entry) {
      entry = {
        zoneCode: point.zoneCode,
        utility: point.utility,
        utilityName: point.utilityName,
        unit: point.unit,
        usages: []
      };
      summaryMap.set(key, entry);
    }
    entry.usages.push(point.usage);
  }

  const totalsByUtility = Object.fromEntries(
    Array.from(summaryMap.entries()).map(([key, entry]) => [
      key,
      {
        zoneCode: entry.zoneCode,
        utility: entry.utility,
        utilityName: entry.utilityName,
        unit: entry.unit,
        totalUsage: sumQuantity(entry.usages),
        count: entry.usages.length
      }
    ])
  );

  return {
    mode: resolvedMode,
    granularity,
    date: resolvedDate,
    type: normalizedType,
    count: points.length,
    totalsByUtility,
    points
  };
}

export function parsePysdRecharges(payload, { limit } = {}) {
  if (limit !== undefined && limit !== null) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw invalidArgument('--limit must be a positive integer.');
    }
  }

  const data = unwrapParserData(payload, '/weoverview/overview/rechargeInfo.do');
  if (!Array.isArray(data.list)) {
    throw upstreamChanged('Unexpected pysd.jnu.edu.cn rechargeInfo.do response shape.');
  }

  const allRecords = data.list.filter(isPlainObject).map((row) => ({
    orderId: extractSafeOrderId(row.orderNo),
    dealAt: formatPysdTimestamp(row.dealDt),
    dealTimestamp: parsePysdTimestamp(row.dealDt),
    amount: numberOrNull(row.dealAmt),
    currency: 'CNY',
    payType: numberOrNull(row.payType),
    transType: numberOrNull(row.transType)
  }));

  const records = limit !== undefined && limit !== null
    ? allRecords.slice(0, limit)
    : allRecords;

  return {
    currency: 'CNY',
    total: allRecords.length,
    count: records.length,
    totalAmount: sumMoney(records.map((record) => record.amount)),
    records
  };
}

function normalizeMeterRow(row, { includeUnitPrice }) {
  const zone = resolvePysdZone(row.zoneCode);
  return {
    item: textOrNull(row.item),
    zoneCode: zone.zoneCode,
    utility: zone.utility,
    utilityName: zone.utilityName,
    unit: zone.unit,
    startReading: numberOrNull(row.startVal),
    endReading: numberOrNull(row.endVal),
    usage: numberOrNull(row.totalUse),
    ...(includeUnitPrice ? { unitPrice: numberOrNull(row.price1) } : {}),
    grossAmount: numberOrNull(row.totalAmt),
    usageAmount: numberOrNull(row.useAmt),
    waivedAmount: numberOrNull(row.freeAmt),
    flag: numberOrNull(row.flag)
  };
}

function normalizeUtilityFilter(type) {
  const value = type === undefined || type === null ? 'all' : String(type).trim();
  if (!PYSD_UTILITY_TYPES.includes(value)) {
    throw invalidArgument(
      `Invalid --type "${type}". Use one of: ${PYSD_UTILITY_TYPES.join(', ')}.`
    );
  }
  return value;
}

function unwrapParserData(payload, endpoint) {
  if (!isPlainObject(payload)) {
    throw upstreamChanged(`Unexpected pysd.jnu.edu.cn response from ${endpoint}.`, { endpoint });
  }
  if (typeof payload.success === 'boolean') {
    if (!payload.success || !isPlainObject(payload.data)) {
      throw upstreamChanged(`Unexpected pysd.jnu.edu.cn envelope from ${endpoint}.`, { endpoint });
    }
    return payload.data;
  }
  return payload;
}

function compareByPeriodAndZone(a, b) {
  const dtA = a.dt ?? a.month ?? '';
  const dtB = b.dt ?? b.month ?? '';
  if (dtA !== dtB) return dtA.localeCompare(dtB);
  const orderA = UTILITY_ORDER[a.utility] ?? 99;
  const orderB = UTILITY_ORDER[b.utility] ?? 99;
  if (orderA !== orderB) return orderA - orderB;
  return String(a.zoneCode ?? '').localeCompare(String(b.zoneCode ?? ''));
}

function normalizeDt(value) {
  const text = textOrNull(value);
  if (!text) return null;
  if (/^\d{1,2}$/.test(text)) {
    return text.padStart(2, '0');
  }
  return text;
}

function sumQuantity(values) {
  const sum = values.reduce(
    (acc, val) => (typeof val === 'number' && Number.isFinite(val) ? acc + val : acc),
    0
  );
  const rounded = Math.round(sum * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function redactOrderNo(value) {
  const text = textOrNull(value);
  if (!text) return value;
  const sepIndex = text.indexOf('_');
  if (sepIndex > 0) {
    const prefix = text.slice(0, sepIndex).trim();
    if (prefix && SAFE_ASCII_TOKEN_PATTERN.test(prefix)) {
      return `${prefix}_<redacted>`;
    }
  }
  return '<redacted>';
}

function redactValue(value) {
  if (value === null || value === undefined || value === '') return value;
  if (Array.isArray(value)) return value.length > 0 ? '<redacted>' : [];
  if (typeof value === 'object') return Object.keys(value).length > 0 ? '<redacted>' : {};
  return String(value).trim() !== '' ? '<redacted>' : value;
}

function isValidCalendarDateTime(match) {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text || null;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}
