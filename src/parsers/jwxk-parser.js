import { upstreamChanged } from '../lib/errors.js';
import { normalizeJnuLocation, normalizeJnuScheduleText } from './location.js';

export const JWXK_CAMPUS_MAP = Object.freeze({
  '0': '石牌校区',
  '1': '珠海校区',
  '2': '番禺校区',
  '3': '深圳校区',
  '4': '华文校区',
  '5': '日本学院'
});

export const JWXK_TAB_TYPES = Object.freeze(['TJKC', 'FANKC', 'XGXK', 'QXKC']);

const CAMPUS_ALIASES = new Map([
  ['0', '0'],
  ['石牌', '0'],
  ['石牌校区', '0'],
  ['校本部', '0'],
  ['本部', '0'],
  ['1', '1'],
  ['珠海', '1'],
  ['珠海校区', '1'],
  ['2', '2'],
  ['番禺', '2'],
  ['番禺校区', '2'],
  ['3', '3'],
  ['深圳', '3'],
  ['深圳校区', '3'],
  ['4', '4'],
  ['华文', '4'],
  ['华文校区', '4'],
  ['华文学院', '4'],
  ['广园东', '4'],
  ['广园东校区', '4'],
  ['5', '5'],
  ['日本', '5'],
  ['日本学院', '5'],
  ['日本校区', '5']
]);

const TAB_TYPE_ALIASES = new Map([
  ['tjkc', 'TJKC'],
  ['推荐', 'TJKC'],
  ['推荐课', 'TJKC'],
  ['推荐课程', 'TJKC'],
  ['推荐班', 'TJKC'],
  ['推荐班课程', 'TJKC'],
  ['fankc', 'FANKC'],
  ['方案内', 'FANKC'],
  ['方案内课', 'FANKC'],
  ['方案内课程', 'FANKC'],
  ['主修方案内', 'FANKC'],
  ['xgxk', 'XGXK'],
  ['通选', 'XGXK'],
  ['通选课', 'XGXK'],
  ['公选', 'XGXK'],
  ['公选课', 'XGXK'],
  ['通识', 'XGXK'],
  ['通识选修', 'XGXK'],
  ['通识选修课', 'XGXK'],
  ['通识教育选修课', 'XGXK'],
  ['公共选修', 'XGXK'],
  ['公共选修课', 'XGXK'],
  ['qxkc', 'QXKC'],
  ['allkc', 'QXKC'],
  ['全校', 'QXKC'],
  ['全校课', 'QXKC'],
  ['全校课程', 'QXKC'],
  ['全校开课', 'QXKC']
]);

const ROUND_TAB_FLAGS = [
  { keys: ['displayTJKC'], tab: 'TJKC' },
  { keys: ['displayFANKC'], tab: 'FANKC' },
  { keys: ['displayXGXK'], tab: 'XGXK' },
  { keys: ['displayALLKC', 'displayQXKC'], tab: 'QXKC' },
  { keys: ['displayCXKC'], tab: 'CXKC' },
  { keys: ['displayFAWKC'], tab: 'FAWKC' },
  { keys: ['displayTYKC'], tab: 'TYKC' },
  { keys: ['displayFX', 'displayFXKC'], tab: 'FXKC' }
];

const WEEKDAY_NAMES = Object.freeze({
  1: '星期一',
  2: '星期二',
  3: '星期三',
  4: '星期四',
  5: '星期五',
  6: '星期六',
  7: '星期日'
});

const WEEKDAY_NAME_TO_NUM = Object.freeze({
  '一': 1,
  '周一': 1,
  '星期一': 1,
  '二': 2,
  '周二': 2,
  '星期二': 2,
  '三': 3,
  '周三': 3,
  '星期三': 3,
  '四': 4,
  '周四': 4,
  '星期四': 4,
  '五': 5,
  '周五': 5,
  '星期五': 5,
  '六': 6,
  '周六': 6,
  '星期六': 6,
  '日': 7,
  '天': 7,
  '周日': 7,
  '周天': 7,
  '星期日': 7,
  '星期天': 7
});

