import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { CliError, invalidArgument, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import { encodeQrMatrix, renderQrSvg, renderQrTerminal } from '../lib/qrcode.js';
import { enforceActionCooldown } from '../lib/rate-limit.js';
import {
  parseMynetRenewOrder,
  parseMynetRenewQuote,
  parseMynetStatus,
  sanitizeMynetRaw
} from '../parsers/mynet-parser.js';

export const MYNET_URL = 'https://mynet.jnu.edu.cn';
export const MYNET_LOGIN_URL = `${MYNET_URL}/app/login`;
export const MYNET_SYS_LOGIN_PATH = '/app/sys/login';
export const MYNET_SERVICERECORD_REFERER = `${MYNET_URL}/app/modules/customer/servicerecord.html`;
export const MYNET_RENEW_PATH = '/app/customer/servicerecord/renew';
export const MYNET_RENEW_SAVE_ORDER_PATH = '/app/customer/servicerecord/renewSaveOrder';

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if mynet.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service mynet`).';

function isMynetAuthExpiredJson(payload) {
  if (!payload || typeof payload !== 'object' || payload.code === 0) return false;
  const msg = String(payload.msg ?? '');
  return payload.code === 401 || /登录|认证|login|unauth/i.test(msg);
}

async function completeMynetShiroLogin({ requestJson, exchange, viaBrowser }) {
  if (viaBrowser === true) return;
  let pathname = '';
  try {
    pathname = new URL(exchange?.finalUrl ?? '').pathname;
  } catch {
    pathname = '';
  }
  if (!pathname.replace(/\/+$/, '').endsWith('/app/login')) return;
  const res = await requestJson('POST', MYNET_SYS_LOGIN_PATH, {
    referer: MYNET_LOGIN_URL,
    origin: MYNET_URL,
    retryOnCas: false,
    form: {
      username: '',
      password: '',
      captcha: ''
    }
  });
  if (!res || res.code !== 0) {
    throw new CliError('LOGIN_REQUIRED', 'mynet.jnu.edu.cn session initialization failed after CAS redirect.', {
      hint: LOGIN_HINT,
      details: { code: res?.code ?? null }
    });
  }
}

function checkMynetEnvelope(payload, endpoint) {
  if (!payload || typeof payload !== 'object') {
    throw upstreamChanged(`Unexpected response from ${endpoint}.`);
  }
  if (payload.code !== 0) {
    const msg = String(payload.msg ?? '');
    if (isMynetAuthExpiredJson(payload)) {
      throw new CliError('LOGIN_REQUIRED', msg || 'mynet.jnu.edu.cn login required.', {
        hint: LOGIN_HINT
      });
    }
    throw new CliError('UPSTREAM_ERROR', `mynet.jnu.edu.cn ${endpoint} returned code ${payload.code}: ${msg || 'error'}.`, {
      details: { endpoint, code: payload.code }
    });
  }
}

function findInternetRecord(listPayload) {
  const list = Array.isArray(listPayload?.page?.list) ? listPayload.page.list : [];
  return list.find((item) => item?.serviceType === 'internet') ?? list[0] ?? null;
}

export async function getMynetStatus({ raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  let listPayload;
  let netTypePayload = null;

  if (isMockMode() && !fetchImpl) {
    listPayload = await readMockRoute('MYNET GET /app/customer/servicerecord/list', { loginHint: LOGIN_HINT });
    const internet = findInternetRecord(listPayload);
    if (Number.isFinite(Number(internet?.networkTypeId))) {
      netTypePayload = await readMockRoute(
        `MYNET GET /app/customer/networktype/info/${internet.networkTypeId}`,
        { loginHint: LOGIN_HINT }
      ).catch(() => null);
    }
  } else {
    ({ listPayload, netTypePayload } = await withServiceSession(
      {
        service: 'mynet',
        host: 'mynet.jnu.edu.cn',
        entryUrl: MYNET_URL,
        paceKey: 'mynet',
        loginHint: LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isMynetAuthExpiredJson,
        afterCasExchange: completeMynetShiroLogin,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        const ts = Date.now();
        const listRes = await requestJson(
          'GET',
          `/app/customer/servicerecord/list?_search=false&nd=${ts}&limit=30&page=1&sidx=&order=asc&_=${ts}`,
          { referer: MYNET_SERVICERECORD_REFERER, origin: MYNET_URL }
        );
        checkMynetEnvelope(listRes, '/app/customer/servicerecord/list');
        const internet = findInternetRecord(listRes);
        let typeRes = null;
        if (internet && internet.networkTypeId !== null && internet.networkTypeId !== undefined) {
          const typeId = Number(internet.networkTypeId);
          if (Number.isFinite(typeId)) {
            typeRes = await requestJson('GET', `/app/customer/networktype/info/${typeId}?_=${Date.now()}`, {
              referer: MYNET_SERVICERECORD_REFERER,
              origin: MYNET_URL
            });
            checkMynetEnvelope(typeRes, `/app/customer/networktype/info/${typeId}`);
          }
        }
        return { listPayload: listRes, netTypePayload: typeRes };
      }
    ));
  }

  const parsed = parseMynetStatus(listPayload, netTypePayload);
  const rawPayload = {
    serviceRecordList: listPayload,
    ...(netTypePayload ? { networkType: netTypePayload } : {})
  };
  return {
    entryUrl: MYNET_URL,
    ...parsed,
    ...(raw ? { raw: sanitizeMynetRaw(rawPayload) } : {})
  };
}

async function requestRenewQuote(requestJson, duration) {
  const ts = Date.now();
  const listRes = await requestJson(
    'GET',
    `/app/customer/servicerecord/list?_search=false&nd=${ts}&limit=30&page=1&sidx=&order=asc&_=${ts}`,
    { referer: MYNET_SERVICERECORD_REFERER, origin: MYNET_URL }
  );
  checkMynetEnvelope(listRes, '/app/customer/servicerecord/list');
  const internet = findInternetRecord(listRes);
  if (!internet || internet.mynetHasRenewPrivileges === false) {
    throw new CliError('UPSTREAM_ERROR', 'No renewable campus network service record was found for this account.');
  }
  const renewRes = await requestJson('POST', MYNET_RENEW_PATH, {
    referer: MYNET_SERVICERECORD_REFERER,
    origin: MYNET_URL,
    body: {
      ...internet,
      serviceTime: duration
    }
  });
  checkMynetEnvelope(renewRes, MYNET_RENEW_PATH);
  if (!renewRes.serviceRecord || typeof renewRes.serviceRecord !== 'object') {
    throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renew response shape.');
  }
  return renewRes;
}

export async function createMynetPayment({
  months,
  amount,
  quote = false,
  qrOut,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  if (amount !== undefined) {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw invalidArgument('--amount must be a positive number.');
    }
    if (!isMockMode() || Boolean(fetchImpl)) {
      throw invalidArgument(
        '--amount is not supported by mynet.jnu.edu.cn; renewal fee is calculated server-side from --months. Use --months <N> (and optionally --quote).'
      );
    }
  }

  const duration = months ?? 1;
  if (!Number.isInteger(duration) || duration < 1 || duration > 48) {
    throw invalidArgument('--months must be an integer between 1 and 48.');
  }

  if (quote) {
    let quotePayload;
    if (isMockMode() && !fetchImpl) {
      quotePayload = await readMockRoute(`MYNET POST ${MYNET_RENEW_PATH}`, { loginHint: LOGIN_HINT });
      checkMynetEnvelope(quotePayload, MYNET_RENEW_PATH);
    } else {
      quotePayload = await withServiceSession(
        {
          service: 'mynet',
          host: 'mynet.jnu.edu.cn',
          entryUrl: MYNET_URL,
          paceKey: 'mynet',
          loginHint: LOGIN_HINT,
          emptyBodyMeansAuthExpired: true,
          isAuthExpiredJson: isMynetAuthExpiredJson,
          afterCasExchange: completeMynetShiroLogin,
          state,
          fetchImpl,
          browserSsoImpl,
          persist
        },
        ({ requestJson }) => requestRenewQuote(requestJson, duration)
      );
    }

    const parsedQuote = parseMynetRenewQuote(quotePayload);
    return {
      entryUrl: MYNET_URL,
      quoteOnly: true,
      ...parsedQuote,
      ...(raw ? { raw: sanitizeMynetRaw(quotePayload) } : {})
    };
  }

  let quotePayload;
  let saveOrderPayload;

  if (isMockMode() && !fetchImpl) {
    quotePayload = await readMockRoute(`MYNET POST ${MYNET_RENEW_PATH}`, { loginHint: LOGIN_HINT });
    checkMynetEnvelope(quotePayload, MYNET_RENEW_PATH);
    await enforceActionCooldown('mynet.pay', 3000);
    saveOrderPayload = await readMockRoute(`MYNET POST ${MYNET_RENEW_SAVE_ORDER_PATH}`, { loginHint: LOGIN_HINT });
    if (!saveOrderPayload || typeof saveOrderPayload !== 'object') {
      throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renewSaveOrder response shape.');
    }
    if (saveOrderPayload.code !== 0 && saveOrderPayload.code !== 200) {
      checkMynetEnvelope(saveOrderPayload, MYNET_RENEW_SAVE_ORDER_PATH);
    }
  } else {
    ({ quotePayload, saveOrderPayload } = await withServiceSession(
      {
        service: 'mynet',
        host: 'mynet.jnu.edu.cn',
        entryUrl: MYNET_URL,
        paceKey: 'mynet',
        loginHint: LOGIN_HINT,
        emptyBodyMeansAuthExpired: true,
        isAuthExpiredJson: isMynetAuthExpiredJson,
        afterCasExchange: completeMynetShiroLogin,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestJson }) => {
        const renewRes = await requestRenewQuote(requestJson, duration);
        await enforceActionCooldown('mynet.pay', 3000);
        const saveRes = await requestJson('POST', MYNET_RENEW_SAVE_ORDER_PATH, {
          referer: MYNET_SERVICERECORD_REFERER,
          origin: MYNET_URL,
          body: {
            ...renewRes.serviceRecord,
            payway: 'alipay'
          }
        });
        if (!saveRes || typeof saveRes !== 'object') {
          throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renewSaveOrder response shape.');
        }
        if (saveRes.code !== 0 && saveRes.code !== 200) {
          checkMynetEnvelope(saveRes, MYNET_RENEW_SAVE_ORDER_PATH);
        }
        return { quotePayload: renewRes, saveOrderPayload: saveRes };
      }
    ));
  }

  const order = parseMynetRenewOrder(saveOrderPayload, quotePayload);
  const rawEnvelope = raw
    ? { raw: sanitizeMynetRaw({ renew: quotePayload, renewSaveOrder: saveOrderPayload }) }
    : {};

  if (order.paidImmediately) {
    return {
      entryUrl: MYNET_URL,
      quoteOnly: false,
      ...order,
      qr: null,
      ...rawEnvelope
    };
  }

  const matrix = encodeQrMatrix(order.paymentUrl);
  const terminal = renderQrTerminal(matrix);

  let svgPath = null;
  if (qrOut) {
    await mkdir(dirname(qrOut), { recursive: true });
    await writeFile(qrOut, renderQrSvg(matrix), 'utf8');
    svgPath = qrOut;
  }

  return {
    entryUrl: MYNET_URL,
    quoteOnly: false,
    ...order,
    qr: {
      version: matrix.version,
      size: matrix.size,
      terminal,
      ...(svgPath ? { svgPath } : {})
    },
    ...rawEnvelope
  };
}
