import { upstreamChanged } from '../lib/errors.js';

const PERSON_PII_FIELDS = ['Code', 'Name', 'CodeAndName', 'CitizenId', 'Email', 'Mobile'];

export function parseFeeInfoList(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw upstreamChanged('Unexpected cw.jnu.edu.cn QueryFeeInfo response shape.');
  }

  const items = payload.data.map((row) => {
    const receivable = numberOrNull(row?.Receivable ?? row?.ShowReceivable ?? row?.Amount?.Amount);
    const paid = numberOrNull(row?.Paid);
    const unpaidAmount = numberOrNull(row?.ReceivableBalance);
    const isUnpaid = unpaidAmount !== null && unpaidAmount > 0;
    return {
      id: numberOrNull(row?.Id),
      key: textOrNull(row?.Key),
      year: numberOrNull(row?.Year),
      feeRange: textOrNull(row?.FeeRange?.Name),
      feeRangeCode: textOrNull(row?.FeeRange?.Code),
      projectCode: textOrNull(row?.ChargeProject?.Code),
      feeName: textOrNull(row?.ChargeProject?.Name),
      currency: textOrNull(row?.Amount?.Currency?.Code) ?? 'CNY',
      receivable,
      nowReceivable: numberOrNull(row?.NowReceivable),
      paid,
      unpaidAmount,
      amount: isUnpaid ? unpaidAmount : receivable,
      reduce: numberOrNull(row?.Reduce),
      delay: numberOrNull(row?.Delay),
      loan: numberOrNull(row?.Loan),
      overdue: numberOrNull(row?.Overdue),
      locked: Boolean(row?.IsLocked),
      status: isUnpaid ? '未交费' : '已交清',
      remark: textOrNull(row?.Remark)
    };
  });

  return {
    total: numberOrNull(payload.total) ?? items.length,
    totalReceivable: sumMoney(items.map((item) => item.receivable)),
    totalPaid: sumMoney(items.map((item) => item.paid)),
    totalUnpaid: sumMoney(items.map((item) => item.unpaidAmount)),
    items
  };
}

export function sanitizeFeeInfoRaw(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const cloned = structuredClone(payload);
  if (Array.isArray(cloned.data)) {
    for (const row of cloned.data) {
      if (row?.Person && typeof row.Person === 'object') {
        for (const field of PERSON_PII_FIELDS) {
          if (hasNonEmptyText(row.Person[field])) {
            row.Person[field] = '<redacted>';
          }
        }
      }
    }
  }
  return cloned;
}

export function parsePaidRecords(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw upstreamChanged('Unexpected cw.jnu.edu.cn QueryPaidRecords response shape.');
  }

  const records = payload.data.map((row) => ({
    year: numberOrNull(row?.sfnd),
    feeRange: textOrNull(row?.sfqjmc),
    feeRangeCode: textOrNull(row?.sfqjbh),
    projectCode: textOrNull(row?.xmbh),
    feeName: textOrNull(row?.xmmc),
    amount: numberOrNull(row?.je),
    receivableAmount: numberOrNull(row?.yysje),
    paymentMethod: textOrNull(row?.sffsmc),
    paidDate: textOrNull(row?.cjsj),
    receiptNo: textOrNull(row?.dzpjh ?? row?.pjh),
    receiptBatch: textOrNull(row?.dzpjpch),
    receiptCheckCode: textOrNull(row?.dzjym),
    businessNo: textOrNull(row?.ywdh)
  }));

  return {
    total: numberOrNull(payload.total) ?? records.length,
    totalAmount: sumMoney(records.map((record) => record.amount)),
    records
  };
}

export function sanitizePaidRecordsRaw(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const cloned = structuredClone(payload);
  if (Array.isArray(cloned.data)) {
    for (const row of cloned.data) {
      if (row && typeof row === 'object') {
        if (hasNonEmptyText(row.rybh)) row.rybh = '<redacted>';
        if (hasNonEmptyText(row.rymc)) row.rymc = '<redacted>';
      }
    }
  }
  return cloned;
}

export function parseOrderRecords(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw upstreamChanged('Unexpected cw.jnu.edu.cn GetOrderRecord response shape.');
  }

  const orders = payload.data.map((row) => ({
    orderNo: textOrNull(row?.OrderNo),
    createdAt: textOrNull(row?.CreateDate),
    amount: numberOrNull(row?.Amount),
    paidAmount: numberOrNull(row?.PayAmount),
    paymentMethod: textOrNull(row?.ChargeType?.Name),
    paymentMethodCode: textOrNull(row?.ChargeType?.Code),
    status: textOrNull(row?.OrderStatus),
    details: (Array.isArray(row?.OrderDetailList) ? row.OrderDetailList : []).map((detail) => ({
      id: numberOrNull(detail?.ID),
      year: numberOrNull(detail?.Year),
      feeRange: textOrNull(detail?.FeeRange?.Name),
      projectCode: textOrNull(detail?.Project?.Code),
      feeName: textOrNull(detail?.Project?.Name),
      amount: numberOrNull(detail?.Amount),
      paidAmount: numberOrNull(detail?.PayAmount),
      mandatory: Boolean(detail?.IsHaveToCharge)
    }))
  }));

  return {
    total: numberOrNull(payload.total) ?? orders.length,
    orders
  };
}

export function sumMoney(values) {
  const sum = values.reduce((acc, val) => (typeof val === 'number' && Number.isFinite(val) ? acc + val : acc), 0);
  return Math.round(sum * 100) / 100;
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