const ALWAYS_REDACTED_KEYS = new Set([
  'token',
  'studentCode',
  'xh',
  'xm',
  'studentName',
  'loginTime',
  'lastVisitTime',
  'idCard',
  'idCardNum',
  'sfzjh',
  'mobile',
  'phone',
  'tel',
  'email',
  'password',
  'csrf'
]);

const STUDENT_OBJECT_REDACTED_KEYS = new Set([
  'code',
  'name',
  'engName',
  'number'
]);

const STUDENT_PARENT_KEYS = new Set([
  'student',
  'studentInfo',
  'user',
  'userInfo'
]);

const NON_STUDENT_PARENT_KEYS = new Set([
  'electiveBatchList',
  'tcList',
  'limitKindList',
  'teachingTimeList',
  'dataList',
  'rows',
  'courses',
  'rounds'
]);

const STUDENT_OBJECT_MARKERS = [
  'electiveBatchList',
  'limitElective',
  'token',
  'loginTime',
  'lastVisitTime',
  'collegeName',
  'collegeCode',
  'grade',
  'studentCode',
  'xh',
  'xm',
  'studentName',
  'majorName',
  'schoolClassName',
  'idCard',
  'sfzjh'
];

const NON_STUDENT_OBJECT_MARKERS = [
  'schoolTerm',
  'schoolTermName',
  'displayTJKC',
  'displayFANKC',
  'displayXGXK',
  'displayALLKC',
  'tacticCode',
  'batchType',
  'courseNumber',
  'courseName',
  'teachingClassID',
  'teachingClassId',
  'tcList',
  'classCapacity',
  'limitType',
  'limitKindList'
];

export function resolveJwxkCampusCode(input) {
  if (input === undefined || input === null) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();
  if (lower === 'all' || lower === '*' || raw === '全部' || raw === '全校') {
    return '';
  }

  if (CAMPUS_ALIASES.has(raw)) {
    return CAMPUS_ALIASES.get(raw);
  }
  if (CAMPUS_ALIASES.has(lower)) {
    return CAMPUS_ALIASES.get(lower);
  }

  const matches = Object.entries(JWXK_CAMPUS_MAP).filter(([, name]) => name.includes(raw));
  if (matches.length === 1) {
    return matches[0][0];
  }

  return null;
}

export function resolveJwxkTabType(input) {
  if (input === undefined || input === null) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  const normalized = raw.toLowerCase();
  return TAB_TYPE_ALIASES.get(normalized) ?? TAB_TYPE_ALIASES.get(raw) ?? null;
}

export function parseJwxkRounds(payload) {
  const rows = extractRoundArray(payload);
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const typeCode = textOrNull(row.typeCode ?? row.xklclx);
      const typeName = textOrNull(row.typeName ?? row.roundType)
        ?? (typeCode === '01' ? '预选' : (typeCode === '02' ? '正选' : null));

      const rawActive = toFlagBool(row.active ?? row.isCurrent ?? row.sfkq);
      const active = rawActive ?? false;
      const rawOpen = toFlagBool(row.isOpen ?? row.open);
      const open = rawOpen ?? active;
      const rawCanSelect = toFlagBool(row.canSelect);
      const noSelectReason = cleanNoteText(row.noSelectReason);

      let selectable;
      if (rawCanSelect !== null) {
        selectable = rawCanSelect;
      } else if (row.selectable !== undefined && row.selectable !== null) {
        selectable = toFlagBool(row.selectable) ?? Boolean(row.selectable);
      } else if (row.sfkx !== undefined && row.sfkx !== null) {
        selectable = toFlagBool(row.sfkx) ?? Boolean(row.sfkx);
      } else if (noSelectReason) {
        selectable = false;
      } else if (rawOpen !== null || rawActive !== null) {
        selectable = rawOpen !== null && rawActive !== null ? (rawOpen && rawActive) : (rawOpen ?? rawActive);
      } else {
        selectable = true;
      }

      const availableTabs = [];
      for (const { keys, tab } of ROUND_TAB_FLAGS) {
        if (keys.some((key) => toFlagBool(row[key]) === true)) {
          availableTabs.push(tab);
        }
      }

      return {
        roundId: textOrNull(row.code ?? row.roundId ?? row.id ?? row.lcId ?? row.XKLCDM),
        roundName: textOrNull(row.name ?? row.roundName ?? row.mc ?? row.XKLCMC),
        term: textOrNull(row.schoolTerm ?? row.term ?? row.xnxq ?? row.XNXQDM),
        termLabel: textOrNull(row.schoolTermName ?? row.termLabel ?? row.xnxqmc),
        typeCode,
        typeName,
        tacticName: textOrNull(row.tacticName),
        batchType: textOrNull(row.batchType),
        startTime: textOrNull(row.beginTime ?? row.startTime ?? row.kssj ?? row.KSSJ),
        endTime: textOrNull(row.endTime ?? row.jssj ?? row.JSSJ),
        currentTime: textOrNull(row.currentTime),
        weekRange: textOrNull(row.weekRange),
        open,
        active,
        selectable,
        noSelectReason,
        availableTabs
      };
    });
}

