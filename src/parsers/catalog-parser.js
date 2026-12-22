import { normalizeJnuScheduleText } from './location.js';

/**
 * Parse JNU `kcbcx/modules/qxkcb/qxfbkccx.do` rows into normalized catalog entries.
 */
export function parseJnuCatalogRows(rows, { term } = {}) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      classId: trimOrNull(row.JXBID),
      classSerial: trimOrNull(row.KXH),
      term: normalizeShortTerm(row.XNXQDM) ?? term ?? null,
      courseCode: trimOrNull(row.KCH),
      courseName: trimOrNull(row.KCM),
      credit: toNum(row.XF),
      totalHours: toNum(row.XS),
      lectureHours: toNum(row.SKXS),
      labHours: toNum(row.SYXS),
      departmentCode: trimOrNull(row.KKDWDM),
      department: trimOrNull(row.KKDWDM_DISPLAY ?? row.PKDWDM_DISPLAY),
      campusCode: trimOrNull(row.XXXQDM),
      campus: trimOrNull(row.XXXQDM_DISPLAY),
      teacher: trimOrNull(row.SKJS),
      classes: trimOrNull(row.SKBJ),
      scheduleText: normalizeJnuScheduleText(row.YPSJDD),
      capacity: toNum(row.KRL),
      enrolled: toNum(row.XKZRS),
      isGeneralElective: row.SFXGXK === '1' || row.SFXGXK === 1 || row.SFXGXK_DISPLAY === '是'
    }));
}

function trimOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeShortTerm(value) {
  const text = trimOrNull(value);
  if (!text) return null;
  const match = text.match(/^(\d{4})-\d{4}-([1-3])$/);
  return match ? `${match[1]}-${match[2]}` : text;
}
