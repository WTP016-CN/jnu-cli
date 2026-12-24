import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { invalidArgument, upstreamChanged } from '../lib/errors.js';
import { JWXT_ORIGIN, ensureJwxtRole, resolveStudentId } from '../lib/jwxt.js';
import {
  extractJnuExamWeeks,
  matchExamWeekType,
  parseJnuDeferredConfig,
  parseJnuDeferredExamRows,
  parseJnuExamRows
} from '../parsers/exam-parser.js';
import { buildExamIcs } from '../parsers/ics.js';
import { describeTerm, normalizeTerm, termToSchoolYear } from './term.js';

const APP_NAME = 'studentWdksapApp';
const REFERER = `${JWXT_ORIGIN}/jwapp/sys/${APP_NAME}/*default/index.do#/wdksap`;
const CURRENT_TERM_PATH = `/jwapp/sys/${APP_NAME}/modules/wdksap/dqxnxq.do`;
const EXAM_LIST_PATH = `/jwapp/sys/${APP_NAME}/WdksapController/cxxsksap.do`;

const HKSQ_APP = 'hksq';
const HKSQ_REFERER = `${JWXT_ORIGIN}/jwapp/sys/${HKSQ_APP}/*default/index.do#/hksq`;
const HKSQ_CONFIG_PATH = `/jwapp/sys/${HKSQ_APP}/modules/hksq/cxcs.do`;
const HKSQ_LIST_PATH = `/jwapp/sys/${HKSQ_APP}/modules/hksq/hksqcx.do`;

export async function listExamWeeks(client, { term: termOption } = {}) {
  const { term, upstreamTerm } = await resolveExamQuery(client, termOption);
  const rows = await fetchExamRows(client, upstreamTerm);
  const examWeeks = extractJnuExamWeeks(rows);
  return {
    term,
    termLabel: describeTerm(term),
    count: examWeeks.length,
    examWeeks
  };
}

export async function listExams(client, { term: termOption, type, weekId, raw } = {}) {
  const { term, upstreamTerm } = await resolveExamQuery(client, termOption);
  const rows = await fetchExamRows(client, upstreamTerm);
  const allWeeks = extractJnuExamWeeks(rows);
  const targetWeeks = allWeeks
    .filter((week) => !weekId || String(week.examWeekId) === String(weekId))
    .filter((week) => matchExamWeekType(week, type));

  if ((weekId || type) && targetWeeks.length === 0) {
    throw invalidArgument(`No exam week matched ${weekId ? `id ${weekId}` : `type ${type}`} in ${term}.`, {
      available: allWeeks
    });
  }

  const exams = parseJnuExamRows(rows, { term })
    .filter((entry) => !weekId || String(entry.examWeekId) === String(weekId))
    .filter((entry) => matchExamWeekType(entry, type));

  return {
    term,
    termLabel: describeTerm(term),
    examWeeks: targetWeeks,
    count: exams.length,
    exams,
    ...(raw ? { raw: rows } : {})
  };
}

export async function exportExamsIcs(client, { term: termOption, type, weekId, alarm, out } = {}) {
  if (out !== undefined && String(out).trim() === '') {
    throw invalidArgument('--out must be a non-empty file path.');
  }

  const result = await listExams(client, { term: termOption, type, weekId });
  const calendarName = type ? `JNU ${result.term} ${type}` : `JNU ${result.term} 考试安排`;
  const { ics, eventCount, skipped } = buildExamIcs(result.exams, {
    calendarName,
    alarmMinutes: alarm
  });

  const outFile = out ? resolve(String(out).trim()) : null;
  if (outFile) {
    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(outFile, ics, 'utf8');
  }

  return {
    term: result.term,
    termLabel: result.termLabel,
    examWeeks: result.examWeeks,
    totalExams: result.count,
    eventCount,
    skippedCount: skipped.length,
    ...(skipped.length ? { skipped } : {}),
    ...(Number.isInteger(alarm) && alarm > 0 ? { alarmMinutes: alarm } : {}),
    ...(outFile ? { file: outFile } : { ics })
  };
}

