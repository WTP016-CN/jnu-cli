/**
 * Strip HTML markup and decode common HTML entities into normalized plain text.
 */
export function stripHtml(html) {
  if (html === undefined || html === null) return null;
  const text = String(html)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>\s*<p[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? null : text;
}

/**
 * Parse JNU `wspjyyapp/modules/xspj/cxxspjwcqk.do` and `ggcsts.do` rows.
 */
export function parseJnuEvalStatus({ statsRow, noticeRow, term = null, termLabel = null } = {}) {
  const total = toNum(statsRow?.ZS);
  const completed = toNum(statsRow?.YPS);
  const pending = toNum(statsRow?.WPS);
  return {
    term,
    termLabel,
    total,
    completed,
    pending,
    allCompleted: pending === 0 && total !== null,
    processCount: toNum(statsRow?.GCXPJSL),
    studentCount: toNum(statsRow?.XSPJSL),
    notice: stripHtml(noticeRow?.WXTS)
  };
}

/**
 * Parse JNU `wspjyyapp/modules/xspj/cxdwpj.do` evaluation task rows.
 */
export function parseJnuEvalRows(rows, { batchMap = new Map() } = {}) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const batchId = trimOrNull(row.PCDM);
      const batch = batchId ? batchMap.get(batchId) : null;
      return {
        questionnaireId: trimOrNull(row.WJDM),
        batchId,
        batchName: trimOrNull(batch?.PCMC),
        title: trimOrNull(row.WJMC),
        courseCode: trimOrNull(row.KCH),
        courseName: trimOrNull(row.KCM),
        classSerial: trimOrNull(row.KXH),
        classId: trimOrNull(row.JXBID),
        teachers: splitTeachers(row.BPJS ?? row.BPR),
        startTime: trimOrNull(row.KSSJ),
        endTime: trimOrNull(row.JSSJ),
        open: row.SFKF === '1',
        published: row.SFFB === '1',
        evaluated: row.SFPG === '1',
        evalTypeCode: trimOrNull(row.PGLXDM),
        notice: stripHtml(row.WXTS ?? row.PCWXTS)
      };
    });
}

function splitTeachers(value) {
  const text = trimOrNull(value);
  if (!text) return [];
  return text.split(/[,，、]/).map((item) => item.trim()).filter(Boolean);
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