export function parseJwxkStudentContext(studentPayload, creditPayload = null) {
  const student = unwrapObject(studentPayload) ?? {};
  const credit = unwrapObject(creditPayload) ?? {};

  const { campusCode, campusName } = resolveCampusPair(student.campus ?? student.campusCode, student.campusName);
  const { maxCourses, maxCredits } = parseLimitElective(student.limitElective ?? credit.limitElective);

  return {
    campusCode,
    campusName,
    collegeName: textOrNull(student.collegeName ?? student.yxmc),
    departmentName: textOrNull(student.departmentName ?? student.majorName ?? student.zymc),
    grade: textOrNull(student.grade ?? student.nj),
    totalCredit: numberOrNull(student.totalCredit ?? credit.totalCredit),
    maxCourses: maxCourses ?? numberOrNull(student.maxCourses ?? credit.maxCourses),
    maxCredits: maxCredits ?? numberOrNull(student.maxCredits ?? credit.maxCredits),
    selectedCredits: numberOrNull(credit.needCredit ?? credit.selectedCredits ?? student.needCredit),
    majorSelectedCredits: numberOrNull(credit.needCreditZx ?? credit.majorSelectedCredits ?? student.needCreditZx),
    minorSelectedCredits: numberOrNull(credit.needCreditFx ?? credit.minorSelectedCredits ?? student.needCreditFx)
  };
}

export function parseJwxkCourses(payload, { defaultSelected = false } = {}) {
  const rows = extractCourseArray(payload);
  const courses = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (Array.isArray(row.tcList)) {
      if (row.tcList.length === 0) {
        if (textOrNull(row.teachingClassID ?? row.teachingClassId ?? row.jxbid ?? row.JXBID)) {
          courses.push(normalizeCourseItem(row, null, { defaultSelected }));
        }
        continue;
      }
      const anySiblingExplicitlySelected = row.tcList.some((tc) => (
        toFlagBool(tc?.isChoose) === true
        || toFlagBool(tc?.selected) === true
        || (parseVolunteerPriority(tc?.chooseVolunteer) ?? 0) > 0
      ));
      for (const tc of row.tcList) {
        if (!tc || typeof tc !== 'object') continue;
        courses.push(normalizeCourseItem(tc, row, {
          defaultSelected,
          siblingSelected: anySiblingExplicitlySelected,
          singleChild: row.tcList.length === 1
        }));
      }
      continue;
    }

    courses.push(normalizeCourseItem(row, null, { defaultSelected }));
  }

  return courses;
}

