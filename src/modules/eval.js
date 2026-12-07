import { upstreamChanged } from '../lib/errors.js';
import { JWXT_ORIGIN } from '../lib/jwxt.js';
import { parseJnuEvalRows, parseJnuEvalStatus } from '../parsers/eval-parser.js';
import { describeTerm, normalizeTerm, termToSchoolYear } from './term.js';

const APP_NAME = 'wspjyyapp';
const REFERER = `${JWXT_ORIGIN}/jwapp/sys/${APP_NAME}/*default/index.do#/xspj`;
const TERM_CONFIG_PATH = `/jwapp/sys/${APP_NAME}/modules/xspj/cxxtcs.do`;
const STATS_PATH = `/jwapp/sys/${APP_NAME}/modules/xspj/cxxspjwcqk.do`;
const NOTICE_PATH = `/jwapp/sys/${APP_NAME}/modules/xspj/ggcsts.do`;
const PENDING_LIST_PATH = `/jwapp/sys/${APP_NAME}/modules/xspj/cxdwpj.do`;
const BATCH_PATH = `/jwapp/sys/${APP_NAME}/modules/wj/T_PJGL_PC_QUERY.do`;
const MAX_BATCH_LOOKUPS = 10;

export async function evalStatus(client, { term: termOption, raw = false } = {}) {
  const { term, upstreamTerm } = await resolveEvalTerm(client, termOption);

  const statsPayload = await client.postForm(
    STATS_PATH,
    { XNXQDM: upstreamTerm },
    { referer: REFERER, skipCaptureGuard: true }
  );
  const statsRows = extractRows(statsPayload, 'cxxspjwcqk');
  if (!Array.isArray(statsRows)) {
    throw upstreamChanged('cxxspjwcqk.do did not return datas.cxxspjwcqk.rows.', {
      keys: Object.keys(statsPayload?.datas ?? statsPayload ?? {})
    });
  }

  const noticePayload = await client.postForm(
    NOTICE_PATH,
    {},
    { referer: REFERER, skipCaptureGuard: true }
  );
  const noticeRows = extractRows(noticePayload, 'ggcsts');
  const statsRow = statsRows[0] ?? null;
  const noticeRow = noticeRows?.[0] ?? null;

  const parsed = parseJnuEvalStatus({
    statsRow,
    noticeRow,
    term,
    termLabel: describeTerm(term)
  });

  return {
    ...parsed,
    ...(raw ? { raw: { stats: statsRow, notice: noticeRow } } : {})
  };
}

export async function listEvaluations(client, { term: termOption, raw = false } = {}) {
  const { term, upstreamTerm } = await resolveEvalTerm(client, termOption);

  const listPayload = await client.postForm(PENDING_LIST_PATH, {
    XNXQDM: upstreamTerm,
    PGLXDM: '05',
    SFPG: '0',
    SFKF: '1',
    SFFB: '1'
  }, {
    referer: REFERER,
    skipCaptureGuard: true
  });
  const rows = extractRows(listPayload, 'cxdwpj');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('cxdwpj.do did not return datas.cxdwpj.rows.', {
      keys: Object.keys(listPayload?.datas ?? listPayload ?? {})
    });
  }

  const batchIds = [...new Set(
    rows
      .map((row) => (row?.PCDM ? String(row.PCDM).trim() : null))
      .filter(Boolean)
  )].slice(0, MAX_BATCH_LOOKUPS);

  const batchMap = new Map();
  const batches = [];
  for (const batchId of batchIds) {
    const batchPayload = await client.postForm(
      BATCH_PATH,
      { PCDM: batchId },
      { referer: REFERER, skipCaptureGuard: true }
    );
    const batchRows = extractRows(batchPayload, 'T_PJGL_PC_QUERY');
    const batchRow = batchRows?.[0] ?? null;
    if (batchRow) {
      batchMap.set(batchId, batchRow);
      batches.push(batchRow);
    }
  }

  const evaluations = parseJnuEvalRows(rows, { batchMap });
  return {
    term,
    termLabel: describeTerm(term),
    count: evaluations.length,
    evaluations,
    ...(raw ? { raw: { rows, batches } } : {})
  };
}

async function resolveEvalTerm(client, termOption) {
  const requested = normalizeTerm(termOption);
  let upstreamTerm;
  if (requested === 'current') {
    const setting = [
      { name: 'CSDM', value: 'PJGLPJSJ', builder: 'equal', linkOpt: 'AND' },
      { name: 'ZCSDM', value: 'PJXNXQ', builder: 'm_value_equal', linkOpt: 'AND' }
    ];
    const payload = await client.postForm(
      TERM_CONFIG_PATH,
      { setting: JSON.stringify(setting) },
      { referer: REFERER, skipCaptureGuard: true }
    );
    const rows = extractRows(payload, 'cxxtcs');
    const csza = rows?.[0]?.CSZA;
    if (!csza || String(csza).trim() === '') {
      throw upstreamChanged('wspjyyapp cxxtcs.do did not return PJXNXQ CSZA.', {
        keys: Object.keys(payload?.datas ?? payload ?? {})
      });
    }
    upstreamTerm = String(csza).trim();
  } else {
    const parsed = termToSchoolYear(requested);
    upstreamTerm = `${parsed.schoolYear}-${parsed.semester}`;
  }

  return {
    term: toDisplayTerm(upstreamTerm),
    upstreamTerm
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
