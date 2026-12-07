import { upstreamChanged } from '../lib/errors.js';
import { JWXT_BASE, JWXT_ORIGIN, resolveStudentId } from '../lib/jwxt.js';
import { notCaptured } from '../lib/not-captured.js';
import { parseJnuCompletionSummary } from '../parsers/completion-parser.js';

const APP_NAME = 'xywccx';
const REFERER = `${JWXT_ORIGIN}/jwapp/sys/${APP_NAME}/*default/index.do#/xywccx`;
const CURRENT_TERM_PATH = `/jwapp/sys/${APP_NAME}/modules/${APP_NAME}/cxdqxnxq.do`;
const PERSONAL_PROGRAM_PATH = `/jwapp/sys/${APP_NAME}/modules/${APP_NAME}/grpyfacx.do`;
const AUDIT_OVERVIEW_PATH = `/jwapp/sys/${APP_NAME}/modules/${APP_NAME}/cxscfa.do`;
const AUDIT_GROUPS_PATH = `/jwapp/sys/${APP_NAME}/modules/${APP_NAME}/cxscfakz.do`;
const ENROLLED_CREDITS_PATH = `/jwapp/sys/${APP_NAME}/modules/${APP_NAME}/cxfakzyxxfgj.do`;

const LEGACY_MENU_ID = 'jwxsd_kcwcqtj';
const LEGACY_REFERER = `${JWXT_BASE}/mk/gradua/#/completionstatusStu?code=${LEGACY_MENU_ID}`;
const LEGACY_BASE = '/gradua-degree/graduatemsg/studentsGraduationExamination';

export async function completionSummary(client, { cultureType = '01', raw = false } = {}) {
  const studentId = await resolveStudentId(client);

  const termPayload = await client.postForm(CURRENT_TERM_PATH, {}, {
    referer: REFERER,
    skipCaptureGuard: true
  });
  const termRows = extractRows(termPayload, 'cxdqxnxq');
  const upstreamTerm = termRows?.[0]?.DM ? String(termRows[0].DM).trim() : null;
  if (!upstreamTerm) {
    throw upstreamChanged('cxdqxnxq.do did not return current DM.', {
      keys: Object.keys(termPayload?.datas ?? termPayload ?? {})
    });
  }
  const displayTerm = toDisplayTerm(upstreamTerm);

  const personalPayload = await client.postForm(
    PERSONAL_PROGRAM_PATH,
    { XH: studentId },
    { referer: REFERER, skipCaptureGuard: true }
  );
  const personalRows = extractRows(personalPayload, 'grpyfacx');
  if (!Array.isArray(personalRows)) {
    throw upstreamChanged('grpyfacx.do did not return datas.grpyfacx.rows.', {
      keys: Object.keys(personalPayload?.datas ?? personalPayload ?? {})
    });
  }
  const personal = personalRows.find((row) => String(row?.XDLXDM ?? '') === String(cultureType))
    ?? personalRows[0]
    ?? null;

  let audit = null;
  let groups = [];
  let enrolledCredits = null;

  if (personal?.PYFADM) {
    const auditPayload = await client.postForm(AUDIT_OVERVIEW_PATH, {
      XH: studentId,
      PYFADM: personal.PYFADM,
      BYNJDM: '-',
      SCLBDM: '04'
    }, {
      referer: REFERER,
      skipCaptureGuard: true
    });
    const auditRows = extractRows(auditPayload, 'cxscfa');
    if (!Array.isArray(auditRows)) {
      throw upstreamChanged('cxscfa.do did not return datas.cxscfa.rows.', {
        keys: Object.keys(auditPayload?.datas ?? auditPayload ?? {})
      });
    }
    audit = auditRows[0] ?? null;

    if (audit) {
      const groupsPayload = await client.postForm(AUDIT_GROUPS_PATH, {
        XH: studentId,
        PYFADM: personal.PYFADM,
        BYNJDM: '-',
        SCLBDM: '04',
        XNXQDM: upstreamTerm
      }, {
        referer: REFERER,
        skipCaptureGuard: true
      });
      const groupRows = extractRows(groupsPayload, 'cxscfakz');
      if (!Array.isArray(groupRows)) {
        throw upstreamChanged('cxscfakz.do did not return datas.cxscfakz.rows.', {
          keys: Object.keys(groupsPayload?.datas ?? groupsPayload ?? {})
        });
      }
      groups = groupRows;

      const enrolledPayload = await client.postForm(ENROLLED_CREDITS_PATH, {
        XH: studentId,
        PYFADM: personal.PYFADM,
        BYNJDM: '-',
        SCLBDM: '04',
        XNXQDM: upstreamTerm
      }, {
        referer: REFERER,
        skipCaptureGuard: true
      });
      const enrolledRows = extractRows(enrolledPayload, 'cxfakzyxxfgj');
      enrolledCredits = toNum(enrolledRows?.[0]?.XKXF);
    }
  }

  const summary = parseJnuCompletionSummary({
    personal,
    audit,
    groups,
    enrolledCredits,
    cultureType,
    term: displayTerm
  });

  return {
    ...summary,
    ...(raw ? { raw: { personal, audit, groups } } : {})
  };
}

export async function completionCourses(client, {
  cultureType = '01',
  category,
  search,
  limit = 100,
  raw = false
} = {}) {
  if (process.env.JNU_BACKEND !== 'mock') {
    throw notCaptured(
      'completion courses',
      'Open "学业完成查询" and click into a course group ("查看详情") during `jnu-cli dev capture` to capture per-course audit details.'
    );
  }

  const data = await client.post(`${LEGACY_BASE}/studentCourse`, {
    pageNo: 1,
    pageSize: Math.max(limit, 200),
    total: true,
    param: {
      cultureTypeCode: cultureType,
      ...(category ? { courseCategoryNumber: category } : {})
    }
  }, {
    menuId: LEGACY_MENU_ID,
    referer: LEGACY_REFERER
  });

  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const mapped = rows
    .map((row) => ({
      courseCode: row.courseNumber ?? null,
      courseName: row.courseName ?? null,
      categoryCode: row.courseCategoryNumber ?? null,
      categoryName: row.courseCategoryName ?? null,
      terms: row.acadYearSemester ?? null,
      credit: toNum(row.credit ?? row.courseCredit ?? row.scoCredit),
      score: row.score ?? row.scoFinalScore ?? row.finalScore ?? null,
      gradePoint: toNum(row.point ?? row.scoPoint ?? row.gradePoint),
      status: row.completeStatusName ?? row.completeStatus ?? row.whetherPass ?? null
    }))
    .filter((item) => !keyword
      || String(item.courseName ?? '').toLowerCase().includes(keyword)
      || String(item.courseCode ?? '').toLowerCase().includes(keyword));

  const sliced = mapped.slice(0, limit);
  return {
    total: data?.total ?? rows.length,
    count: sliced.length,
    courses: sliced,
    ...(raw ? { raw: rows.slice(0, limit) } : {})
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

function toDisplayTerm(term) {
  const match = String(term).match(/^(\d{4})-\d{4}-([1-3])$/);
  return match ? `${match[1]}-${match[2]}` : String(term);
}

function toNum(value) {
  const num = Number(value);
  return Number.isFinite(num) && value !== null && value !== undefined && value !== '' ? num : null;
}
