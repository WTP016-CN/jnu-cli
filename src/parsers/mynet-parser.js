import { isJnuHost } from '../lib/cas.js';
import { upstreamChanged } from '../lib/errors.js';

const REDACTED_KEYS = new Set([
  'username',
  'roomNo',
  'building',
  'tel',
  'email',
  'idCardNum',
  'ip',
  'accountKey'
]);

export function validatePaymentUrl(rawUrl) {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    throw upstreamChanged('Campus network payment response did not include paymentUrl.');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw upstreamChanged(`Invalid campus network paymentUrl "${value}".`);
  }
  if (parsed.protocol !== 'https:' || !isJnuHost(parsed.hostname)) {
    throw upstreamChanged(`Payment URL must point to an https://*.jnu.edu.cn host (got ${parsed.origin}).`, {
      paymentUrl: value
    });
  }
  return parsed.href;
}

export function parseJnuTimestamp(raw) {
  const text = textOrNull(raw);
  if (!text) return Number.NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) {
    return Date.parse(`${text.replace(' ', 'T')}+08:00`);
  }
  return Date.parse(text);
}

export function parseMynetStatus(payload, networkTypePayload = null, { now = Date.now() } = {}) {
  if (Array.isArray(payload?.page?.list) || Array.isArray(payload?.serviceList)) {
    const list = Array.isArray(payload?.page?.list) ? payload.page.list : payload.serviceList;
    const internet = list.find((item) => item?.serviceType === 'internet') ?? list[0] ?? null;
    const netType = networkTypePayload?.networkType ?? null;
    const services = list.map((item) => ({
      serviceId: numberOrNull(item?.id),
      serviceType: textOrNull(item?.serviceType),
      planName: textOrNull(item?.networkTypeName),
      campus: textOrNull(item?.campus),
      startsAt: textOrNull(item?.fromDate),
      expiresAt: textOrNull(item?.toDate),
      canRenew: Boolean(item?.mynetHasRenewPrivileges)
    }));

    if (!internet) {
      return {
        serviceId: null,
        account: null,
        serviceType: null,
        networkTypeId: null,
        planName: null,
        campus: null,
        status: '未开通',
        startsAt: null,
        expiresAt: null,
        daysRemaining: null,
        canRenew: false,
        monthlyFee: null,
        yearFee: null,
        isSubsidized: Boolean(payload?.isSubidies || payload?.isSubidies2),
        services
      };
    }

    const expiresAt = textOrNull(internet.toDate);
    const expiryMs = parseJnuTimestamp(expiresAt);
    const daysRemaining = Number.isFinite(expiryMs)
      ? Math.ceil((expiryMs - now) / (24 * 60 * 60 * 1000))
      : null;
    const status = (daysRemaining !== null && daysRemaining <= 0)
      ? '已到期'
      : (internet.mynetHasPrivileges === true ? '正常' : '停用');

    return {
      serviceId: numberOrNull(internet.id),
      account: textOrNull(internet.serviceAccount ?? internet.jnuid),
      serviceType: textOrNull(internet.serviceType),
      networkTypeId: numberOrNull(internet.networkTypeId),
      planName: textOrNull(internet.networkTypeName ?? netType?.serviceName),
      campus: textOrNull(internet.campus ?? netType?.campus),
      status,
      startsAt: textOrNull(internet.fromDate),
      expiresAt,
      daysRemaining,
      canRenew: Boolean(internet.mynetHasRenewPrivileges),
      monthlyFee: numberOrNull(netType?.serviceMoney),
      yearFee: numberOrNull(netType?.yearFee),
      isSubsidized: Boolean(payload?.isSubidies || payload?.isSubidies2),
      services
    };
  }

  const obj = payload?.data ?? payload?.datas ?? payload ?? {};
  const expiresAt = textOrNull(obj.expiresAt ?? obj.expireDate ?? obj.dqDate ?? obj.overTime);
  let daysRemaining = numberOrNull(obj.daysRemaining ?? obj.remainingDays ?? obj.syts);
  if (daysRemaining === null && expiresAt) {
    const ms = parseJnuTimestamp(expiresAt);
    if (Number.isFinite(ms)) {
      daysRemaining = Math.ceil((ms - now) / (24 * 60 * 60 * 1000));
    }
  }
  return {
    account: textOrNull(obj.account ?? obj.userId ?? obj.username),
    planName: textOrNull(obj.planName ?? obj.packageName ?? obj.taocan),
    status: textOrNull(obj.status ?? obj.accountStatus ?? obj.zt),
    expiresAt,
    daysRemaining,
    balance: numberOrNull(obj.balance ?? obj.leftMoney ?? obj.ye)
  };
}

