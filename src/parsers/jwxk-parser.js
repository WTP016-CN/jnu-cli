import { normalizeJnuScheduleText } from './location.js';

export function parseJwxkRounds(payload) {
  const rows = extractArray(payload);
  return rows.map((row) => ({
    roundId: textOrNull(row?.roundId ?? row?.id ?? row?.lcId ?? row?.XKLCDM),
    roundName: textOrNull(row?.roundName ?? row?.name ?? row?.mc ?? row?.XKLCMC),
    term: textOrNull(row?.term ?? row?.xnxq ?? row?.XNXQDM),
    startTime: textOrNull(row?.startTime ?? row?.kssj ?? row?.KSSJ),
    endTime: textOrNull(row?.endTime ?? row?.jssj ?? row?.JSSJ),
    active: Boolean(row?.active ?? row?.isCurrent ?? row?.sfkq === '1'),
    selectable: row?.selectable !== undefined ? Boolean(row.selectable) : Boolean(row?.sfkx ?? row?.active ?? true)
  }));
}

export function parseJwxkCourses(payload) {
  const rows = extractArray(payload);
  return rows.map((row) => {
    const capacity = numberOrNull(row?.capacity ?? row?.jxbrl ?? row?.KRL);
    const enrolled = numberOrNull(row?.enrolled ?? row?.yxzrs ?? row?.YXRS);
    const remaining = numberOrNull(row?.remaining ?? row?.syrs ?? row?.SYRS)
      ?? (capacity !== null && enrolled !== null ? Math.max(0, capacity - enrolled) : null);
    return {
      courseCode: textOrNull(row?.courseCode ?? row?.kch ?? row?.KCH),
      courseName: textOrNull(row?.courseName ?? row?.kcm ?? row?.KCM),
      classNo: textOrNull(row?.classNo ?? row?.kxh ?? row?.jxbh ?? row?.KXH),
      teacher: textOrNull(row?.teacher ?? row?.skjs ?? row?.SKJS),
      credits: numberOrNull(row?.credits ?? row?.xf ?? row?.XF),
      schedule: normalizeJnuScheduleText(row?.schedule ?? row?.sksjdd ?? row?.PKSJDD),
      campus: textOrNull(row?.campus ?? row?.xqmc ?? row?.XQMC),
      category: textOrNull(row?.category ?? row?.kclb ?? row?.KCLB),
      capacity,
      enrolled,
      remaining,
      selected: Boolean(row?.selected ?? row?.sfxz === '1')
    };
  });
}

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.datas)) return payload.datas;
  return [];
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
