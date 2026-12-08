import { decodeHtmlEntities, normalizeIsoDate, resolveHttpUrl, stripHtml } from '../lib/html.js';

export const DUTY_LIST_URL = 'https://www.jnu.edu.cn/2017sjgdwzbhz/list.psp';

const NAV_TITLE_PATTERN = /^(?:首页|上一页|下一页|尾页|末页|更多|跳转|第?\d+页|\[\d+\]|\d+)$/;

export function parseDutyScheduleListHtml(html, { baseUrl = DUTY_LIST_URL } = {}) {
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

export function parseDutyRosterHtml(html) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const entries = [];

  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch;
  while ((tableMatch = tableRegex.exec(html)) !== null) {
    const rows = extractTableGrid(tableMatch[1]);
    if (rows.length < 2) continue;

    const headerIndex = rows.findIndex((row) => detectColumnMap(row) !== null);
    if (headerIndex < 0) continue;
    const colMap = detectColumnMap(rows[headerIndex]);

    for (let r = headerIndex + 1; r < rows.length; r += 1) {
      const row = rows[r];
      if (isRepeatedHeader(row, colMap)) continue;
      const entry = {
        unit: readCell(row, colMap.unit),
        date: readCell(row, colMap.date),
        teacher: readCell(row, colMap.teacher),
        phone: readCell(row, colMap.phone),
        location: readCell(row, colMap.location),
        ...(colMap.remark >= 0 && readCell(row, colMap.remark) ? { remark: readCell(row, colMap.remark) } : {})
      };
      if (!entry.unit && !entry.teacher && !entry.phone && !entry.location) continue;
      entries.push(entry);
    }
  }

  return entries;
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
  const map = { unit: -1, date: -1, teacher: -1, phone: -1, location: -1, remark: -1 };
  headerRow.forEach((rawHeader, idx) => {
    const header = String(rawHeader ?? '').replace(/\s+/g, '');
    if (!header) return;
    if (map.unit < 0 && /单位|机构|部门|学院|处室/.test(header)) map.unit = idx;
    else if (map.date < 0 && /日期|时间|值班日/.test(header)) map.date = idx;
    else if (map.teacher < 0 && /值班教师|值班人员|值班领导|值班人|带班|姓名|教师/.test(header)) map.teacher = idx;
    else if (map.phone < 0 && /联络电话|联系电话|值班电话|电话|手机|座机/.test(header)) map.phone = idx;
    else if (map.location < 0 && /值班地点|办公地点|地点|房间|地址/.test(header)) map.location = idx;
    else if (map.remark < 0 && /备注|说明/.test(header)) map.remark = idx;
  });

  const matchedCount = [map.unit, map.teacher, map.phone, map.location].filter((i) => i >= 0).length;
  return matchedCount >= 3 ? map : null;
}

function isRepeatedHeader(row, colMap) {
  const unitCell = readCell(row, colMap.unit) ?? '';
  const teacherCell = readCell(row, colMap.teacher) ?? '';
  const phoneCell = readCell(row, colMap.phone) ?? '';
  return /单位|机构|部门/.test(unitCell)
    && /值班教师|值班人员|值班领导|姓名/.test(teacherCell)
    && /电话/.test(phoneCell);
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