export function parseJwxkClassDetail(payload) {
  if (!payload || typeof payload !== 'object') {
    throw upstreamChanged('Unexpected jwxk.jnu.edu.cn queryjxb.do response shape.');
  }
  const hasDataKey = Object.prototype.hasOwnProperty.call(payload, 'data');
  const obj = hasDataKey ? payload.data : payload;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw upstreamChanged('Unexpected jwxk.jnu.edu.cn queryjxb.do response shape.');
  }

  const scheduleSlots = parseTeachingTimeSlots(obj.teachingTimeList);
  const classSlots = scheduleSlots.filter((slot) => slot.kind === 'class');
  const examSlots = scheduleSlots.filter((slot) => slot.kind === 'exam');

  const { campusCode, campusName } = resolveCampusPair(
    obj.campusCode ?? obj.campus,
    obj.campusName ?? obj.xqmc ?? obj.XQMC
  );
  const capacity = numberOrNull(obj.classCapacity ?? obj.capacity ?? obj.jxbrl ?? obj.KRL);
  const enrolled = numberOrNull(obj.numberOfSelected ?? obj.enrolled ?? obj.yxzrs ?? obj.YXRS);
  const remaining = numberOrNull(obj.remaining ?? obj.syrs ?? obj.SYRS)
    ?? (capacity !== null && enrolled !== null ? Math.max(0, capacity - enrolled) : null);

  const nature = textOrNull(obj.courseNatureName ?? obj.nature);
  const courseType = textOrNull(obj.courseTypeName ?? obj.typeName ?? obj.courseType);
  const publicCategory = textOrNull(obj.publicCourseTypeName ?? obj.publicCategory);
  const category = textOrNull(obj.category) ?? publicCategory ?? courseType ?? nature;

  const schedule = normalizeScheduleValue(obj.teachingPlace ?? obj.schedule)
    ?? synthesizeScheduleFromSlots(classSlots);
  const examTime = normalizeScheduleValue(obj.examTime)
    ?? synthesizeScheduleFromSlots(examSlots);

  const rawIsFull = toFlagBool(obj.isFull);
  const isFull = rawIsFull ?? (capacity !== null && enrolled !== null && capacity > 0 ? enrolled >= capacity : false);

  return {
    teachingClassId: textOrNull(obj.teachingClassID ?? obj.teachingClassId ?? obj.jxbid ?? obj.JXBID),
    courseCode: textOrNull(obj.courseNumber ?? obj.courseCode ?? obj.kch ?? obj.KCH),
    courseName: textOrNull(obj.courseName ?? obj.kcm ?? obj.KCM),
    englishName: textOrNull(obj.engCourseName ?? obj.englishName),
    classNo: textOrNull(obj.courseIndex ?? obj.classNo ?? obj.kxh),
    teacher: textOrNull(obj.teacherName ?? obj.teacher ?? obj.skjs),
    credits: numberOrNull(obj.credit ?? obj.credits ?? obj.xf),
    hours: numberOrNull(obj.hours ?? obj.xs),
    department: textOrNull(obj.departmentName ?? obj.department),
    campus: campusName,
    campusCode,
    category,
    courseType,
    publicCategory,
    nature,
    teachingMethod: cleanNoteText(obj.teachingMethod ?? obj.teachingMethodName),
    language: textOrNull(obj.teachLanguageName ?? obj.language),
    isMooc: toFlagBool(obj.isMooc) ?? false,
    examType: textOrNull(obj.examTypeName ?? obj.examType),
    examTime,
    schedule,
    capacity,
    enrolled,
    firstVolunteerCount: numberOrNull(obj.numberOfFirstVolunteer ?? obj.firstVolunteerCount),
    remaining,
    isFull,
    allowSelectOut: toFlagBool(obj.allowSelectOut) ?? false,
    courseUrl: cleanNoteText(obj.courseUrl),
    notes: cleanNoteText(obj.extInfo ?? obj.notes ?? obj.remark),
    scheduleSlots,
    targetClasses: parseTargetClasses(obj.schoolClassMapDetail, obj.recommendSchoolClass),
    limits: parseLimitKindList(obj.limitKindList)
  };
}

export function sanitizeJwxkRaw(value) {
  return sanitizeNode(value, null);
}

