import { CliError } from '../lib/errors.js';
import { decodeHtmlEntities, normalizeIsoDate, resolveHttpUrl, stripHtml } from '../lib/html.js';

export const DUTY_PORTAL_URL = 'https://www.jnu.edu.cn/2017sjgdwzbhz/list.psp';
export const DUTY_BASE_URL = 'https://webapi4.jnu.edu.cn/jqzb/';
export const DUTY_LIST_URL = DUTY_BASE_URL;

const NAV_TITLE_PATTERN = /^(?:首页|上一页|下一页|尾页|末页|更多|跳转|第?\d+页|\[\d+\]|\d+)$/;
const SINGLE_DATE_PATTERN = /^\s*20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*$/;

export function buildDutyUnitUrl(unitId) {
  const normalized = String(unitId ?? '').trim();
  if (!/^\d+$/.test(normalized)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid duty unitId "${unitId}".`, {
      hint: 'Pass a numeric unitId from `jnu-cli duty list --available` (for example `--id 2019`), or use `--unit <name>`.'
    });
  }
  return `${DUTY_BASE_URL}getUnits.php?unitId=${normalized}`;
}

export function parseDutyDirectoryHtml(html, { baseUrl = DUTY_BASE_URL } = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    return { title: null, categories: [], units: [] };
  }

  const cleaned = stripHtmlComments(html);
  const titleBlock = cleaned.match(
    /<div\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
  );
  const h2Match = (titleBlock ? titleBlock[1] : cleaned).match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
  const title = h2Match ? stripHtml(h2Match[1]) || null : null;

  const contentNav = extractBalancedDivByClass(cleaned, 'contentNav') ?? cleaned;
  const categories = [];
  const units = [];
  const seenKeys = new Set();

  const sectionRegex = /<h3\b[^>]*>([\s\S]*?)<\/h3>\s*<ul\b[^>]*>([\s\S]*?)<\/ul>/gi;
  let sectionMatch;
  while ((sectionMatch = sectionRegex.exec(contentNav)) !== null) {
    const category = stripHtml(sectionMatch[1]);
    if (category && !categories.includes(category)) {
      categories.push(category);
    }
    const ulHtml = sectionMatch[2];
    for (const liMatch of ulHtml.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
      const liAttrs = liMatch[1] ?? '';
      const liBody = liMatch[2] ?? '';
      const unit = stripHtml(liBody);
      if (!unit) continue;

      const unitId = extractUnitId(liBody);
      const isClickable = /\bon_click\b/i.test(liBody) || /\bid\s*=\s*["']?exits_data["']?/i.test(liAttrs);
      const hasData = Boolean(unitId || isClickable);
      const isImageOnly = !unitId && isClickable;

      const dedupeKey = unitId ? `id:${unitId}` : `${category}\0${unit}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      units.push({
        unitId,
        unit,
        category: category || null,
        hasData,
        ...(isImageOnly ? { isImageOnly: true } : {}),
        detailUrl: unitId ? new URL(`getUnits.php?unitId=${unitId}`, baseUrl).href : null
      });
    }
  }

  return { title, categories, units };
}

export function parseDutyUnitRosterHtml(html, { unitId = null, fallbackUnit = null } = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    return {
      unitId: unitId ? String(unitId) : null,
      unit: fallbackUnit ?? null,
      title: null,
      unitRemark: null,
      entries: []
    };
  }

  const cleaned = stripHtmlComments(html);
  const h2Match = cleaned.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
  const title = h2Match
    ? stripHtml(h2Match[1]).replace(/([\u4e00-\u9fff）)])\s+([\u4e00-\u9fff（(])/g, '$1$2') || null
    : null;
  const spanInH2 = h2Match ? h2Match[1].match(/<span\b[^>]*>([\s\S]*?)<\/span>/i) : null;
  const unit = (spanInH2 ? stripHtml(spanInH2[1]) : '') || fallbackUnit || null;

  const remarkMatch = cleaned.match(
    /<div\b[^>]*>\s*<span\b[^>]*>\s*单位备注\s*[：:]\s*<\/span>([\s\S]*?)<\/div>/i
  );
  const unitRemark = remarkMatch ? stripHtml(remarkMatch[1]) || null : null;

  const entries = parseDutyRosterHtml(cleaned, { defaultUnit: unit });
  return {
    unitId: unitId ? String(unitId) : null,
    unit,
    title,
    unitRemark,
    entries
  };
}