export function sanitizeMynetRaw(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMynetRaw(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (key === 'topImg') {
      out[key] = entryValue ? '<omitted>' : null;
      continue;
    }
    if (REDACTED_KEYS.has(key)) {
      out[key] = hasNonEmptyText(entryValue) ? '<redacted>' : entryValue;
      continue;
    }
    if (key === 'loginAccount' && typeof entryValue === 'string' && entryValue.includes('@')) {
      out[key] = '<redacted>';
      continue;
    }
    out[key] = sanitizeMynetRaw(entryValue);
  }
  return out;
}

export function parseMynetRenewQuote(payload) {
  if (!payload || typeof payload !== 'object' || payload.code !== 0 || !payload.serviceRecord || typeof payload.serviceRecord !== 'object') {
    throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renew response shape.');
  }
  const rec = payload.serviceRecord;
  return {
    serviceId: numberOrNull(rec.id),
    networkTypeId: numberOrNull(rec.networkTypeId),
    planName: textOrNull(rec.networkTypeName),
    campus: textOrNull(rec.campus),
    expiresAt: textOrNull(rec.toDate),
    months: numberOrNull(rec.serviceTime),
    amount: numberOrNull(rec.serviceMoney),
    memo: textOrNull(rec.memo)
  };
}

export function parseMynetRenewOrder(saveOrderPayload, quotePayload) {
  if (!saveOrderPayload || typeof saveOrderPayload !== 'object') {
    throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renewSaveOrder response shape.');
  }
  const quote = quotePayload ? parseMynetRenewQuote(quotePayload) : {};
  if (saveOrderPayload.code === 200) {
    return {
      ...quote,
      payway: 'alipay',
      paidImmediately: true,
      orderId: null,
      paymentUrl: null,
      payPlatform: null,
      message: textOrNull(saveOrderPayload.msg) ?? '操作成功'
    };
  }
  if (saveOrderPayload.code === 0) {
    const paymentUrl = validatePaymentUrl(saveOrderPayload.msg);
    const parsedUrl = new URL(paymentUrl);
    const orderId = textOrNull(
      parsedUrl.searchParams.get('pt_seq_id')
      ?? parsedUrl.searchParams.get('orderNo')
      ?? parsedUrl.searchParams.get('orderId')
    );
    return {
      ...quote,
      payway: 'alipay',
      paidImmediately: false,
      orderId,
      paymentUrl,
      payPlatform: parsedUrl.hostname
    };
  }
  throw upstreamChanged('Unexpected mynet.jnu.edu.cn servicerecord/renewSaveOrder response shape.');
}

export function parseMynetPayment(payload) {
  const obj = payload?.data ?? payload?.datas ?? payload ?? {};
  const paymentUrl = validatePaymentUrl(obj.paymentUrl ?? obj.payUrl ?? obj.redirectUrl ?? obj.qrContent);
  return {
    orderId: textOrNull(obj.orderId ?? obj.orderNo ?? obj.billNo),
    amount: numberOrNull(obj.amount ?? obj.fee ?? obj.payMoney),
    months: numberOrNull(obj.months ?? obj.durationMonths),
    merchantName: textOrNull(obj.merchantName),
    paymentUrl,
    payPlatform: textOrNull(obj.payPlatform ?? obj.platform) ?? new URL(paymentUrl).hostname
  };
}

function hasNonEmptyText(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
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