function normalizeCourseItem(item, parent, { defaultSelected = false, siblingSelected = false, singleChild = false } = {}) {
  const slots = parseTeachingTimeSlots(item.teachingTimeList ?? parent?.teachingTimeList);
  const classSlots = slots.filter((slot) => slot.kind === 'class');

  const capacity = numberOrNull(item.classCapacity ?? item.capacity ?? item.jxbrl ?? item.KRL);
  const enrolled = numberOrNull(item.numberOfSelected ?? item.enrolled ?? item.yxzrs ?? item.YXRS);
  const remaining = numberOrNull(item.remaining ?? item.syrs ?? item.SYRS)
    ?? (capacity !== null && enrolled !== null ? Math.max(0, capacity - enrolled) : null);

  const { campusCode, campusName } = resolveCampusPair(
    item.campusCode ?? item.campus ?? parent?.campusCode ?? parent?.campus,
    item.campusName ?? item.xqmc ?? item.XQMC ?? parent?.campusName
  );

  const nature = textOrNull(item.courseNatureName ?? item.nature ?? item.kcxz ?? parent?.courseNatureName);
  const courseType = textOrNull(item.courseTypeName ?? item.typeName ?? item.courseType ?? parent?.courseTypeName ?? parent?.typeName);
  const publicCategory = textOrNull(item.publicCourseTypeName ?? item.publicCategory ?? parent?.publicCourseTypeName);
  const category = textOrNull(item.category ?? item.kclb ?? item.KCLB) ?? publicCategory ?? courseType ?? nature;

  const volunteerPriority = parseVolunteerPriority(item.chooseVolunteer ?? item.volunteerPriority);
  const selected = resolveSelectedFlag(item, parent, {
    volunteerPriority,
    defaultSelected,
    siblingSelected,
    singleChild
  });

  const rawIsFull = toFlagBool(item.isFull);
  const isFull = rawIsFull ?? (capacity !== null && enrolled !== null && capacity > 0 ? enrolled >= capacity : false);

  const schedule = normalizeScheduleValue(item.teachingPlace ?? item.schedule ?? item.sksjdd ?? item.PKSJDD)
    ?? synthesizeScheduleFromSlots(classSlots);

  return {
    teachingClassId: textOrNull(item.teachingClassID ?? item.teachingClassId ?? item.jxbid ?? item.JXBID),
    courseCode: textOrNull(item.courseNumber ?? item.courseCode ?? item.kch ?? item.KCH ?? parent?.courseNumber ?? parent?.courseCode),
    courseName: textOrNull(item.courseName ?? item.kcm ?? item.KCM ?? parent?.courseName),
    englishName: textOrNull(item.engCourseName ?? item.englishName ?? parent?.engCourseName),
    classNo: textOrNull(item.courseIndex ?? item.classNo ?? item.kxh ?? item.jxbh ?? item.KXH),
    teacher: textOrNull(item.teacherName ?? item.teacher ?? item.skjs ?? item.SKJS),
    credits: numberOrNull(item.credit ?? item.credits ?? item.xf ?? item.XF ?? parent?.credit ?? parent?.credits),
    hours: numberOrNull(item.hours ?? item.xs ?? item.XS ?? parent?.hours),
    schedule,
    campus: campusName,
    campusCode,
    department: textOrNull(item.departmentName ?? item.department ?? item.kkdw ?? parent?.departmentName ?? parent?.department),
    category,
    courseType,
    publicCategory,
    nature,
    examType: textOrNull(item.examTypeName ?? item.examType ?? parent?.examTypeName),
    examTime: normalizeScheduleValue(item.examTime ?? parent?.examTime),
    language: textOrNull(item.teachLanguageName ?? item.language ?? parent?.teachLanguageName),
    isMooc: toFlagBool(item.isMooc ?? parent?.isMooc) ?? false,
    capacity,
    enrolled,
    firstVolunteerCount: numberOrNull(item.numberOfFirstVolunteer ?? item.firstVolunteerCount),
    remaining,
    isFull,
    isConflict: toFlagBool(item.isConflict) ?? false,
    conflictDesc: cleanNoteText(item.conflictDesc),
    selected,
    volunteerPriority,
    courseUrl: cleanNoteText(item.courseUrl ?? parent?.courseUrl),
    notes: cleanNoteText(item.extInfo ?? item.notes ?? item.remark ?? item.bz ?? parent?.extInfo),
    slots
  };
}