export function parseDutyScheduleListHtml(html, { baseUrl = DUTY_PORTAL_URL } = {}) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const items = [];
  const seenUrls = new Set();

  const blockRegex = /<(li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = blockRegex.exec(html)) !== null) {
    const block = match[2];
    const linkMatch = block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const attrs = linkMatch[1];
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = resolveHttpUrl(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '', baseUrl);
    if (!url || seenUrls.has(url)) continue;

    const titleAttr = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const innerTitle = stripHtml(linkMatch[2]);
    const attrTitle = titleAttr ? decodeHtmlEntities(titleAttr[1] ?? titleAttr[2]).trim() : '';
    const title = (attrTitle.length >= innerTitle.length ? attrTitle : innerTitle) || innerTitle;
    if (!title || NAV_TITLE_PATTERN.test(title)) continue;

    const dateMatch = stripHtml(block).match(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/);
    const date = dateMatch ? normalizeIsoDate(dateMatch[0]) : null;
    if (!date && /\/list\.psp$/i.test(new URL(url).pathname)) continue;

    seenUrls.add(url);
    items.push({
      id: deriveId(url),
      title,
      date,
      url
    });
  }

  items.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))
    || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'zh-CN'));
  return items;
}

export function parseDutyRosterHtml(html, { defaultUnit = null } = {}) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const entries = [];
  const cleaned = stripHtmlComments(html);

  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch;
  while ((tableMatch = tableRegex.exec(cleaned)) !== null) {
    const rows = extractTableGrid(tableMatch[1]);
    if (rows.length < 2) continue;

    const headerIndex = rows.findIndex((row) => detectColumnMap(row) !== null);
    if (headerIndex < 0) continue;
    const colMap = detectColumnMap(rows[headerIndex]);

    for (let r = headerIndex + 1; r < rows.length; r += 1) {
      const row = rows[r];
      if (isRepeatedHeader(row, colMap)) continue;

      const rawIndex = readCell(row, colMap.index);
      const index = rawIndex && /^\d+$/.test(rawIndex) ? Number(rawIndex) : null;
      const rawDate = readCell(row, colMap.date);
      const date = rawDate && SINGLE_DATE_PATTERN.test(rawDate) ? (normalizeIsoDate(rawDate) ?? rawDate) : rawDate;
      const unit = readCell(row, colMap.unit) ?? defaultUnit;
      const teacher = readCell(row, colMap.teacher);
      const phone = readCell(row, colMap.phone);
      const mobile = readCell(row, colMap.mobile);
      const location = readCell(row, colMap.location);
      const leader = readCell(row, colMap.leader);
      const leaderPhone = readCell(row, colMap.leaderPhone);
      const remark = readCell(row, colMap.remark);

      if (!teacher && !phone && !mobile && !location && !leader && !leaderPhone && !(colMap.unit >= 0 && unit)) {
        continue;
      }

      entries.push({
        ...(index !== null ? { index } : {}),
        unit,
        date,
        teacher,
        phone,
        ...(mobile ? { mobile } : {}),
        location,
        ...(leader ? { leader } : {}),
        ...(leaderPhone ? { leaderPhone } : {}),
        ...(remark ? { remark } : {})
      });
    }
  }

  return entries;
}

