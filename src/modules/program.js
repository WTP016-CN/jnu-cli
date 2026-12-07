import { upstreamChanged } from '../lib/errors.js';
import { JWXT_ORIGIN, ensureJwxtRole, resolveStudentId } from '../lib/jwxt.js';
import {
  parseJnuProgramBasic,
  parseJnuProgramCourseGroups,
  parseJnuProgramGroups,
  parseJnuProgramListRows
} from '../parsers/program-parser.js';

const XYWC_REFERER = `${JWXT_ORIGIN}/jwapp/sys/xywccx/*default/index.do#/xywccx`;
const QXFA_REFERER = `${JWXT_ORIGIN}/jwapp/sys/qxfacx/*default/index.do#/pyfacx`;
const PERSONAL_PROGRAM_PATH = '/jwapp/sys/xywccx/modules/xywccx/grpyfacx.do';
const PROGRAM_LIST_PATH = '/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do';
const PROGRAM_DETAIL_PATH = '/jwapp/sys/jwpubapp/modules/pyfa/qxpyfacx.do';
const PROGRAM_GROUPS_PATH = '/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do';
const PROGRAM_COURSES_PATH = '/jwapp/sys/jwpubapp/modules/pyfa/kzkccx.do';

export async function viewProgram(client, { programId: programIdOption, category, search, raw = false } = {}) {
  let main = null;
  let programId = programIdOption ? String(programIdOption).trim() : null;

  if (!programId) {
    if (process.env.JNU_BACKEND !== 'mock' && client.hasSession()) {
      await ensureJwxtRole(client, ['xywccx']);
    }
    const studentId = await resolveStudentId(client);
    const personalPayload = await client.postForm(
      PERSONAL_PROGRAM_PATH,
      { XH: studentId },
      { referer: XYWC_REFERER, skipCaptureGuard: true }
    );
    const personalRows = extractRows(personalPayload, 'grpyfacx');
    if (!Array.isArray(personalRows)) {
      throw upstreamChanged('grpyfacx.do did not return datas.grpyfacx.rows.', {
        keys: Object.keys(personalPayload?.datas ?? personalPayload ?? {})
      });
    }
    main = personalRows[0] ?? null;
    programId = main?.PYFADM ? String(main.PYFADM).trim() : null;
  }

  let basicRow = null;
  let groupRows = [];
  let courseRows = [];
  let basic = null;
  let creditRequirements = [];
  let courseGroups = {};

  if (programId) {
    if (process.env.JNU_BACKEND !== 'mock' && client.hasSession()) {
      await ensureJwxtRole(client, ['qxfacx']);
    }

    const basicPayload = await client.postForm(
      PROGRAM_DETAIL_PATH,
      { PYFADM: programId },
      { referer: QXFA_REFERER, skipCaptureGuard: true }
    );
    const basicRows = extractRows(basicPayload, 'qxpyfacx');
    if (!Array.isArray(basicRows)) {
      throw upstreamChanged('qxpyfacx.do did not return datas.qxpyfacx.rows.', {
        keys: Object.keys(basicPayload?.datas ?? basicPayload ?? {})
      });
    }
    basicRow = basicRows[0] ?? null;

    const groupsPayload = await client.postForm(
      PROGRAM_GROUPS_PATH,
      { PYFADM: programId },
      { referer: QXFA_REFERER, skipCaptureGuard: true }
    );
    groupRows = extractRows(groupsPayload, 'kzcx');
    if (!Array.isArray(groupRows)) {
      throw upstreamChanged('kzcx.do did not return datas.kzcx.rows.', {
        keys: Object.keys(groupsPayload?.datas ?? groupsPayload ?? {})
      });
    }

    const coursesPayload = await client.postForm(
      PROGRAM_COURSES_PATH,
      { PYFADM: programId },
      { referer: QXFA_REFERER, skipCaptureGuard: true }
    );
    courseRows = extractRows(coursesPayload, 'kzkccx');
    if (!Array.isArray(courseRows)) {
      throw upstreamChanged('kzkccx.do did not return datas.kzkccx.rows.', {
        keys: Object.keys(coursesPayload?.datas ?? coursesPayload ?? {})
      });
    }

    basic = parseJnuProgramBasic(basicRow);
    creditRequirements = parseJnuProgramGroups(groupRows);
    courseGroups = parseJnuProgramCourseGroups(courseRows, { category, search, groupMeta: groupRows });
  }

  const totalCourses = Object.values(courseGroups).reduce((sum, group) => sum + (group?.count ?? 0), 0);
  const student = main ? {
    studentNumber: main.XH ?? null,
    grade: main.XZNJ ?? basic?.grade ?? null,
    college: basic?.collegeName ?? null,
    professionCode: main.ZYDM ?? basic?.professionCode ?? null,
    professionName: basic?.professionName ?? null,
    programId,
    programName: main.PYFAMC ?? basic?.name ?? null,
    studyType: main.XDLXDM_DISPLAY ?? basic?.studyType ?? null
  } : null;

  return {
    student,
    basic,
    creditRequirements,
    totalCourses,
    courseGroups,
    ...(raw ? { raw: { main, basic: basicRow, groups: groupRows, courses: courseRows } } : {})
  };
}