export async function listDeferredExams(client, { term: termOption, limit = 20, raw = false } = {}) {
  const configPayload = await client.postForm(HKSQ_CONFIG_PATH, {
    CSDM: 'HKGL',
    ZCSDM: 'HKCSSZ'
  }, {
    referer: HKSQ_REFERER,
    skipCaptureGuard: true
  });
  const configRows = extractRows(configPayload, 'cxcs');
  const configRow = configRows?.[0] ?? null;
  const windowConfig = parseJnuDeferredConfig(configRow);

  const requestedTerm = normalizeTerm(termOption);
  let upstreamTerm;
  if (requestedTerm === 'current') {
    if (windowConfig.upstreamTerm) {
      upstreamTerm = windowConfig.upstreamTerm;
    } else {
      if (process.env.JNU_BACKEND !== 'mock' && client.hasSession()) {
        await ensureJwxtRole(client, [APP_NAME]);
      }
      upstreamTerm = await fetchCurrentTermForExams(client);
      if (process.env.JNU_BACKEND !== 'mock' && client.hasSession()) {
        await ensureJwxtRole(client, [HKSQ_APP]);
      }
    }
  } else {
    upstreamTerm = toUpstreamTerm(requestedTerm);
  }
  const displayTerm = toDisplayTerm(upstreamTerm);

  const studentId = await resolveStudentId(client);
  const querySetting = [
    { name: 'XNXQDM', value: upstreamTerm, linkOpt: 'and', builder: 'equal' },
    { name: 'XH', value: studentId, linkOpt: 'and', builder: 'equal' },
    { name: 'TSYYDM', value: 0, linkOpt: 'and', builder: 'equal' }
  ];

  const payload = await client.postForm(HKSQ_LIST_PATH, {
    querySetting: JSON.stringify(querySetting),
    '*order': '-NJDM,-SQSJ,+YXDM,+ZYDM,+BJDM,+XH,+KKDWDM,+KXH',
    pageSize: String(limit),
    pageNumber: '1'
  }, {
    referer: HKSQ_REFERER,
    skipCaptureGuard: true
  });

  const rows = extractRows(payload, 'hksqcx');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('hksqcx.do did not return datas.hksqcx.rows.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }

  const totalSize = payload?.hksqcx?.totalSize ?? payload?.datas?.hksqcx?.totalSize;
  const applications = parseJnuDeferredExamRows(rows, { term: displayTerm });

  return {
    term: displayTerm,
    termLabel: describeTerm(displayTerm),
    window: windowConfig,
    total: typeof totalSize === 'number' && totalSize >= 0 ? totalSize : applications.length,
    count: applications.length,
    applications,
    ...(raw ? { raw: { config: configRow, rows } } : {})
  };
}

async function resolveExamQuery(client, termOption) {
  const requestedTerm = normalizeTerm(termOption);
  const upstreamTerm = requestedTerm === 'current'
    ? await fetchCurrentTermForExams(client)
    : toUpstreamTerm(requestedTerm);
  const displayTerm = toDisplayTerm(upstreamTerm);
  return { term: displayTerm, upstreamTerm };
}

async function fetchCurrentTermForExams(client) {
  const payload = await client.postForm(CURRENT_TERM_PATH, {}, {
    referer: REFERER,
    skipCaptureGuard: true
  });
  const rows = extractRows(payload, 'dqxnxq');
  const term = rows?.[0]?.DM ?? rows?.[0]?.XNXQDM;
  if (!term || String(term).trim() === '') {
    throw upstreamChanged('dqxnxq.do did not return a current DM/XNXQDM.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }
  return String(term).trim();
}

async function fetchExamRows(client, upstreamTerm) {
  const payload = await client.postForm(EXAM_LIST_PATH, {
    requestParamStr: JSON.stringify({
      XNXQDM: upstreamTerm,
      '*order': '-KSRQ,-KSSJMS'
    })
  }, {
    referer: REFERER,
    skipCaptureGuard: true
  });
  const rows = extractRows(payload, 'cxxsksap');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('cxxsksap.do did not return datas.cxxsksap.rows.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }
  return rows;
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

function toUpstreamTerm(term) {
  const parsed = termToSchoolYear(term);
  return parsed ? `${parsed.schoolYear}-${parsed.semester}` : null;
}

function toDisplayTerm(term) {
  const match = String(term).match(/^(\d{4})-\d{4}-([1-3])$/);
  return match ? `${match[1]}-${match[2]}` : String(term);
}
