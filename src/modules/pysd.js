import { CliError, invalidArgument, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  PYSD_ENTRY_URL,
  PYSD_HOST,
  PYSD_ORIGIN,
  PYSD_TREND_MODES,
  PYSD_UTILITY_TYPES,
  parsePysdCurrentBill,
  parsePysdMonthBill,
  parsePysdRecharges,
  parsePysdStatus,
  parsePysdTrend,
  parsePysdYearBill,
  sanitizePysdRaw
} from '../parsers/pysd-parser.js';

export { PYSD_ENTRY_URL, PYSD_HOST, PYSD_ORIGIN, PYSD_TREND_MODES, PYSD_UTILITY_TYPES };

export const PYSD_ACT_INFO_PATH = '/weoverview/overview/actInfo.do';
export const PYSD_SUBSIDY_INFO_PATH = '/weoverview/overview/subsidyInfo.do';
export const PYSD_PRICE_INFO_PATH = '/weoverview/overview/priceInfo.do';
export const PYSD_BILL_INFO_PATH = '/weoverview/overview/billInfo.do';
export const PYSD_BILL_MONTH_INFO_PATH = '/weoverview/overview/billMonthInfo.do';
export const PYSD_BILL_YEAR_TREND_PATH = '/weoverview/overview/billYearTrend.do';
export const PYSD_DAILY_TREND_PATH = '/weoverview/overview/dailyTrend.do';
export const PYSD_MONTHLY_TREND_PATH = '/weoverview/overview/monthlyTrend.do';
export const PYSD_ENERGY_TREND_PATH = '/weoverview/overview/energyTrend.do';
export const PYSD_RECHARGE_INFO_PATH = '/weoverview/overview/rechargeInfo.do';

