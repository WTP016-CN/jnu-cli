import { CliError } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  parseFeeInfoList,
  parseOrderRecords,
  parsePaidRecords,
  sanitizeFeeInfoRaw,
  sanitizePaidRecordsRaw,
  sumMoney
} from '../parsers/fee-parser.js';

export const FEE_ORIGIN = 'https://cw.jnu.edu.cn';
export const FEE_ENTRY_URL = `${FEE_ORIGIN}/fee/PayList.html`;
export const FEE_PAID_URL = `${FEE_ORIGIN}/fee/PayRecord.html`;
export const FEE_ORDER_URL = `${FEE_ORIGIN}/fee/OrderRecord.html`;

const FEE_BASE_URL = (process.env.JNU_PAY_BASE_URL || `${FEE_ORIGIN}/fee`).replace(/\/+$/, '');
const FEE_LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if cw.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service fee`).';

function isFeeAuthExpiredJson(payload, { pathname } = {}) {
  return Boolean(pathname && /\/passport\/islogined$/i.test(pathname) && payload === false);
}

async function ensureFeeSession(requestJson, referer) {
  const loggedIn = await requestJson(
    'GET',
    `${FEE_BASE_URL}/passport/islogined?t=${Math.random()}&_=${Date.now()}`,
    {
      referer,
      origin: FEE_ORIGIN
    }
  );
  if (loggedIn !== true) {
    throw new CliError('LOGIN_REQUIRED', 'cw.jnu.edu.cn session is not active or has expired.', {
      hint: FEE_LOGIN_HINT,
      details: { islogined: loggedIn }
    });
  }
}

export async function listUnpaidFees({
  includePaid = false,
  page = 1,
  limit = 20,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const showPaid = includePaid ? 'true' : 'false';
  let payload;

  if (isMockMode() && !fetchImpl) {
    payload = await readMockRoute(`FEE POST /fee/sf/Home/QueryFeeInfo?showPaid=${showPaid}`, {
      loginHint: FEE_LOGIN_HINT
    });
  } else {
    payload = await withServiceSession(
      {
        service: 'fee',
        host: 'cw.jnu.edu.cn',
        entryUrl: FEE_ENTRY_URL,
        paceKey: 'fee',
        loginHint: FEE_LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isFeeAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        await ensureFeeSession(requestJson, FEE_ENTRY_URL);
        return requestJson('POST', `${FEE_BASE_URL}/sf/Home/QueryFeeInfo`, {
          referer: FEE_ENTRY_URL,
          origin: FEE_ORIGIN,
          form: {
            showPaid,
            pageIndex: String(page - 1),
            pageSize: String(limit),
            sortField: '',
            sortOrder: ''
          }
        });
      }
    );
  }

  const parsed = parseFeeInfoList(payload);
  return {
    entryUrl: FEE_ENTRY_URL,
    includePaid: Boolean(includePaid),
    page,
    limit,
    total: parsed.total,
    count: parsed.items.length,
    totalReceivable: parsed.totalReceivable,
    totalPaid: parsed.totalPaid,
    totalUnpaid: parsed.totalUnpaid,
    items: parsed.items,
    ...(raw ? { raw: sanitizeFeeInfoRaw(payload) } : {})
  };
}

export async function listPaidFees({
  year,
  projectCode,
  page = 1,
  limit = 20,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const useMock = isMockMode() && !fetchImpl;
  let payload;

  if (useMock) {
    payload = await readMockRoute('FEE POST /fee/sf/Home/QueryPaidRecords', {
      loginHint: FEE_LOGIN_HINT
    });
  } else {
    const yearText = year !== undefined && year !== null ? String(year) : '';
    const projectText = projectCode ? String(projectCode).trim() : '';
    payload = await withServiceSession(
      {
        service: 'fee',
        host: 'cw.jnu.edu.cn',
        entryUrl: FEE_ENTRY_URL,
        paceKey: 'fee',
        loginHint: FEE_LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isFeeAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        await ensureFeeSession(requestJson, FEE_PAID_URL);
        return requestJson('POST', `${FEE_BASE_URL}/sf/Home/QueryPaidRecords`, {
          referer: FEE_PAID_URL,
          origin: FEE_ORIGIN,
          form: {
            pageIndex: String(page - 1),
            pageSize: String(limit),
            'conditions[0].name': 'xmbh',
            'conditions[0].value': projectText,
            'conditions[0].method': '=',
            'conditions[0].group': '0',
            'conditions[1].name': 'sfnd',
            'conditions[1].value': yearText,
            'conditions[1].method': '>=',
            'conditions[1].group': '0',
            'conditions[2].name': 'sfnd',
            'conditions[2].value': yearText,
            'conditions[2].method': '<=',
            'conditions[2].group': '0',
            'conditions[3].name': 'sfqjbh',
            'conditions[3].value': '',
            'conditions[3].method': '=',
            'conditions[3].group': '0',
            'conditions[4].name': 'cjsj',
            'conditions[4].value': '',
            'conditions[4].method': '>=',
            'conditions[4].group': '0',
            'conditions[5].name': 'cjsj',
            'conditions[5].value': '',
            'conditions[5].method': '<=',
            'conditions[5].group': '0',
            sortField: '',
            sortOrder: ''
          }
        });
      }
    );
  }

  const parsed = parsePaidRecords(payload);
  let records = parsed.records;
  let total = parsed.total;
  let totalAmount = parsed.totalAmount;

  if (useMock) {
    const codeFilter = projectCode ? String(projectCode).trim() : null;
    records = records.filter((record) => {
      if (year !== undefined && year !== null && Number(record.year) !== Number(year)) return false;
      if (codeFilter && String(record.projectCode ?? '') !== codeFilter) return false;
      return true;
    });
    total = records.length;
    totalAmount = sumMoney(records.map((record) => record.amount));
    const offset = (page - 1) * limit;
    records = records.slice(offset, offset + limit);
  }

  return {
    entryUrl: FEE_PAID_URL,
    page,
    limit,
    ...(year !== undefined && year !== null ? { year: Number(year) } : {}),
    ...(projectCode ? { projectCode } : {}),
    total,
    count: records.length,
    totalAmount,
    records,
    ...(raw ? { raw: sanitizePaidRecordsRaw(payload) } : {})
  };
}

export async function listFeeOrders({
  status,
  page = 1,
  limit = 20,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const useMock = isMockMode() && !fetchImpl;
  let payload;

  if (useMock) {
    payload = await readMockRoute('FEE POST /fee/sf/home/GetOrderRecord', {
      loginHint: FEE_LOGIN_HINT
    });
  } else {
    payload = await withServiceSession(
      {
        service: 'fee',
        host: 'cw.jnu.edu.cn',
        entryUrl: FEE_ENTRY_URL,
        paceKey: 'fee',
        loginHint: FEE_LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isFeeAuthExpiredJson,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        await ensureFeeSession(requestJson, FEE_ORDER_URL);
        return requestJson('POST', `${FEE_BASE_URL}/sf/home/GetOrderRecord`, {
          referer: FEE_ORDER_URL,
          origin: FEE_ORIGIN,
          form: {
            'qa.pageIndex': String(page - 1),
            'qa.pageSize': String(limit)
          }
        });
      }
    );
  }

  const parsed = parseOrderRecords(payload);
  const statusFilter = status ? String(status).trim().toLowerCase() : null;
  let orders = statusFilter
    ? parsed.orders.filter((order) => String(order.status ?? '').toLowerCase().includes(statusFilter))
    : parsed.orders;

  if (useMock) {
    const offset = (page - 1) * limit;
    const totalMatched = orders.length;
    orders = orders.slice(offset, offset + limit);
    return {
      entryUrl: FEE_ORDER_URL,
      page,
      limit,
      ...(status ? { status } : {}),
      total: statusFilter ? totalMatched : parsed.total,
      count: orders.length,
      orders,
      ...(raw ? { raw: payload } : {})
    };
  }

  return {
    entryUrl: FEE_ORDER_URL,
    page,
    limit,
    ...(status ? { status } : {}),
    total: statusFilter ? orders.length : parsed.total,
    count: orders.length,
    orders,
    ...(raw ? { raw: payload } : {})
  };
}