function resolveSelectedFlag(item, parent, { volunteerPriority, defaultSelected, siblingSelected, singleChild }) {
  const itemChoose = toFlagBool(item.isChoose);
  if (itemChoose !== null) return itemChoose;

  const itemSelected = toFlagBool(item.selected ?? item.sfxz);
  if (itemSelected !== null) return itemSelected;

  if (volunteerPriority !== null && volunteerPriority > 0) return true;

  if (parent) {
    if (siblingSelected) return false;
    if (singleChild) {
      const parentSelected = toFlagBool(parent.selected ?? parent.isChoose);
      if (parentSelected !== null) return parentSelected;
    }
    return defaultSelected;
  }

  return defaultSelected;
}

function parseTeachingTimeSlots(list) {
  if (!Array.isArray(list)) return [];
  const slots = [];
  for (const slot of list) {
    if (!slot || typeof slot !== 'object') continue;
    const rawType = textOrNull(slot.timeType ?? slot.type);
    const kind = rawType === '2' || rawType === 'exam'
      ? 'exam'
      : (rawType === '1' || rawType === 'class' ? 'class' : (rawType ?? 'class'));
    const week = textOrNull(slot.week ?? slot.weekName ?? slot.weeks ?? slot.weekRange);
    const rawDay = slot.dayOfWeek ?? slot.weekday;
    const rawDayText = textOrNull(rawDay);
    const dayOfWeek = numberOrNull(rawDay) ?? (rawDayText ? (WEEKDAY_NAME_TO_NUM[rawDayText] ?? null) : null);
    const dayOfWeekName = textOrNull(slot.dayOfWeekName)
      ?? (dayOfWeek !== null ? (WEEKDAY_NAMES[dayOfWeek] ?? null) : rawDayText);
    const beginSection = numberOrNull(slot.beginSection ?? slot.startSection);
    const endSection = numberOrNull(slot.endSection ?? slot.stopSection);
    const section = textOrNull(slot.sectionName ?? slot.section)
      ?? (beginSection !== null && endSection !== null
        ? (beginSection === endSection ? `第${beginSection}节` : `第${beginSection}-${endSection}节`)
        : null);
    const date = textOrNull(slot.date ?? slot.examDate);
    const beginTime = textOrNull(slot.beginTime ?? slot.startTime);
    const endTime = textOrNull(slot.endTime);
    const { campusName } = resolveCampusPair(slot.campusCode ?? slot.campus, slot.campusName);

    const rawLocation = cleanNoteText(
      slot.place ?? slot.classroomName ?? slot.classroom ?? slot.roomName ?? slot.location
    );
    const location = normalizeLocationValue(rawLocation);

    const rawText = cleanNoteText(
      slot.text ?? slot.timeDesc ?? slot.desc ?? slot.name ?? slot.teachingPlace ?? slot.examTime
    );
    const text = (rawText ? normalizeScheduleValue(rawText) : null)
      ?? buildSlotText({ week, dayOfWeekName, section, date, beginTime, endTime, location });

    slots.push({
      kind,
      timeType: rawType,
      week,
      dayOfWeek,
      dayOfWeekName,
      beginSection,
      endSection,
      section,
      date,
      beginTime,
      endTime,
      campus: campusName,
      location,
      text
    });
  }
  return slots;
}

