import {
  DEFAULT_CAMPUS_SCHEDULE_KEY,
  JNU_CAMPUS_SCHEDULES,
  getCampusSectionTimes,
  resolveSectionTimeRange
} from './section-times.js';

const DEFAULT_SECTION_TIMES = JNU_CAMPUS_SCHEDULES[DEFAULT_CAMPUS_SCHEDULE_KEY].sections;

const SHANGHAI_VTIMEZONE_LINES = Object.freeze([
  'BEGIN:VTIMEZONE',
  'TZID:Asia/Shanghai',
  'BEGIN:STANDARD',
  'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0800',
  'TZOFFSETTO:+0800',
  'TZNAME:CST',
  'END:STANDARD',
  'END:VTIMEZONE'
]);

export function normalizeSectionTimes(rows, { campus } = {}) {
  const map = { ...(getCampusSectionTimes(campus, { fallback: true }) ?? DEFAULT_SECTION_TIMES) };
  if (Array.isArray(rows)) {
    for (const row of rows) {
      const num = Number(row?.sectionNumber);
      if (Number.isInteger(num) && row?.startTime && row?.endTime) {
        map[num] = { startTime: String(row.startTime).trim(), endTime: String(row.endTime).trim() };
      }
    }
  }
  return map;
}

/**
 * Build an RFC 5545 iCalendar (.ics) string in Asia/Shanghai local time from
 * normalized course entries (each with date YYYY-MM-DD, startSection, endSection).
 * Uses each entry's JNU campus bell schedule by default, or an explicit `campus`
 * / `sectionTimes` override when provided.
 */
