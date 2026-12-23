/**
 * Official Jinan University class bell schedule by campus
 * (暨南大学各校区上课时间表).
 *
 * Campus groupings:
 * - 校本部 (石牌校区) / 珠海校区: sections 1–13
 * - 华文校区 (广园东校区) / 番禺校区: sections 1–12
 * - 深圳校区: sections 1–12
 */
export const DEFAULT_CAMPUS_SCHEDULE_KEY = 'shipai-zhuhai';

export const JNU_CAMPUS_SCHEDULES = Object.freeze({
  'shipai-zhuhai': Object.freeze({
    key: 'shipai-zhuhai',
    label: '校本部/珠海校区',
    campuses: Object.freeze(['石牌校区', '校本部', '珠海校区']),
    maxSection: 13,
    sections: Object.freeze({
      1: Object.freeze({ startTime: '08:00', endTime: '08:45' }),
      2: Object.freeze({ startTime: '08:55', endTime: '09:40' }),
      3: Object.freeze({ startTime: '10:00', endTime: '10:45' }),
      4: Object.freeze({ startTime: '10:55', endTime: '11:40' }),
      5: Object.freeze({ startTime: '12:40', endTime: '13:25' }),
      6: Object.freeze({ startTime: '13:35', endTime: '14:20' }),
      7: Object.freeze({ startTime: '14:30', endTime: '15:15' }),
      8: Object.freeze({ startTime: '15:25', endTime: '16:10' }),
      9: Object.freeze({ startTime: '16:20', endTime: '17:05' }),
      10: Object.freeze({ startTime: '17:15', endTime: '18:00' }),
      11: Object.freeze({ startTime: '19:00', endTime: '19:45' }),
      12: Object.freeze({ startTime: '19:55', endTime: '20:40' }),
      13: Object.freeze({ startTime: '20:50', endTime: '21:35' })
    })
  }),
  'huawen-panyu': Object.freeze({
    key: 'huawen-panyu',
    label: '华文校区(广园东校区)/番禺校区',
    campuses: Object.freeze(['广园东校区', '华文校区', '番禺校区']),
    maxSection: 12,
    sections: Object.freeze({
      1: Object.freeze({ startTime: '08:30', endTime: '09:15' }),
      2: Object.freeze({ startTime: '09:25', endTime: '10:10' }),
      3: Object.freeze({ startTime: '10:30', endTime: '11:15' }),
      4: Object.freeze({ startTime: '11:25', endTime: '12:10' }),
      5: Object.freeze({ startTime: '13:05', endTime: '13:50' }),
      6: Object.freeze({ startTime: '14:00', endTime: '14:45' }),
      7: Object.freeze({ startTime: '14:55', endTime: '15:40' }),
      8: Object.freeze({ startTime: '15:50', endTime: '16:35' }),
      9: Object.freeze({ startTime: '16:45', endTime: '17:30' }),
      10: Object.freeze({ startTime: '18:30', endTime: '19:15' }),
      11: Object.freeze({ startTime: '19:25', endTime: '20:10' }),
      12: Object.freeze({ startTime: '20:20', endTime: '21:05' })
    })
  }),
  shenzhen: Object.freeze({
    key: 'shenzhen',
    label: '深圳校区',
    campuses: Object.freeze(['深圳校区']),
    maxSection: 12,
    sections: Object.freeze({
      1: Object.freeze({ startTime: '08:00', endTime: '08:45' }),
      2: Object.freeze({ startTime: '08:55', endTime: '09:40' }),
      3: Object.freeze({ startTime: '10:00', endTime: '10:45' }),
      4: Object.freeze({ startTime: '10:55', endTime: '11:40' }),
      5: Object.freeze({ startTime: '13:30', endTime: '14:15' }),
      6: Object.freeze({ startTime: '14:25', endTime: '15:10' }),
      7: Object.freeze({ startTime: '15:20', endTime: '16:05' }),
      8: Object.freeze({ startTime: '16:15', endTime: '17:00' }),
      9: Object.freeze({ startTime: '18:00', endTime: '18:45' }),
      10: Object.freeze({ startTime: '18:55', endTime: '19:40' }),
      11: Object.freeze({ startTime: '19:50', endTime: '20:35' }),
      12: Object.freeze({ startTime: '20:45', endTime: '21:30' })
    })
  })
});

export const SUPPORTED_CAMPUS_LABELS = Object.freeze([
  '石牌校区',
  '校本部',
  '珠海校区',
  '番禺校区',
  '广园东校区',
  '华文校区',
  '深圳校区'
]);

/**
 * Map a JNU campus name or normalized location string to its bell-schedule key.
 * Explicitly excludes "北京华文" so Beijing Chinese Language College is never
 * confused with 华文校区 (广园东校区).
 */
export function resolveCampusScheduleKey(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;

  const lower = text.toLowerCase();
  if (Object.hasOwn(JNU_CAMPUS_SCHEDULES, lower)) {
    return lower;
  }
  if (/北京华文/.test(text)) {
    return null;
  }
  if (/(?:石牌|校本部|珠海|shipai|zhuhai)/i.test(text)) {
    return 'shipai-zhuhai';
  }
  if (/(?:广园东|华文|番禺|guangyuandong|huawen|panyu)/i.test(text)) {
    return 'huawen-panyu';
  }
  if (/(?:深圳|shenzhen)/i.test(text)) {
    return 'shenzhen';
  }
  return null;
}

export function resolveCampusSchedule({ campus, location, fallback = false } = {}) {
  const key = resolveCampusScheduleKey(campus)
    ?? resolveCampusScheduleKey(location)
    ?? (fallback ? DEFAULT_CAMPUS_SCHEDULE_KEY : null);
  return key ? JNU_CAMPUS_SCHEDULES[key] : null;
}

export function getCampusSectionTimes(campus, { location, fallback = false } = {}) {
  const schedule = resolveCampusSchedule({ campus, location, fallback });
  return schedule ? { ...schedule.sections } : null;
}

/**
 * Resolve the start and end clock strings ("HH:MM") for a section span.
 * Returns null if no schedule applies or if either section is outside that
 * campus's bell schedule (for example section 13 on 番禺/华文/深圳).
 */
export function resolveSectionTimeRange(startSection, endSection, { campus, location, fallback = false, sectionTimes } = {}) {
  const start = Number(startSection);
  const end = Number(endSection);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    return null;
  }

  let table = sectionTimes ?? null;
  let scheduleKey = null;
  if (!table) {
    const schedule = resolveCampusSchedule({ campus, location, fallback });
    if (!schedule) return null;
    table = schedule.sections;
    scheduleKey = schedule.key;
  }

  const startClock = table[start]?.startTime ?? null;
  const endClock = table[end]?.endTime ?? null;
  if (!startClock || !endClock) {
    return null;
  }

  return {
    startTime: startClock,
    endTime: endClock,
    scheduleKey
  };
}
