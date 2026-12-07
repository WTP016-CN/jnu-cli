export const SENSITIVE_RAW_FIELDS = new Set([
  'SFZJH',
  'GATQSFZJH',
  'KSH',
  'BSKSH',
  'JTDZ',
  'JTYB',
  'JTDZQH',
  'CSRQ',
  'SJH',
  'LXDH',
  'JTDH',
  'SSDH',
  'YHZH',
  'YKTKH',
  'QQH',
  'WXH',
  'DZXX',
  'JJLXR',
  'JJLXFS',
  'ZXTXDZ',
  'ZSDZ'
]);

/**
 * Redact personal contact and national ID fields from raw JWXT profile rows.
 */
export function sanitizeProfileRaw(row) {
  if (!row || typeof row !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (SENSITIVE_RAW_FIELDS.has(key) && value !== null && value !== undefined && String(value).trim() !== '') {
      out[key] = '<redacted>';
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Parse a JNU `xjxxbg/modules/xsxxbgsq/cxxsjbxx.do` row into a normalized
 * academic profile without exposing national IDs, addresses, or phone numbers.
 */
export function parseJnuProfileRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    studentNumber: trimOrNull(row.XH ?? row.XSBH),
    name: trimOrNull(row.XM),
    namePinyin: trimOrNull(row.XMPY),
    gender: trimOrNull(row.XBDM_DISPLAY),
    grade: trimOrNull(row.XZNJ ?? row.RXNJ),
    gradeLabel: trimOrNull(row.XZNJ_DISPLAY ?? row.RXNJ_DISPLAY),
    college: trimOrNull(row.YXDM_DISPLAY),
    managedCollege: trimOrNull(row.TGYXDM_DISPLAY),
    majorCode: trimOrNull(row.ZYDM),
    major: trimOrNull(row.ZYDM_DISPLAY),
    majorDirection: trimOrNull(row.ZYFXDM_DISPLAY),
    className: trimOrNull(row.BJMC),
    campus: trimOrNull(row.XXXQDM_DISPLAY),
    schoolSystem: trimOrNull(row.XZ),
    educationLevel: trimOrNull(row.PYCCDM_DISPLAY),
    studyMode: trimOrNull(row.XXXSDM_DISPLAY),
    studentCategory: trimOrNull(row.XSLBDM_DISPLAY),
    degreeName: trimOrNull(row.ZXXWDM_DISPLAY ?? row.SYXWDM_DISPLAY),
    enrollmentDate: trimOrNull(row.RXNY),
    expectedGraduationDate: trimOrNull(row.YJBYRQ),
    status: trimOrNull(row.XJZTDM_DISPLAY),
    inSchool: toBool(row.SFZX ?? row.SFZX_DISPLAY),
    registered: toBool(row.SFZJ ?? row.SFZJ_DISPLAY)
  };
}

function trimOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

function toBool(value) {
  const text = trimOrNull(value);
  if (text === null) return null;
  const lower = text.toLowerCase();
  if (['1', 'true', '是'].includes(lower)) return true;
  if (['0', 'false', '否'].includes(lower)) return false;
  return null;
}
