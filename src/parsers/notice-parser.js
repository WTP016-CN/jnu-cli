import { decodeHtmlEntities, normalizeIsoDate, resolveHttpUrl, stripHtml } from '../lib/html.js';

export const NOTICE_LIST_URL = 'https://www.jnu.edu.cn/tz/list.psp';

const NAV_TITLE_PATTERN = /^(?:首页|上一页|下一页|尾页|末页|更多|跳转|第?\d+页|\[\d+\]|\d+)$/;

export function parseNoticeListHtml(html, { baseUrl = NOTICE_LIST_URL } = {}) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const items = [];
  const seenUrls = new Set();

  for (const block of extractListBlocks(html)) {
    const anchor = extractAnchor(block, baseUrl);
    if (!anchor || NAV_TITLE_PATTERN.test(anchor.title)) continue;
    if (seenUrls.has(anchor.url)) continue;

    const date = extractDate(block);
    const pathname = new URL(anchor.url).pathname;
    if (!date && /\/list\.psp$/i.test(pathname)) continue;

    seenUrls.add(anchor.url);
    items.push({
      id: deriveId(anchor.url),
      title: anchor.title,
      department: extractDepartment(block, anchor.title),
      date,
      url: anchor.url
    });
  }

  items.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))
    || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'zh-CN'));
  return items;
}

function extractListBlocks(html) {
  const blocks = [];
  const rowRegex = /<(li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = rowRegex.exec(html)) !== null) {
    blocks.push(match[2]);
  }
  return blocks;
}

function extractAnchor(block, baseUrl) {
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(block)) !== null) {
    const attrs = match[1];
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = resolveHttpUrl(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '', baseUrl);
    if (!url) continue;
    const titleAttrMatch = attrs.match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const innerText = stripHtml(match[2]);
    const attrTitle = titleAttrMatch ? decodeHtmlEntities(titleAttrMatch[1] ?? titleAttrMatch[2]).trim() : '';
    const title = (attrTitle.length >= innerText.length ? attrTitle : innerText) || innerText;
    if (!title) continue;
    return { url, title };
  }
  return null;
}

function extractDate(block) {
  const match = stripHtml(block).match(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/);
  return match ? normalizeIsoDate(match[0]) : null;
}

function extractDepartment(block, title) {
  const tagged = block.match(/<(?:span|td|div)\b[^>]*class\s*=\s*["'][^"']*(?:dept|unit|source|org|bm)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|td|div)>/i);
  if (tagged) {
    const label = stripBrackets(stripHtml(tagged[1]));
    if (label) return label;
  }
  const bracketed = stripHtml(block).match(/(?:\[|【)([^\]】]{2,24})(?:\]|】)/);
  if (bracketed) return bracketed[1].trim();

  const cells = [...block.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripHtml(m[1]));
  for (const cell of cells) {
    if (!cell || cell === title || /\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/.test(cell)) continue;
    if (cell.length <= 32) return stripBrackets(cell);
  }
  return null;
}

function stripBrackets(value) {
  return String(value ?? '').replace(/^[【[]\s*|\s*[\]】]$/g, '').trim();
}

function deriveId(url) {
  const pathname = new URL(url).pathname.replace(/\/+$/, '');
  const match = pathname.match(/\/([^/]+)\.[^/]+$/);
  if (match) return match[1];
  const segment = pathname.split('/').filter(Boolean).pop();
  return segment ?? null;
}
