import { upstreamChanged } from '../lib/errors.js';
import { JWXT_ORIGIN } from '../lib/jwxt.js';
import { parseJnuCatalogRows } from '../parsers/catalog-parser.js';
import { describeTerm, normalizeTerm, termToSchoolYear } from './term.js';

const APP_NAME = 'kcbcx';
const REFERER = `${JWXT_ORIGIN}/jwapp/sys/${APP_NAME}/*default/index.do#/qxkcb`;
const CURRENT_TERM_PATH = `/jwapp/sys/${APP_NAME}/modules/bjkcb/dqxnxq.do`;
const CATALOG_PATH = `/jwapp/sys/${APP_NAME}/modules/qxkcb/qxfbkccx.do`;

export async function searchCatalog(client, {
  term: termOption,
  name,
  code,
  teacher,
  department,
  campus,
  page = 1,
  limit = 20,
  raw = false
} = {}) {
  const { term: displayTerm, upstreamTerm } = await resolveCatalogTerm(client, termOption);
  const deptText = department ? String(department).trim() : '';
  const campusText = campus ? String(campus).trim() : '';
  const deptIsCode = /^\d+$/.test(deptText);
  const campusIsCode = /^\d+$/.test(campusText);

  const querySetting = [
    { name: 'XNXQDM', value: upstreamTerm, linkOpt: 'and', builder: 'equal' },
    [
      { name: 'RWZTDM', value: '1', linkOpt: 'and', builder: 'equal' },
      { name: 'RWZTDM', linkOpt: 'or', builder: 'isNull' }
    ]
  ];
  if (name) querySetting.push({ name: 'KCM', value: String(name).trim(), linkOpt: 'and', builder: 'include' });
  if (code) querySetting.push({ name: 'KCH', value: String(code).trim(), linkOpt: 'and', builder: 'include' });
  if (teacher) querySetting.push({ name: 'SKJS', value: String(teacher).trim(), linkOpt: 'and', builder: 'include' });
  if (deptText && deptIsCode) querySetting.push({ name: 'KKDWDM', value: deptText, linkOpt: 'and', builder: 'equal' });
  if (campusText && campusIsCode) querySetting.push({ name: 'XXXQDM', value: campusText, linkOpt: 'and', builder: 'equal' });

  const needsClientFilter = Boolean((deptText && !deptIsCode) || (campusText && !campusIsCode));
  const fetchPageSize = needsClientFilter ? Math.min(Math.max(limit, 100), 100) : limit;

  const payload = await client.postForm(CATALOG_PATH, {
    querySetting: JSON.stringify(querySetting),
    '*order': '+KKDWDM,+KCH,+KXH',
    pageSize: String(fetchPageSize),
    pageNumber: String(page)
  }, {
    referer: REFERER,
    skipCaptureGuard: true
  });

  const moduleData = extractModuleData(payload, 'qxfbkccx');
  const rows = extractRows(payload, 'qxfbkccx');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('qxfbkccx.do did not return datas.qxfbkccx.rows.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }

  let parsed = parseJnuCatalogRows(rows, { term: displayTerm });
  if (deptText && !deptIsCode) {
    const needle = deptText.toLowerCase();
    parsed = parsed.filter((item) => String(item.department ?? '').toLowerCase().includes(needle));
  }
  if (campusText && !campusIsCode) {
    const needle = campusText.toLowerCase();
    parsed = parsed.filter((item) => String(item.campus ?? '').toLowerCase().includes(needle));
  }

  const courses = parsed.slice(0, limit);
  const totalSize = moduleData?.totalSize;
  const total = needsClientFilter
    ? parsed.length
    : (typeof totalSize === 'number' && totalSize >= 0 ? totalSize : courses.length);

  return {
    term: displayTerm,
    termLabel: describeTerm(displayTerm),
    page,
    limit,
    total,
    count: courses.length,
    courses,
    ...(raw ? { raw: rows } : {})
  };
}

async function resolveCatalogTerm(client, termOption) {
  const requested = normalizeTerm(termOption);
  let upstreamTerm;
  if (requested === 'current') {
    const payload = await client.postForm(CURRENT_TERM_PATH, {}, {
      referer: REFERER,
      skipCaptureGuard: true
    });
    const rows = extractRows(payload, 'dqxnxq');
    const dm = rows?.[0]?.DM ?? rows?.[0]?.XNXQDM;
    if (!dm || String(dm).trim() === '') {
      throw upstreamChanged('kcbcx dqxnxq.do did not return current DM.', {
        keys: Object.keys(payload?.datas ?? payload ?? {})
      });
    }
    upstreamTerm = String(dm).trim();
  } else {
    const parsed = termToSchoolYear(requested);
    upstreamTerm = `${parsed.schoolYear}-${parsed.semester}`;
  }
  return {
    term: toDisplayTerm(upstreamTerm),
    upstreamTerm
  };
}

function extractModuleData(payload, moduleKey) {
  return payload?.[moduleKey] ?? payload?.datas?.[moduleKey] ?? null;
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