export async function searchPrograms(client, {
  name,
  grade,
  college,
  major,
  page = 1,
  limit = 12,
  raw = false
} = {}) {
  const collegeText = college ? String(college).trim() : '';
  const majorText = major ? String(major).trim() : '';
  const collegeIsCode = /^\d+$/.test(collegeText);
  const majorIsCode = /^[0-9A-Za-z]+$/.test(majorText);

  const querySetting = [
    { name: 'FAZTDM', caption: '', builder: 'equal', linkOpt: 'AND', value: '99' }
  ];
  if (name) {
    querySetting.push({ name: 'PYFAMC', builder: 'include', linkOpt: 'AND', value: String(name).trim() });
  }
  if (grade) {
    querySetting.push({ name: 'NJDM', builder: 'equal', linkOpt: 'AND', value: String(grade).trim().replace(/级$/, '') });
  }
  if (collegeText && collegeIsCode) {
    querySetting.push({ name: 'DWDM', builder: 'equal', linkOpt: 'AND', value: collegeText });
  }
  if (majorText && majorIsCode) {
    querySetting.push({ name: 'ZYDM', builder: 'equal', linkOpt: 'AND', value: majorText });
  }

  const needsClientFilter = Boolean((collegeText && !collegeIsCode) || (majorText && !majorIsCode));
  const fetchPageSize = needsClientFilter ? Math.min(Math.max(limit, 100), 100) : limit;

  const payload = await client.postForm(PROGRAM_LIST_PATH, {
    querySetting: JSON.stringify(querySetting),
    '*order': '-NJDM,+DWDM,+ZYDM',
    pageSize: String(fetchPageSize),
    pageNumber: String(page)
  }, {
    referer: QXFA_REFERER,
    skipCaptureGuard: true
  });

  const moduleData = payload?.qxpyfacxzl ?? payload?.datas?.qxpyfacxzl ?? null;
  const rows = extractRows(payload, 'qxpyfacxzl');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('qxpyfacxzl.do did not return datas.qxpyfacxzl.rows.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }

  let parsed = parseJnuProgramListRows(rows);
  if (collegeText && !collegeIsCode) {
    const needle = collegeText.toLowerCase();
    parsed = parsed.filter((item) => String(item.college ?? '').toLowerCase().includes(needle));
  }
  if (majorText && !majorIsCode) {
    const needle = majorText.toLowerCase();
    parsed = parsed.filter((item) =>
      String(item.majorName ?? '').toLowerCase().includes(needle)
      || String(item.majorCode ?? '').toLowerCase().includes(needle));
  }

  const programs = parsed.slice(0, limit);
  const totalSize = moduleData?.totalSize;
  const total = needsClientFilter
    ? parsed.length
    : (typeof totalSize === 'number' && totalSize >= 0 ? totalSize : programs.length);

  return {
    page,
    limit,
    total,
    count: programs.length,
    programs,
    ...(raw ? { raw: rows } : {})
  };
}

function extractRows(payload, moduleKey) {
  const candidates = [
    moduleKey ? payload?.[moduleKey]?.rows : null,
    moduleKey ? payload?.datas?.[moduleKey]?.rows : null,
    payload?.rows,
    payload?.datas?.rows
  ];
  return candidates.find(Array.isArray) ?? null;
}
