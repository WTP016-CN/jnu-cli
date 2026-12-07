/**
 * Parse JNU `xywccx` personal program, audit overview, and category group rows.
 */
export function parseJnuCompletionSummary({
  personal,
  audit,
  groups,
  enrolledCredits,
  cultureType = '01',
  term = null
} = {}) {
  const minGraduationCredits = toNum(audit?.YQXF ?? personal?.ZSYQXF);
  const finishedCredits = toNum(audit?.WCXF ?? personal?.YWCXF);
  const resolvedEnrolled = enrolledCredits ?? toNum(audit?.XKXF);
  const completionRate = minGraduationCredits && finishedCredits !== null
    ? Math.round((finishedCredits / minGraduationCredits) * 10000) / 100
    : null;

  const overview = (personal || audit) ? {
    studentNumber: trimOrNull(audit?.XH ?? personal?.XH),
    grade: trimOrNull(personal?.XZNJ),
    professionCode: trimOrNull(personal?.ZYDM),
    programId: trimOrNull(audit?.PYFADM ?? personal?.PYFADM),
    programName: trimOrNull(audit?.PYFAMC ?? personal?.PYFAMC),
    studyType: trimOrNull(personal?.XDLXDM_DISPLAY ?? (audit?.XDLXDM === '01' ? '主修' : audit?.XDLXDM)),
    minGraduationCredits,
    finishedCredits,
    enrolledCredits: resolvedEnrolled,
    completionRate,
    gpa: toNum(audit?.PJJD),
    passed: audit ? audit.JSSFTG === '1' : null,
    computedAt: trimOrNull(audit?.CZSJ),
    needsCalculation: !audit,
    creditSummary: audit ? {
      generalRequired: { required: toNum(audit.TSJYBXYQXF), earned: toNum(audit.TSJYBXZXF) },
      generalElective: { required: toNum(audit.TSJYXXYQXF), earned: toNum(audit.TSJYXXZXF) },
      foundationRequired: { required: toNum(audit.JCJYBXYQXF), earned: toNum(audit.JCJYBXZXF) },
      foundationElective: { required: toNum(audit.JCJYXXYQXF), earned: toNum(audit.JCJYXXZXF) },
      majorRequired: { required: toNum(audit.ZYJYBXYQXF), earned: toNum(audit.ZYJYBXZXF) },
      majorElective: { required: toNum(audit.ZYJYXXYQXF), earned: toNum(audit.ZYJYXXZXF) },
      totalRequired: { required: toNum(audit.BXYQXF), earned: toNum(audit.BXYXXF) },
      totalElective: { required: toNum(audit.XXYQXF), earned: toNum(audit.XXYXXF) }
    } : null
  } : null;

  const categories = (Array.isArray(groups) ? groups : [])
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const parent = trimOrNull(row.FKZH);
      const groupTypeCode = trimOrNull(row.KZLXDM);
      return {
        groupId: trimOrNull(row.KZH),
        parentGroupId: parent === '-1' ? null : parent,
        categoryCode: trimOrNull(row.KCLBDM),
        categoryName: trimOrNull(row.KZM),
        groupType: groupTypeCode === '02' ? '平台' : (groupTypeCode === '01' ? '课组' : groupTypeCode),
        requiredCredits: toNum(row.YQXF),
        earnedCredits: toNum(row.WCXF),
        enrolledCredits: toNum(row.XKXF),
        passed: row.SFTG === '1',
        completedCourses: toNum(row.WCMS),
        requiredCourses: toNum(row.YQMS),
        selectableCourses: toNum(row.KXKCS)
      };
    });

  return {
    cultureType,
    term,
    overview,
    categories
  };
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