function buildSlotText({ week, dayOfWeekName, section, date, beginTime, endTime, location }) {
  const timeRange = beginTime && endTime
    ? `${beginTime}-${endTime}`
    : (beginTime ?? endTime ?? null);
  const parts = [week, dayOfWeekName, section, date, timeRange, location].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

function synthesizeScheduleFromSlots(slots) {
  if (!Array.isArray(slots) || slots.length === 0) return null;
  const parts = slots.map((slot) => slot?.text).filter(Boolean);
  return parts.length > 0 ? parts.join('; ') : null;
}

function parseTargetClasses(schoolClassMapDetail, recommendSchoolClass) {
  const results = [];
  const pushUnique = (value) => {
    const cleaned = cleanNoteText(value);
    if (!cleaned) return;
    if (!results.includes(cleaned)) {
      results.push(cleaned);
    }
  };

  if (Array.isArray(schoolClassMapDetail)) {
    for (const entry of schoolClassMapDetail) {
      if (typeof entry === 'string') {
        pushUnique(entry);
      } else if (entry && typeof entry === 'object') {
        pushUnique(entry.name ?? entry.className ?? entry.schoolClassName ?? entry.bjmc ?? entry.label ?? entry.value);
      }
    }
  } else if (schoolClassMapDetail && typeof schoolClassMapDetail === 'object') {
    for (const [key, value] of Object.entries(schoolClassMapDetail)) {
      if (typeof value === 'string') {
        const trimmedVal = value.trim();
        const trimmedKey = key.trim();
        if (trimmedVal && /^\d+$/.test(trimmedVal) && trimmedKey && !/^\d+$/.test(trimmedKey)) {
          pushUnique(trimmedKey);
        } else {
          pushUnique(trimmedVal || trimmedKey);
        }
      } else if (value && typeof value === 'object') {
        pushUnique(value.name ?? value.className ?? value.schoolClassName ?? value.bjmc ?? value.label ?? key);
      } else {
        pushUnique(key);
      }
    }
  } else if (typeof schoolClassMapDetail === 'string') {
    for (const part of splitClassNames(schoolClassMapDetail)) {
      pushUnique(part);
    }
  }

  if (results.length === 0) {
    if (Array.isArray(recommendSchoolClass)) {
      for (const entry of recommendSchoolClass) {
        if (typeof entry === 'string') {
          pushUnique(entry);
        } else if (entry && typeof entry === 'object') {
          pushUnique(entry.name ?? entry.className ?? entry.schoolClassName ?? entry.bjmc);
        }
      }
    } else if (typeof recommendSchoolClass === 'string') {
      for (const part of splitClassNames(recommendSchoolClass)) {
        pushUnique(part);
      }
    }
  }

  return results;
}

function splitClassNames(text) {
  return String(text ?? '')
    .split(/[,，;；、\r\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseLimitKindList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      code: textOrNull(item.code ?? item.kindCode ?? item.limitKind ?? item.limitCode),
      typeName: textOrNull(item.typeName ?? item.kindName ?? item.limitKindName ?? item.name),
      limitType: textOrNull(item.limitType ?? item.limitTypeName ?? item.restrictType),
      value: cleanNoteText(item.value ?? item.limitValueName ?? item.limitValue ?? item.valueName ?? item.content),
      description: cleanNoteText(item.description ?? item.desc ?? item.limitDesc ?? item.remark ?? item.memo)
    }));
}

function parseLimitElective(raw) {
  const text = textOrNull(raw);
  if (!text) return { maxCourses: null, maxCredits: null };
  const parts = text.split(/[,，]/).map((part) => part.trim());
  return {
    maxCourses: numberOrNull(parts[0]),
    maxCredits: numberOrNull(parts[1])
  };
}

function resolveCampusPair(rawCampus, rawCampusName) {
  const explicitName = textOrNull(rawCampusName);
  const raw = textOrNull(rawCampus);

  if (raw && Object.prototype.hasOwnProperty.call(JWXK_CAMPUS_MAP, raw)) {
    return {
      campusCode: raw,
      campusName: explicitName ?? JWXK_CAMPUS_MAP[raw]
    };
  }
  if (raw && /^\d+$/.test(raw)) {
    return {
      campusCode: raw,
      campusName: explicitName ?? JWXK_CAMPUS_MAP[raw] ?? null
    };
  }

  const campusName = explicitName ?? raw ?? null;
  const resolvedCode = campusName ? resolveJwxkCampusCode(campusName) : null;
  return {
    campusCode: resolvedCode || null,
    campusName
  };
}

