import { normalizeJnuLocation } from './location.js';
import { resolveSectionTimeRange } from './section-times.js';

export const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/**
 * Parse flat rows from JNU's wdkb/xskcb.do response. Each row describes one
 * course time block; SKZC contains the active teaching weeks.
 */
export function parseJnuTimetableRows(rows, { term, week } = {}) {
  if (!Array.isArray(rows)) return [];

  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const courseName = clean(row?.KCM);
    const weekday = Number(row?.SKXQ);
    const startSection = Number(row?.KSJC);
    const endSection = Number(row?.JSJC);
    if (!courseName || !isWeekday(weekday)) continue;
    if (!Number.isInteger(startSection) || !Number.isInteger(endSection)) continue;
    if (startSection < 1 || endSection < startSection) continue;

    const rawWeeks = clean(row?.SKZC);
    const singleFlag = /^[01]$/.test(rawWeeks);
    const parsedWeeks = week !== undefined && week !== null && singleFlag
      ? (rawWeeks === '1' ? [Number(week)] : [])
      : parseJnuWeeks(rawWeeks);
    if (week !== undefined && week !== null) {
      // Some responses return a one-character flag after server-side filtering.
      if (singleFlag && rawWeeks === '0') continue;
      if (!singleFlag && parsedWeeks.length && !parsedWeeks.includes(Number(week))) continue;
    }

    const item = {
      term: term ?? null,
      week: week ?? null,
      weekday,
      weekdayName: WEEKDAY_NAMES[weekday - 1],
      startSection,
      endSection,
      courseName,
      courseCode: clean(row?.KCH) || null,
      classCode: clean(row?.KXH) || null,
      classSectionId: clean(row?.JXBID) || null,
      teacher: clean(row?.SKJS) || null,
      location: normalizeJnuLocation(row?.JASMC),
      campus: clean(row?.XXXQDM_DISPLAY) || null,
      department: clean(row?.KKDWDM_DISPLAY) || null,
      weeks: parsedWeeks,
      notes: clean(row?.XKWZSM) || null,
      isAdjusted: truthyFlag(row?.ISTK)
    };
    const key = [
      item.weekday,
      item.startSection,
      item.endSection,
      item.courseName,
      item.courseCode,
      item.classCode,
      item.classSectionId,
      item.teacher,
      item.location,
      item.weeks.join(',')
    ].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }

  const groups = new Map();
  for (const item of items) {
    const key = [
      item.weekday,
      item.courseName,
      item.courseCode,
      item.classCode,
      item.classSectionId,
      item.teacher,
      item.location,
      item.weeks.join(',')
    ].join('\u0000');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const entries = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.startSection - b.startSection || a.endSection - b.endSection);
    let current = null;
    for (const item of group) {
      if (!current) {
        current = { ...item };
        continue;
      }
      if (item.startSection <= current.endSection + 1) {
        current.endSection = Math.max(current.endSection, item.endSection);
        continue;
      }
      entries.push(finishJnuEntry(current));
      current = { ...item };
    }
    if (current) entries.push(finishJnuEntry(current));
  }

  return entries.sort((a, b) => a.weekday - b.weekday
    || a.startSection - b.startSection
    || String(a.courseName).localeCompare(String(b.courseName), 'zh-CN'));
}

export function parseJnuWeeks(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map(Number).filter((item) => Number.isInteger(item) && item > 0))]
      .sort((a, b) => a - b);
  }
  const text = clean(value);
  if (!text) return [];

  const weeks = new Set();
  if (/^[01\s,;|/]+$/.test(text)) {
    const flags = text.replace(/[\s,;|/]/g, '');
    [...flags].forEach((flag, index) => {
      if (flag === '1') weeks.add(index + 1);
    });
    return [...weeks];
  }

  for (const match of text.matchAll(/(\d{1,2})\s*[-~至]\s*(\d{1,2})/g)) {
    const start = Number(match[1]);
    const end = Number(match[2]);
    for (let week = Math.min(start, end); week <= Math.max(start, end); week += 1) {
      if (week > 0) weeks.add(week);
    }
  }
  for (const match of text.matchAll(/\d{1,2}/g)) {
    const week = Number(match[0]);
    if (week > 0) weeks.add(week);
  }
  return [...weeks].sort((a, b) => a - b);
}

function finishJnuEntry(item) {
  const timeRange = resolveSectionTimeRange(item.startSection, item.endSection, {
    campus: item.campus,
    location: item.location
  });
  return {
    term: item.term,
    week: item.week,
    weekday: item.weekday,
    weekdayName: item.weekdayName,
    startSection: item.startSection,
    endSection: item.endSection,
    sections: item.startSection === item.endSection
      ? `${item.startSection}`
      : `${item.startSection}-${item.endSection}`,
    startTime: timeRange?.startTime ?? null,
    endTime: timeRange?.endTime ?? null,
    courseName: item.courseName,
    courseCode: item.courseCode,
    classCode: item.classCode,
    classSectionId: item.classSectionId,
    teacher: item.teacher,
    location: item.location,
    campus: item.campus,
    department: item.department,
    weeks: item.weeks,
    notes: item.notes,
    isAdjusted: item.isAdjusted
  };
}

function isWeekday(value) {
  return Number.isInteger(value) && value >= 1 && value <= 7;
}

function clean(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function truthyFlag(value) {
  const text = clean(value).toLowerCase();
  return text === '1' || text === 'true' || text === '是';
}

/** ISO weekday (1 = Monday ... 7 = Sunday) for a local Date. */
export function isoWeekday(date) {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

/** Whole-week difference between the Mondays of two local dates. */
export function weekOffset(from, to) {
  const monday = (date) => {
    const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    copy.setDate(copy.getDate() - (isoWeekday(copy) - 1));
    return copy;
  };
  const diffDays = Math.round((monday(to) - monday(from)) / 86400000);
  return Math.round(diffDays / 7);
}
