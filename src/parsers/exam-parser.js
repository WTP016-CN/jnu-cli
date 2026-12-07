export const EXAM_WEEK_TYPES = ['期末考试', '期中考试', '补考', '缓考', '缓补考'];

const WEEKDAY_CHAR = {
  '一': 1,
  '二': 2,
  '三': 3,
  '四': 4,
  '五': 5,
  '六': 6,
  '日': 7,
  '天': 7
};

export function normalizeExamWeek(week) {
  if (!week || typeof week !== 'object') return null;
  return {
    examWeekId: trimOrNull(week.examWeekId ?? week.KSDM),
    examWeekName: trimOrNull(week.examWeekName ?? week.weekName ?? week.KSMC),
    startDate: trimOrNull(week.startDate),
    endDate: trimOrNull(week.endDate),
    applyRange: trimOrNull(week.applyRange),
    ...(typeof week.examCount === 'number' ? { examCount: week.examCount } : {})
  };
}

export function matchExamWeekType(week, type) {
  if (!type) return true;
  const name = String(week?.examWeekName ?? week?.weekName ?? week?.examStage ?? week?.KSMC ?? '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const needle = String(type).replace(/\s+/g, '').toLowerCase();
  if (needle === '缓补考') return name.includes('缓补考') || name.includes('缓考') || name.includes('补考');
  if (needle === '10-17周结课考') return name.includes('10-17周结课考') || (name.includes('10-17周') && name.includes('结课'));
  if (needle === '18-19周期末考') return name.includes('18-19周期末考') || (name.includes('18-19周') && name.includes('期末'));
  return name.includes(needle);
}

/**
 * Extract unique exam batches/weeks from JNU `cxxsksap.do` rows.
 */
export function extractJnuExamWeeks(rows) {
  if (!Array.isArray(rows)) return [];
  const batches = new Map();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const examWeekId = trimOrNull(row.KSDM);
    const examWeekName = trimOrNull(row.KSMC);
    if (!examWeekId && !examWeekName) continue;

    const key = examWeekId ?? examWeekName;
    let batch = batches.get(key);
    if (!batch) {
      batch = {
        examWeekId,
        examWeekName,
        startDate: null,
        endDate: null,
        applyRange: null,
        examCount: 0
      };
      batches.set(key, batch);
    }

    batch.examCount += 1;
    const dateValue = extractExamDate(row);
    if (dateValue && /^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
      if (!batch.startDate || dateValue < batch.startDate) batch.startDate = dateValue;
      if (!batch.endDate || dateValue > batch.endDate) batch.endDate = dateValue;
    }
  }

  return [...batches.values()].sort(
    (a, b) => String(a.startDate ?? '').localeCompare(String(b.startDate ?? ''))
      || String(a.examWeekName ?? '').localeCompare(String(b.examWeekName ?? ''), 'zh-CN')
  );
}

/**
 * Parse JNU `WdksapController/cxxsksap.do` rows into normalized exam entries.
 * Personal identifiers (`XH`, `XSBH`) are intentionally omitted from output.
 */
export function parseJnuExamRows(rows, { term } = {}) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const examWeekId = trimOrNull(row.KSDM);
      const examWeekName = trimOrNull(row.KSMC);
      const examDate = extractExamDate(row);
      const examTimeText = trimOrNull(row.KSSJMS);
      const { examTime, durationMinutes } = parseExamTimeRange(examTimeText);

      return {
        term: normalizeShortTerm(row.XNXQDM) ?? term ?? null,
        examWeekId,
        examWeekName,
        courseName: trimOrNull(row.KCM),
        courseCode: trimOrNull(row.KCH),
        teacher: trimOrNull(row.ZJJSXM),
        examDate,
        examTime,
        examTimeText,
        durationMinutes,
        location: trimOrNull(row.JASMC),
        seatNumber: trimOrNull(row.ZWH),
        seatPosition: trimOrNull(row.JASZB),
        examStage: trimOrNull(row.KSFSJDMC) ?? extractExamStage(examWeekName),
        examMode: trimOrNull(row.KSFSDM_DISPLAY ?? row.KSFS),
        weekday: deriveWeekday(examDate, examTimeText),
        notes: trimOrNull(row.BZ) ?? trimOrNull(row.TSYYDM_DISPLAY)
      };
    })
    .sort((a, b) => String(a.examDate ?? '').localeCompare(String(b.examDate ?? ''))
      || String(a.examTime ?? '').localeCompare(String(b.examTime ?? ''))
      || String(a.courseName ?? '').localeCompare(String(b.courseName ?? ''), 'zh-CN'));
}

/**
 * Parse exam rows: supports JNU `cxxsksap.do` flat rows as well as legacy grid cells.
 */
export function parseExamRows(rows, options = {}) {
  if (!Array.isArray(rows)) return [];
  const isLegacyGrid = rows.some(
    (row) => row && typeof row === 'object' && row.timetable && typeof row.timetable === 'object'
  );
  return isLegacyGrid ? parseLegacyExamGridRows(rows, options) : parseJnuExamRows(rows, options);
}

