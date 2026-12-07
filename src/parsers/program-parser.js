/**
 * Parse JNU `qxfacx/modules/pyfacxepg/qxpyfacxzl.do` training program summary rows.
 */
export function parseJnuProgramListRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      programId: trimOrNull(row.PYFADM),
      programName: trimOrNull(row.PYFAMC),
      grade: trimOrNull(row.NJDM),
      gradeLabel: trimOrNull(row.NJDM_DISPLAY),
      collegeCode: trimOrNull(row.DWDM),
      college: trimOrNull(row.DWDM_DISPLAY),
      majorCode: trimOrNull(row.ZYDM),
      majorName: trimOrNull(row.ZYDM_DISPLAY),
      majorDirection: trimOrNull(row.ZYFXDM_DISPLAY),
      studyType: trimOrNull(row.XDLXDM_DISPLAY),
      educationLevel: trimOrNull(row.PYCCDM_DISPLAY),
      degreeName: trimOrNull(row.XWDM_DISPLAY),
      schoolSystem: toNum(row.XZNX),
      minGraduationCredits: toNum(row.ZSYQXF)
    }));
}

/**
 * Parse JNU `jwpubapp/modules/pyfa/qxpyfacx.do` program overview row.
 */
export function parseJnuProgramBasic(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: trimOrNull(row.PYFADM),
    name: trimOrNull(row.PYFAMC),
    grade: trimOrNull(row.NJDM),
    collegeName: trimOrNull(row.DWDM_DISPLAY),
    professionCode: trimOrNull(row.ZYDM),
    professionName: trimOrNull(row.ZYDM_DISPLAY),
    majorDirection: trimOrNull(row.ZYFXDM_DISPLAY),
    schoolSystem: toNum(row.XZNX),
    educationLevel: trimOrNull(row.PYCCDM_DISPLAY),
    studyType: trimOrNull(row.XDLXDM_DISPLAY),
    degreeName: trimOrNull(row.XWDM_DISPLAY),
    minGraduationCredits: toNum(row.ZSYQXF),
    objective: trimOrNull(row.PYMB),
    requirements: trimOrNull(row.XDYQ),
    coreCourses: trimOrNull(row.ZGKC),
    majorExperiments: trimOrNull(row.ZYZYSY)
  };
}

/**
 * Parse JNU `jwpubapp/modules/pyfa/kzcx.do` course-group requirements.
 */
export function parseJnuProgramGroups(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const parent = trimOrNull(row.FKZH);
      return {
        groupId: trimOrNull(row.KZH),
        parentGroupId: parent === '-1' ? null : parent,
        categoryName: trimOrNull(row.KZM),
        categoryCode: trimOrNull(row.KCLBDM),
        categoryLabel: trimOrNull(row.KCLBDM_DISPLAY),
        groupType: trimOrNull(row.KZLXDM_DISPLAY),
        courseNature: trimOrNull(row.KCXZDM_DISPLAY),
        requiredCredits: toNum(row.ZSXDXF),
        totalCredits: toNum(row.KCZXF),
        courseCount: toNum(row.KCZMS),
        totalHours: toNum(row.KCZXS)
      };
    });
}

/**
 * Parse and group JNU `jwpubapp/modules/pyfa/kzkccx.do` program courses.
 */
export function parseJnuProgramCourseGroups(rows, { category, search, groupMeta = [] } = {}) {
  if (!Array.isArray(rows)) return {};
  const groupCodeMap = new Map();
  for (const meta of Array.isArray(groupMeta) ? groupMeta : []) {
    const groupId = trimOrNull(meta?.KZH ?? meta?.groupId);
    const categoryCode = trimOrNull(meta?.KCLBDM ?? meta?.categoryCode);
    if (groupId && categoryCode) groupCodeMap.set(groupId, categoryCode);
  }

  const categoryNeedle = category ? String(category).trim().toLowerCase() : null;
  const searchNeedle = search ? String(search).trim().toLowerCase() : null;
  const grouped = {};

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const groupId = trimOrNull(row.KZH);
    const categoryName = trimOrNull(row.KZM);
    const categoryCode = groupCodeMap.get(groupId) ?? null;

    if (categoryNeedle) {
      const candidates = [categoryName, groupId, categoryCode]
        .filter(Boolean)
        .map((val) => val.toLowerCase());
      if (!candidates.some((val) => val === categoryNeedle || val.includes(categoryNeedle))) {
        continue;
      }
    }

    const course = {
      courseCode: trimOrNull(row.KCH),
      courseName: trimOrNull(row.KCM),
      groupId,
      categoryName,
      categoryCode,
      courseNature: trimOrNull(row.KCXZDM_DISPLAY),
      credit: toNum(row.XF),
      totalHours: toNum(row.XS),
      lectureHours: toNum(row.KTJSXS),
      labHours: toNum(row.SYXS),
      practiceHours: toNum(row.KCSJXS),
      department: trimOrNull(row.KKDWDM_DISPLAY),
      examType: trimOrNull(row.KSLXDM_DISPLAY),
      suggestedTerm: trimOrNull(row.XNXQ_DISPLAY ?? row.XNXQ),
      suggestedSemesterIndex: toNum(row.XDXQ),
      isCore: row.SFZGKC === '1' || row.SFZGKC === 1 || row.SFZGKC_DISPLAY === '是'
    };

    if (searchNeedle) {
      const nameMatch = String(course.courseName ?? '').toLowerCase().includes(searchNeedle);
      const codeMatch = String(course.courseCode ?? '').toLowerCase().includes(searchNeedle);
      if (!nameMatch && !codeMatch) continue;
    }

    const groupKey = categoryName || groupId || '未分组';
    if (!grouped[groupKey]) {
      grouped[groupKey] = {
        groupId,
        count: 0,
        courses: []
      };
    }
    grouped[groupKey].courses.push(course);
    grouped[groupKey].count += 1;
  }

  return grouped;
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
