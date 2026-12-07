import { upstreamChanged } from '../lib/errors.js';
import { JWXT_ORIGIN, resolveStudentId } from '../lib/jwxt.js';
import { parseJnuProfileRow, sanitizeProfileRaw } from '../parsers/profile-parser.js';

const APP_NAME = 'xjxxbg';
const REFERER = `${JWXT_ORIGIN}/jwapp/sys/${APP_NAME}/*default/index.do#/xsxxbgsq`;
const PROFILE_PATH = `/jwapp/sys/${APP_NAME}/modules/xsxxbgsq/cxxsjbxx.do`;

export async function viewProfile(client, { raw = false } = {}) {
  const studentId = await resolveStudentId(client);
  const payload = await client.postForm(
    PROFILE_PATH,
    { XH: studentId },
    { referer: REFERER, skipCaptureGuard: true }
  );
  const rows = extractRows(payload, 'cxxsjbxx');
  if (!Array.isArray(rows)) {
    throw upstreamChanged('cxxsjbxx.do did not return datas.cxxsjbxx.rows.', {
      keys: Object.keys(payload?.datas ?? payload ?? {})
    });
  }
  const row = rows[0] ?? null;
  return {
    profile: parseJnuProfileRow(row),
    academicWarnings: [],
    ...(raw ? { raw: sanitizeProfileRaw(row) } : {})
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