export const PYSD_LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if pysd.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service pysd`).';

const PYSD_AUTH_REASON_PATTERN =
  /登录|认证|未授权|会话(?:已)?(?:过期|失效|超时)|login|unauth|session|expired/i;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const YEAR_PATTERN = /^\d{4}$/;

export function isPysdAuthExpiredJson(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.success !== false) {
    return false;
  }
  if (payload.code === 401) return true;
  const reason = String(payload.reason ?? payload.msg ?? payload.message ?? '');
  return PYSD_AUTH_REASON_PATTERN.test(reason);
}

export function unwrapPysdResponse(envelope, endpoint) {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    Array.isArray(envelope) ||
    typeof envelope.success !== 'boolean'
  ) {
    throw upstreamChanged(`Unexpected pysd.jnu.edu.cn response envelope from ${endpoint}.`, { endpoint });
  }

  const reason = typeof envelope.reason === 'string' && envelope.reason.trim() ? envelope.reason.trim() : null;

  if (envelope.success === false) {
    if (isPysdAuthExpiredJson(envelope)) {
      throw new CliError('LOGIN_REQUIRED', reason || 'pysd.jnu.edu.cn session is missing or expired.', {
        hint: PYSD_LOGIN_HINT,
        details: { endpoint, ...(reason ? { reason } : {}) }
      });
    }
    throw new CliError(
      'UPSTREAM_ERROR',
      `pysd.jnu.edu.cn ${endpoint} returned failure${reason ? `: ${reason}` : '.'}`,
      {
        details: { endpoint, ...(reason ? { reason } : {}) }
      }
    );
  }

  if (!envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) {
    throw upstreamChanged(`Unexpected pysd.jnu.edu.cn data payload from ${endpoint}.`, { endpoint });
  }

  return envelope.data;
}

function buildPysdSessionOptions({ state, fetchImpl, browserSsoImpl, persist } = {}) {
  return {
    service: 'pysd',
    host: PYSD_HOST,
    entryUrl: PYSD_ENTRY_URL,
    paceKey: 'pysd',
    paceMs: 350,
    loginHint: PYSD_LOGIN_HINT,
    exactHostCookie: true,
    emptyBodyMeansAuthExpired: true,
    isAuthExpiredJson: isPysdAuthExpiredJson,
    state,
    fetchImpl,
    browserSsoImpl,
    persist
  };
}

async function postPysdEndpoint(requestJson, path, { form } = {}) {
  const envelope = await requestJson('POST', path, {
    baseUrl: PYSD_ORIGIN,
    referer: PYSD_ENTRY_URL,
    origin: PYSD_ORIGIN,
    ...(form !== undefined ? { form } : {})
  });
  const data = unwrapPysdResponse(envelope, path);
  return { envelope, data };
}

async function readPysdMockRoute(baseKey, { specificKey = null } = {}) {
  if (specificKey) {
    try {
      return await readMockRoute(specificKey, { loginHint: PYSD_LOGIN_HINT });
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== 'UPSTREAM_ERROR') {
        throw error;
      }
    }
  }
  return readMockRoute(baseKey, { loginHint: PYSD_LOGIN_HINT });
}

function validateMonthOption(month) {
  const value = String(month).trim();
  if (!MONTH_PATTERN.test(value)) {
    throw invalidArgument(`Invalid --month "${month}". Expected YYYY-MM (e.g. 2026-12).`);
  }
  const yearNum = Number(value.slice(0, 4));
  if (yearNum < 1970 || yearNum > 2100) {
    throw invalidArgument(`Invalid --month "${month}". Year must be between 1970 and 2100.`);
  }
  return value;
}

function validateYearOption(year) {
  const value = String(year).trim();
  if (!YEAR_PATTERN.test(value)) {
    throw invalidArgument(`Invalid --year "${year}". Expected YYYY (e.g. 2026).`);
  }
  const yearNum = Number(value);
  if (yearNum < 1970 || yearNum > 2100) {
    throw invalidArgument(`Invalid --year "${year}". Year must be between 1970 and 2100.`);
  }
  return value;
}

function validateUtilityTypeOption(type) {
  const value = type === undefined || type === null ? 'all' : String(type).trim();
  if (!PYSD_UTILITY_TYPES.includes(value)) {
    throw invalidArgument(
      `Invalid --type "${type}". Use one of: ${PYSD_UTILITY_TYPES.join(', ')}.`
    );
  }
  return value;
}

function validateTrendModeOption(mode) {
  const value = String(mode).trim();
  if (!PYSD_TREND_MODES.includes(value)) {
    throw invalidArgument(
      `Invalid --mode "${mode}". Use one of: ${PYSD_TREND_MODES.join(', ')}.`
    );
  }
  return value;
}

export async function getPysdStatus({ raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  let actEnvelope;
  let subsidyEnvelope;
  let priceEnvelope;
  let actData;
  let subsidyData;
  let priceData;

  if (isMockMode() && !fetchImpl) {
    actEnvelope = await readPysdMockRoute(`PYSD POST ${PYSD_ACT_INFO_PATH}`);
    actData = unwrapPysdResponse(actEnvelope, PYSD_ACT_INFO_PATH);
    subsidyEnvelope = await readPysdMockRoute(`PYSD POST ${PYSD_SUBSIDY_INFO_PATH}`);
    subsidyData = unwrapPysdResponse(subsidyEnvelope, PYSD_SUBSIDY_INFO_PATH);
    priceEnvelope = await readPysdMockRoute(`PYSD POST ${PYSD_PRICE_INFO_PATH}`);
    priceData = unwrapPysdResponse(priceEnvelope, PYSD_PRICE_INFO_PATH);
  } else {
    ({
      actEnvelope,
      subsidyEnvelope,
      priceEnvelope,
      actData,
      subsidyData,
      priceData
    } = await withServiceSession(
      buildPysdSessionOptions({ state, fetchImpl, browserSsoImpl, persist }),
      async ({ requestJson }) => {
        const act = await postPysdEndpoint(requestJson, PYSD_ACT_INFO_PATH);
        const subsidy = await postPysdEndpoint(requestJson, PYSD_SUBSIDY_INFO_PATH);
        const price = await postPysdEndpoint(requestJson, PYSD_PRICE_INFO_PATH);
        return {
          actEnvelope: act.envelope,
          subsidyEnvelope: subsidy.envelope,
          priceEnvelope: price.envelope,
          actData: act.data,
          subsidyData: subsidy.data,
          priceData: price.data
        };
      }
    ));
  }

  const parsed = parsePysdStatus(actData, subsidyData, priceData);
  return {
    entryUrl: PYSD_ENTRY_URL,
    ...parsed,
    ...(raw
      ? {
          raw: sanitizePysdRaw({
            actInfo: actEnvelope,
            subsidyInfo: subsidyEnvelope,
            priceInfo: priceEnvelope
          })
        }
      : {})
  };
}

export async function getPysdBill({
  month,
  year,
  type = 'all',
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const hasMonth = month !== undefined && month !== null;
  const hasYear = year !== undefined && year !== null;
  if (hasMonth && hasYear) {
    throw invalidArgument('Cannot combine --month and --year; specify one or neither.');
  }

  const normalizedType = validateUtilityTypeOption(type);
  const validatedMonth = hasMonth ? validateMonthOption(month) : null;
  const validatedYear = hasYear ? validateYearOption(year) : null;

  let endpoint;
  let form;
  let mockBaseKey;
  let mockSpecificKey = null;

  if (validatedMonth) {
    endpoint = PYSD_BILL_MONTH_INFO_PATH;
    form = { date: validatedMonth };
    mockBaseKey = `PYSD POST ${PYSD_BILL_MONTH_INFO_PATH}`;
    mockSpecificKey = `${mockBaseKey}?date=${validatedMonth}`;
  } else if (validatedYear) {
    endpoint = PYSD_BILL_YEAR_TREND_PATH;
    form = { date: validatedYear };
    mockBaseKey = `PYSD POST ${PYSD_BILL_YEAR_TREND_PATH}`;
    mockSpecificKey = `${mockBaseKey}?date=${validatedYear}`;
  } else {
    endpoint = PYSD_BILL_INFO_PATH;
    form = undefined;
    mockBaseKey = `PYSD POST ${PYSD_BILL_INFO_PATH}`;
  }

  let envelope;
  let data;

  if (isMockMode() && !fetchImpl) {
    envelope = await readPysdMockRoute(mockBaseKey, { specificKey: mockSpecificKey });
    data = unwrapPysdResponse(envelope, endpoint);
  } else {
    ({ envelope, data } = await withServiceSession(
      buildPysdSessionOptions({ state, fetchImpl, browserSsoImpl, persist }),
      ({ requestJson }) => postPysdEndpoint(requestJson, endpoint, { form })
    ));
  }

  let parsed;
  if (validatedMonth) {
    parsed = parsePysdMonthBill(data, { type: normalizedType, month: validatedMonth });
  } else if (validatedYear) {
    parsed = parsePysdYearBill(data, { type: normalizedType, year: validatedYear });
  } else {
    parsed = parsePysdCurrentBill(data, { type: normalizedType });
  }

  return {
    entryUrl: PYSD_ENTRY_URL,
    endpoint,
    ...parsed,
    ...(raw ? { raw: sanitizePysdRaw(envelope) } : {})
  };
}

export async function getPysdTrend({
  mode,
  month,
  year,
  type = 'all',
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const hasMode = mode !== undefined && mode !== null;
  const hasMonth = month !== undefined && month !== null;
  const hasYear = year !== undefined && year !== null;

  const validatedMode = hasMode ? validateTrendModeOption(mode) : null;
  const normalizedType = validateUtilityTypeOption(type);
  const validatedMonth = hasMonth ? validateMonthOption(month) : null;
  const validatedYear = hasYear ? validateYearOption(year) : null;

  if (validatedMonth && validatedYear) {
    throw invalidArgument('Cannot combine --month and --year; specify one or neither.');
  }
  if (validatedMonth && validatedMode === 'year') {
    throw invalidArgument('Cannot combine --month with --mode year.');
  }
  if (validatedYear && validatedMode === 'month') {
    throw invalidArgument('Cannot combine --year with --mode month.');
  }

  let effectiveMode;
  let endpoint;
  let form;
  let date = null;
  let mockBaseKey;
  let mockSpecificKey = null;

  if (validatedMonth) {
    effectiveMode = 'month';
    endpoint = PYSD_ENERGY_TREND_PATH;
    form = { mode: 'month', date: validatedMonth };
    date = validatedMonth;
    mockBaseKey = `PYSD POST ${PYSD_ENERGY_TREND_PATH}?mode=month`;
    mockSpecificKey = `${mockBaseKey}&date=${validatedMonth}`;
  } else if (validatedYear) {
    effectiveMode = 'year';
    endpoint = PYSD_ENERGY_TREND_PATH;
    form = { mode: 'year', date: validatedYear };
    date = validatedYear;
    mockBaseKey = `PYSD POST ${PYSD_ENERGY_TREND_PATH}?mode=year`;
    mockSpecificKey = `${mockBaseKey}&date=${validatedYear}`;
  } else if (validatedMode === 'year') {
    effectiveMode = 'year';
    endpoint = PYSD_MONTHLY_TREND_PATH;
    form = undefined;
    mockBaseKey = `PYSD POST ${PYSD_MONTHLY_TREND_PATH}`;
  } else {
    effectiveMode = 'month';
    endpoint = PYSD_DAILY_TREND_PATH;
    form = undefined;
    mockBaseKey = `PYSD POST ${PYSD_DAILY_TREND_PATH}`;
  }

  let envelope;
  let data;

  if (isMockMode() && !fetchImpl) {
    envelope = await readPysdMockRoute(mockBaseKey, { specificKey: mockSpecificKey });
    data = unwrapPysdResponse(envelope, endpoint);
  } else {
    ({ envelope, data } = await withServiceSession(
      buildPysdSessionOptions({ state, fetchImpl, browserSsoImpl, persist }),
      ({ requestJson }) => postPysdEndpoint(requestJson, endpoint, { form })
    ));
  }

  const parsed = parsePysdTrend(data, {
    mode: effectiveMode,
    date,
    type: normalizedType
  });

  return {
    entryUrl: PYSD_ENTRY_URL,
    endpoint,
    ...parsed,
    ...(raw ? { raw: sanitizePysdRaw(envelope) } : {})
  };
}

export async function listPysdRecharges({
  limit,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  if (limit !== undefined && limit !== null) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw invalidArgument('--limit must be a positive integer.');
    }
  }

  let envelope;
  let data;

  if (isMockMode() && !fetchImpl) {
    envelope = await readPysdMockRoute(`PYSD POST ${PYSD_RECHARGE_INFO_PATH}`);
    data = unwrapPysdResponse(envelope, PYSD_RECHARGE_INFO_PATH);
  } else {
    ({ envelope, data } = await withServiceSession(
      buildPysdSessionOptions({ state, fetchImpl, browserSsoImpl, persist }),
      ({ requestJson }) => postPysdEndpoint(requestJson, PYSD_RECHARGE_INFO_PATH)
    ));
  }

  const parsed = parsePysdRecharges(data, { limit });
  return {
    entryUrl: PYSD_ENTRY_URL,
    endpoint: PYSD_RECHARGE_INFO_PATH,
    ...(limit !== undefined && limit !== null ? { limit } : {}),
    ...parsed,
    ...(raw ? { raw: sanitizePysdRaw(envelope) } : {})
  };
}