function extractUnitId(liBody) {
  const inputMatch = liBody.match(/<input\b[^>]*\bvalue\s*=\s*["']?(\d+)["']?[^>]*>/i);
  if (inputMatch) return inputMatch[1];
  const classMatch = liBody.match(/\bunitId_(\d+)\b/i);
  return classMatch ? classMatch[1] : null;
}

function stripHtmlComments(html) {
  return String(html ?? '').replace(/<!--[\s\S]*?--!?>/g, '');
}

function extractBalancedDivByClass(html, className) {
  const openRegex = new RegExp(`<div\\b[^>]*class\\s*=\\s*["'][^"']*\\b${className}\\b[^"']*["'][^>]*>`, 'i');
  const openMatch = openRegex.exec(html);
  if (!openMatch) return null;

  const contentStart = openMatch.index + openMatch[0].length;
  const tagRegex = /<\/?div\b[^>]*>/gi;
  tagRegex.lastIndex = contentStart;
  let depth = 1;
  let match;
  while ((match = tagRegex.exec(html)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(contentStart, match.index);
      }
    } else if (!match[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return html.slice(contentStart);
}

function extractTableGrid(tableHtml) {
  const rowMatches = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const grid = [];
  const spans = [];

  for (let r = 0; r < rowMatches.length; r += 1) {
    const row = [];
    grid.push(row);
    let col = 0;

    const fillPendingSpans = () => {
      while (spans[col] && spans[col].remaining > 0) {
        row[col] = spans[col].value;
        spans[col].remaining -= 1;
        if (spans[col].remaining === 0) spans[col] = null;
        col += 1;
      }
    };

    fillPendingSpans();
    const cellRegex = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowMatches[r][1])) !== null) {
      fillPendingSpans();
      const attrs = cellMatch[2];
      const text = stripHtml(cellMatch[3]);
      const rowspan = clampSpan(attrs.match(/\browspan\s*=\s*["']?(\d+)/i)?.[1]);
      const colspan = clampSpan(attrs.match(/\bcolspan\s*=\s*["']?(\d+)/i)?.[1]);
      for (let dc = 0; dc < colspan; dc += 1) {
        row[col + dc] = text;
        if (rowspan > 1) {
          spans[col + dc] = { remaining: rowspan - 1, value: text };
        }
      }
      col += colspan;
    }
    fillPendingSpans();
  }
  return grid;
}

function clampSpan(raw) {
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 && num <= 50 ? num : 1;
}

function detectColumnMap(headerRow) {
  const map = {
    index: -1,
    unit: -1,
    date: -1,
    teacher: -1,
    phone: -1,
    mobile: -1,
    location: -1,
    leader: -1,
    leaderPhone: -1,
    remark: -1
  };
  headerRow.forEach((rawHeader, idx) => {
    const header = String(rawHeader ?? '').replace(/\s+/g, '');
    if (!header) return;
    if (map.index < 0 && /^序号$/.test(header)) map.index = idx;
    else if (map.unit < 0 && /单位|机构|部门|学院|处室/.test(header)) map.unit = idx;
    else if (map.date < 0 && /日期|时间|值班日/.test(header)) map.date = idx;
    else if (map.leader < 0 && /带班领导|值班领导|带班/.test(header)) map.leader = idx;
    else if (map.teacher < 0 && /值班教师|值班人员|值班人|姓名|教师/.test(header)) map.teacher = idx;
    else if (map.leaderPhone < 0 && /领导电话|带班电话|领导手机/.test(header)) map.leaderPhone = idx;
    else if (map.mobile < 0 && /手机号码|手机号|手机|移动电话/.test(header)) map.mobile = idx;
    else if (map.phone < 0 && /联络电话|联系电话|值班电话|办公电话|固话|座机|电话/.test(header)) map.phone = idx;
    else if (map.location < 0 && /值班地点|办公地点|地点|房间|地址/.test(header)) map.location = idx;
    else if (map.remark < 0 && /备注|说明/.test(header)) map.remark = idx;
  });

  const matchedCount = [map.unit, map.date, map.teacher, map.phone, map.mobile, map.location]
    .filter((i) => i >= 0)
    .length;
  return matchedCount >= 3 ? map : null;
}

function isRepeatedHeader(row, colMap) {
  const teacherCell = readCell(row, colMap.teacher) ?? '';
  const phoneCell = readCell(row, colMap.phone) ?? '';
  const dateCell = readCell(row, colMap.date) ?? '';
  const unitCell = readCell(row, colMap.unit) ?? '';
  return (/值班教师|值班人员|姓名/.test(teacherCell) && /电话/.test(phoneCell))
    || (/单位|机构|部门/.test(unitCell) && /值班教师|值班人员|姓名/.test(teacherCell))
    || (/值班日期/.test(dateCell) && /值班人员/.test(teacherCell));
}

function readCell(row, idx) {
  if (idx < 0 || idx >= row.length) return null;
  const val = String(row[idx] ?? '').trim();
  return val || null;
}

function deriveId(url) {
  const pathname = new URL(url).pathname.replace(/\/+$/, '');
  const match = pathname.match(/\/([^/]+)\.[^/]+$/);
  if (match) return match[1];
  const segment = pathname.split('/').filter(Boolean).pop();
  return segment ?? null;
}