export function buildCourseIcs(entries, { sectionTimes, campus, calendarName = 'JNU 课表', alarmMinutes } = {}) {
  const stamp = formatUtcTimestamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//jnu-cli//JNU JWXT Timetable//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcs(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    ...SHANGHAI_VTIMEZONE_LINES
  ];

  const validAlarm = Number.isInteger(alarmMinutes) && alarmMinutes > 0 ? alarmMinutes : null;
  const seenUids = new Map();
  const skipped = [];
  let eventCount = 0;

  for (const entry of entries ?? []) {
    if (!entry || typeof entry !== 'object') continue;
    if (!isValidIsoDate(entry.date)) {
      skipped.push({
        courseName: entry.courseName ?? null,
        courseCode: entry.courseCode ?? null,
        date: entry.date ?? null,
        reason: entry.date ? 'invalid-date' : 'missing-date'
      });
      continue;
    }

    const timeRange = sectionTimes
      ? resolveSectionTimeRange(entry.startSection, entry.endSection, { sectionTimes })
      : (campus
          ? resolveSectionTimeRange(entry.startSection, entry.endSection, { campus })
          : resolveSectionTimeRange(entry.startSection, entry.endSection, {
              campus: entry.campus,
              location: entry.location,
              fallback: true
            }));

    if (!timeRange) {
      skipped.push({
        courseName: entry.courseName ?? null,
        courseCode: entry.courseCode ?? null,
        date: entry.date,
        sections: entry.sections ?? `${entry.startSection ?? ''}-${entry.endSection ?? ''}`,
        campus: campus ?? entry.campus ?? null,
        reason: 'unsupported-section'
      });
      continue;
    }

    const dtStart = toLocalDateTime(entry.date, timeRange.startTime);
    const dtEnd = toLocalDateTime(entry.date, timeRange.endTime);
    const baseUid = `${sanitizeUidPart(entry.term ?? 'term')}-w${entry.week ?? 0}-d${entry.weekday ?? 0}-${entry.startSection}-${entry.endSection}-${hashUid(`${entry.courseName ?? ''}|${entry.classCode ?? ''}|${entry.location ?? ''}`)}`;
    const dupCount = seenUids.get(baseUid) ?? 0;
    seenUids.set(baseUid, dupCount + 1);
    const uid = `${dupCount === 0 ? baseUid : `${baseUid}-${dupCount + 1}`}@jnu-cli`;

    const descParts = [
      entry.teacher ? `教师: ${entry.teacher}` : null,
      entry.sections ? `节次: 第${entry.sections}节` : null,
      entry.week ? `周次: 第${entry.week}周` : null,
      entry.campus ? `校区: ${entry.campus}` : null,
      entry.classCode ? `教学班: ${entry.classCode}` : null,
      entry.notes ? `备注: ${entry.notes}` : null
    ].filter(Boolean);

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Asia/Shanghai:${dtStart}`,
      `DTEND;TZID=Asia/Shanghai:${dtEnd}`,
      `SUMMARY:${escapeIcs(entry.courseName)}`,
      ...(entry.location ? [`LOCATION:${escapeIcs(entry.location)}`] : []),
      ...(descParts.length ? [`DESCRIPTION:${escapeIcs(descParts.join('\n'))}`] : []),
      ...(validAlarm
        ? [
            'BEGIN:VALARM',
            'ACTION:DISPLAY',
            `DESCRIPTION:${escapeIcs(`上课提醒: ${entry.courseName || entry.courseCode || '课程'}`)}`,
            `TRIGGER:-PT${validAlarm}M`,
            'END:VALARM'
          ]
        : []),
      'END:VEVENT'
    );
    eventCount += 1;
  }

  lines.push('END:VCALENDAR');
  return { ics: `${lines.join('\r\n')}\r\n`, eventCount, skipped };
}

/**
 * Build an RFC 5545 iCalendar (.ics) string in Asia/Shanghai local time from
 * normalized exam entries (each with examDate YYYY-MM-DD and optional examTime HH:MM-HH:MM).
 */
export function buildExamIcs(entries, { calendarName = 'JNU 考试安排', alarmMinutes } = {}) {
  const stamp = formatUtcTimestamp(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//jnu-cli//JNU JWXT Exams//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcs(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Shanghai',
    ...SHANGHAI_VTIMEZONE_LINES
  ];

  const validAlarm = Number.isInteger(alarmMinutes) && alarmMinutes > 0 ? alarmMinutes : null;
  const seenUids = new Map();
  const skipped = [];
  let eventCount = 0;

  for (const entry of entries ?? []) {
    if (!entry || typeof entry !== 'object') continue;
    if (!isValidIsoDate(entry.examDate)) {
      skipped.push({
        courseName: entry.courseName ?? null,
        courseCode: entry.courseCode ?? null,
        reason: entry.examDate ? 'invalid-exam-date' : 'missing-exam-date'
      });
      continue;
    }

    const timeText = entry.examTime ?? entry.examTimeText ?? null;
    const parsedTime = parseClockRange(timeText);
    if (parsedTime.status === 'invalid') {
      skipped.push({
        courseName: entry.courseName ?? null,
        courseCode: entry.courseCode ?? null,
        examDate: entry.examDate,
        examTime: timeText,
        reason: 'invalid-exam-time'
      });
      continue;
    }

    const summary = formatExamSummary(entry);
    const location = formatExamLocation(entry);
    const descParts = [
      entry.courseCode ? `课程代码: ${entry.courseCode}` : null,
      entry.teacher ? `教师: ${entry.teacher}` : null,
      entry.examWeekName ? `考试批次: ${entry.examWeekName}` : null,
      entry.examStage ? `考试阶段: ${entry.examStage}` : null,
      entry.examMode ? `考试方式: ${entry.examMode}` : null,
      entry.examTime
        ? `考试时间: ${entry.examTime}`
        : (entry.examTimeText ? `考试时间: ${entry.examTimeText}` : '考试时间: 待定'),
      entry.durationMinutes ? `考试时长: ${entry.durationMinutes}分钟` : null,
      entry.location ? `考场: ${entry.location}` : null,
      entry.seatNumber ? `座位号: ${entry.seatNumber}` : null,
      entry.seatPosition ? `座位位置: ${entry.seatPosition}` : null,
      entry.notes ? `备注: ${entry.notes}` : null
    ].filter(Boolean);

    const uidSeed = [
      entry.term ?? '',
      entry.examWeekId ?? entry.examWeekName ?? '',
      entry.courseCode ?? '',
      entry.courseName ?? '',
      entry.examDate,
      parsedTime.status === 'range' ? `${parsedTime.start}-${parsedTime.end}` : 'allday',
      entry.examMode ?? ''
    ].join('|');
    const baseUid = `exam-${sanitizeUidPart(entry.term ?? 'term')}-${entry.examDate.replace(/-/g, '')}-${hashUid(uidSeed)}`;
    const dupCount = seenUids.get(baseUid) ?? 0;
    seenUids.set(baseUid, dupCount + 1);
    const uid = `${dupCount === 0 ? baseUid : `${baseUid}-${dupCount + 1}`}@jnu-cli`;

    const timeLines = parsedTime.status === 'range'
      ? [
          `DTSTART;TZID=Asia/Shanghai:${toLocalDateTime(entry.examDate, parsedTime.start)}`,
          `DTEND;TZID=Asia/Shanghai:${parsedTime.endNextDay
            ? toLocalDateTime(nextIsoDate(entry.examDate), '00:00')
            : toLocalDateTime(entry.examDate, parsedTime.end)}`
        ]
      : [
          `DTSTART;VALUE=DATE:${entry.examDate.replace(/-/g, '')}`,
          `DTEND;VALUE=DATE:${nextIsoDate(entry.examDate).replace(/-/g, '')}`
        ];

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp}`,
      ...timeLines,
      `SUMMARY:${escapeIcs(summary)}`,
      ...(location ? [`LOCATION:${escapeIcs(location)}`] : []),
      ...(descParts.length ? [`DESCRIPTION:${escapeIcs(descParts.join('\n'))}`] : []),
      ...(validAlarm
        ? [
            'BEGIN:VALARM',
            'ACTION:DISPLAY',
            `DESCRIPTION:${escapeIcs(`考试提醒: ${summary}`)}`,
            `TRIGGER:-PT${validAlarm}M`,
            'END:VALARM'
          ]
        : []),
      'END:VEVENT'
    );
    eventCount += 1;
  }

  lines.push('END:VCALENDAR');
  return { ics: `${lines.join('\r\n')}\r\n`, eventCount, skipped };
}

function isValidIsoDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function nextIsoDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  const year = String(dt.getUTCFullYear()).padStart(4, '0');
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseClockRange(value) {
  if (value === null || value === undefined) return { status: 'missing' };
  const text = String(value).trim();
  if (!text) return { status: 'missing' };

  const match = text.match(/(\d{1,2}):(\d{2})\s*[-~至]\s*(\d{1,2}):(\d{2})/);
  if (!match) return { status: 'missing' };

  const startHour = Number(match[1]);
  const startMin = Number(match[2]);
  const endHour = Number(match[3]);
  const endMin = Number(match[4]);

  const validStart = startHour >= 0 && startHour <= 23 && startMin >= 0 && startMin <= 59;
  const validEnd = (endHour >= 0 && endHour <= 23 && endMin >= 0 && endMin <= 59)
    || (endHour === 24 && endMin === 0);
  const startTotal = startHour * 60 + startMin;
  const endTotal = endHour * 60 + endMin;

  if (!validStart || !validEnd || endTotal <= startTotal) {
    return { status: 'invalid' };
  }

  return {
    status: 'range',
    start: `${String(startHour).padStart(2, '0')}:${String(startMin).padStart(2, '0')}`,
    end: `${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}`,
    endNextDay: endHour === 24 && endMin === 0
  };
}

function formatExamSummary(entry) {
  const base = entry.courseName || entry.courseCode || '考试';
  const stage = entry.examStage ? String(entry.examStage).trim() : '';
  if (stage) {
    return base.includes(stage) ? base : `${base}（${stage}）`;
  }
  return base.includes('考试') ? base : `${base}（考试）`;
}

function formatExamLocation(entry) {
  if (entry.location && entry.seatNumber) return `${entry.location} (座位 ${entry.seatNumber})`;
  if (entry.location) return entry.location;
  if (entry.seatNumber) return `座位 ${entry.seatNumber}`;
  return null;
}

function sanitizeUidPart(value) {
  const cleaned = String(value ?? '').replace(/[^a-zA-Z0-9_-]+/g, '');
  return cleaned || 'term';
}

function toLocalDateTime(dateStr, clockStr) {
  const [y, m, d] = dateStr.split('-');
  const [hh = '08', mm = '00'] = String(clockStr).split(':');
  return `${y}${m}${d}T${hh.padStart(2, '0')}${mm.padStart(2, '0')}00`;
}

function formatUtcTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcs(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function hashUid(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