function sanitizeNode(value, parentKey) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, parentKey));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const isCourseObject = (
    Object.prototype.hasOwnProperty.call(value, 'courseNumber')
    || Object.prototype.hasOwnProperty.call(value, 'courseName')
    || Object.prototype.hasOwnProperty.call(value, 'teachingClassID')
    || Object.prototype.hasOwnProperty.call(value, 'teachingClassId')
    || Array.isArray(value.tcList)
  );
  const isStudentObject = isStudentOrRegisterObject(value, parentKey, isCourseObject);

  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (ALWAYS_REDACTED_KEYS.has(key)) {
      out[key] = hasNonEmptyText(entryValue) ? '<redacted>' : entryValue;
      continue;
    }

    if (key === 'number') {
      if (isStudentObject) {
        out[key] = hasNonEmptyText(entryValue) ? '<redacted>' : entryValue;
        continue;
      }
      if (typeof entryValue === 'string' && hasNonEmptyText(entryValue)) {
        const isSmallCourseCount = isCourseObject && /^\d{1,3}$/.test(entryValue.trim());
        if (!isSmallCourseCount) {
          out[key] = '<redacted>';
          continue;
        }
      }
      if (typeof entryValue === 'number' && Number.isInteger(entryValue) && entryValue >= 1000000) {
        out[key] = '<redacted>';
        continue;
      }
    }

    if (isStudentObject && STUDENT_OBJECT_REDACTED_KEYS.has(key)) {
      out[key] = hasNonEmptyText(entryValue) ? '<redacted>' : entryValue;
      continue;
    }

    out[key] = sanitizeNode(entryValue, key);
  }
  return out;
}

function isStudentOrRegisterObject(obj, parentKey, isCourseObject) {
  if (isCourseObject) return false;
  if (parentKey && NON_STUDENT_PARENT_KEYS.has(parentKey)) return false;
  if (NON_STUDENT_OBJECT_MARKERS.some((marker) => Object.prototype.hasOwnProperty.call(obj, marker))) {
    return false;
  }
  if (parentKey && STUDENT_PARENT_KEYS.has(parentKey)) return true;
  if (STUDENT_OBJECT_MARKERS.some((marker) => Object.prototype.hasOwnProperty.call(obj, marker))) {
    return true;
  }
  if (typeof obj.number === 'string' && hasNonEmptyText(obj.number)) {
    return true;
  }
  if (
    typeof obj.code === 'string'
    && /^\d{8,}$/.test(obj.code.trim())
    && (
      Object.prototype.hasOwnProperty.call(obj, 'name')
      || Object.prototype.hasOwnProperty.call(obj, 'engName')
      || Object.prototype.hasOwnProperty.call(obj, 'campus')
    )
  ) {
    return true;
  }
  return false;
}

function extractRoundArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data?.electiveBatchList)) return payload.data.electiveBatchList;
  if (Array.isArray(payload?.electiveBatchList)) return payload.electiveBatchList;
  if (Array.isArray(payload?.dataList)) return payload.dataList;
  if (Array.isArray(payload?.data?.dataList)) return payload.data.dataList;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.datas)) return payload.datas;
  return [];
}

function extractCourseArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.dataList)) return payload.dataList;
  if (Array.isArray(payload?.data?.dataList)) return payload.data.dataList;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.datas)) return payload.datas;
  return [];
}

function unwrapObject(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return payload.data;
  }
  return payload;
}

function normalizeScheduleValue(value) {
  const cleaned = cleanNoteText(value);
  if (!cleaned) return null;
  const flattened = cleaned.replace(/\s*<br\s*\/?>\s*/gi, '; ');
  return normalizeJnuScheduleText(flattened);
}

function normalizeLocationValue(value) {
  const cleaned = cleanNoteText(value);
  if (!cleaned) return null;
  const direct = normalizeJnuLocation(cleaned);
  if (direct && direct !== cleaned) return direct;
  if (/\s/.test(cleaned)) {
    return normalizeJnuScheduleText(cleaned);
  }
  return direct;
}

function parseVolunteerPriority(value) {
  const num = numberOrNull(value);
  return num !== null && num > 0 ? num : null;
}

function toFlagBool(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const lower = String(value).trim().toLowerCase();
  if (lower === '1' || lower === 'true' || lower === '是' || lower === 'yes') return true;
  if (lower === '0' || lower === 'false' || lower === '否' || lower === 'no') return false;
  return null;
}

function cleanNoteText(value) {
  const text = textOrNull(value);
  if (!text) return null;
  if (text === '无' || text === '暂无' || text === '-' || text === '--') return null;
  const lower = text.toLowerCase();
  if (lower === 'none' || lower === 'null') return null;
  return text;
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