function parseLegacyExamGridRows(rows, { term, examWeek } = {}) {
  const entries = [];
  rows.forEach((row, rowIndex) => {
    const grid = row?.timetable;
    if (!grid || typeof grid !== 'object') return;
    const sectionLabel = String(row.dataNumber ?? rowIndex + 1);
    for (const [weekdayKey, cells] of Object.entries(grid)) {
      if (!Array.isArray(cells)) continue;
      const weekday = Number(weekdayKey);
      for (const cell of cells) {
        if (!cell || typeof cell !== 'object' || cell.emptyFlag) continue;
        const duration = Number(cell.duration);
        const dateValue = cell.examDate ?? null;
        const parsedDay = isoWeekdayFromDate(dateValue);
        entries.push({
          term: term ?? null,
          examWeekId: examWeek?.examWeekId ?? null,
          examWeekName: examWeek?.examWeekName ?? null,
          courseName: cell.examSubjectName ?? cell.courseName ?? null,
          examDate: dateValue,
          examTime: cell.durationTime ?? cell.startTime ?? null,
          durationMinutes: Number.isFinite(duration) && cell.duration !== '' ? duration : null,
          location: cell.classroomNumber ?? null,
          examStage: cell.examStage ?? null,
          examMode: cell.examMode ?? null,
          weekday: weekday >= 1 && weekday <= 7 ? weekday : parsedDay,
          sectionLabel
        });
      }
    }
  });
  return entries.sort((a, b) => String(a.examDate ?? '').localeCompare(String(b.examDate ?? ''))
    || String(a.examTime ?? '').localeCompare(String(b.examTime ?? ''))
    || String(a.courseName ?? '').localeCompare(String(b.courseName ?? ''), 'zh-CN'));
}

function trimOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function normalizeShortTerm(value) {
  const text = trimOrNull(value);
  if (!text) return null;
  const match = text.match(/^(\d{4})-\d{4}-([1-3])$/);
  return match ? `${match[1]}-${match[2]}` : text;
}

function extractExamDate(row) {
  const fromKsrq = trimOrNull(row?.KSRQ);
  if (fromKsrq) {
    const matched = fromKsrq.match(/(\d{4}-\d{2}-\d{2})/);
    if (matched) return matched[1];
  }
  const fromTimeText = trimOrNull(row?.KSSJMS);
  if (fromTimeText) {
    const matched = fromTimeText.match(/(\d{4}-\d{2}-\d{2})/);
    if (matched) return matched[1];
  }
  return null;
}

function parseExamTimeRange(examTimeText) {
  if (!examTimeText) return { examTime: null, durationMinutes: null };
  const match = examTimeText.match(/(\d{1,2}):(\d{2})\s*[-~至]\s*(\d{1,2}):(\d{2})/);
  if (!match) return { examTime: examTimeText, durationMinutes: null };

  const startHour = Number(match[1]);
  const startMin = Number(match[2]);
  const endHour = Number(match[3]);
  const endMin = Number(match[4]);
  const startTotal = startHour * 60 + startMin;
  const endTotal = endHour * 60 + endMin;

  return {
    examTime: `${match[1].padStart(2, '0')}:${match[2]}-${match[3].padStart(2, '0')}:${match[4]}`,
    durationMinutes: endTotal > startTotal ? endTotal - startTotal : null
  };
}

function extractExamStage(examWeekName) {
  if (!examWeekName) return null;
  const stripped = examWeekName
    .replace(/^(?:\([^)]*\))?\s*\d{4}-\d{4}学年\s*第?\d+学期\s*/, '')
    .trim();
  return stripped || examWeekName;
}

function isoWeekdayFromDate(dateValue) {
  if (!dateValue || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return null;
  const [y, m, d] = dateValue.split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return day === 0 ? 7 : day;
}

function deriveWeekday(examDate, examTimeText) {
  const fromDate = isoWeekdayFromDate(examDate);
  if (fromDate !== null) return fromDate;
  const charMatch = String(examTimeText ?? '').match(/星期([一二三四五六日天])/);
  return charMatch ? (WEEKDAY_CHAR[charMatch[1]] ?? null) : null;
}

/**
 * Parse JNU `hksq/modules/hksq/cxcs.do` deferred-exam window configuration row.
 */
export function parseJnuDeferredConfig(row) {
  if (!row || typeof row !== 'object') {
    return {
      enabled: false,
      configuredTerm: null,
      upstreamTerm: null,
      startTime: null,
      endTime: null,
      notice: null
    };
  }
  return {
    enabled: row.SFQY === '1' || row.SFQY === 1,
    configuredTerm: normalizeShortTerm(row.CSSM),
    upstreamTerm: trimOrNull(row.CSSM),
    startTime: trimOrNull(row.CSZA),
    endTime: trimOrNull(row.CSZB),
    notice: trimOrNull(row.CSZC)
  };
}

/**
 * Parse JNU `hksq/modules/hksq/hksqcx.do` deferred-exam applications.
 * Personal identifiers (`XH`, `XM`, `CZIP`) are omitted from normalized output.
 */
export function parseJnuDeferredExamRows(rows, { term } = {}) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      id: trimOrNull(row.WID),
      term: normalizeShortTerm(row.XNXQDM) ?? term ?? null,
      classId: trimOrNull(row.JXBID),
      courseCode: trimOrNull(row.KCH),
      courseName: trimOrNull(row.KCM),
      classSerial: trimOrNull(row.KXH),
      credit: toNum(row.XF),
      teacher: trimOrNull(row.SKJS),
      department: trimOrNull(row.KKDWDM_DISPLAY ?? row.KKDWDM),
      examTimeText: trimOrNull(row.KSSJMS),
      location: trimOrNull(row.KSDD),
      reasonType: trimOrNull(row.HKYY_DISPLAY ?? row.HKYY),
      reason: trimOrNull(row.SQYY),
      officialLeave: row.SFYGHK === '1' || row.SFYGHK === 1 || row.SFYGHK_DISPLAY === '是',
      status: trimOrNull(row.SQZTDM_DISPLAY ?? row.SQZTDM),
      approved: row.SFSHTG === '1' ? true : (row.SFSHTG === '0' ? false : null),
      reviewComment: trimOrNull(row.SHYJ),
      submittedAt: trimOrNull(row.CZSJ)
    }));
}

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}
