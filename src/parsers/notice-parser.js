import { CliError } from '../lib/errors.js';
import { decodeHtmlEntities, normalizeIsoDate, resolveHttpUrl, stripHtml } from '../lib/html.js';

export const NOTICE_ORIGIN = 'https://www.jnu.edu.cn';
export const NOTICE_LIST_URL = `${NOTICE_ORIGIN}/tz/list.psp`;

// Captured from www.jnu.edu.cn department sidebar (.leftListNav).
export const NOTICE_DEPARTMENTS = Object.freeze(
  [
    ['dzbgs', '党政办公室'],
    ['jwc', '教务处'],
    ['yjsy', '研究生院'],
    ['zsbgs', '招生办公室'],
    ['kxjsyjc', '科学技术研究处'],
    ['shkxyjc', '社会科学研究处'],
    ['xsc', '学生处（学生工作部）'],
    ['rlzykfyglc', '人力资源开发与管理处'],
    ['fzghc', '发展规划处'],
    ['cwygyzcglc', '财务与国有资产管理处'],
    ['gjjlhzc', '国际交流合作处/港澳台侨事务办公室'],
    ['sysysbglc', '实验室与设备管理处'],
    ['zwhqglc', '总务后勤管理处'],
    ['bwc', '党委政治保卫部（保卫处）'],
    ['ltxc', '离退休工作处'],
    ['jjc', '基建处'],
    ['sjc', '审计处'],
    ['jyzdzx', '学生就业指导中心'],
    ['dwllc2', '对外联络处'],
    ['zzb', '组织部'],
    ['xcb', '宣传部'],
    ['tzb', '统战部'],
    ['jjyjcbgs', '纪委办公室/监察处'],
    ['jgdw', '学校机关党委'],
    ['ghwyh', '工会委员会'],
    ['tw', '团委'],
    ['tsg', '图书馆'],
    ['wlyjyjszx', '网络与教育技术中心/网络安全工作部'],
    ['zbcgzx', '招标采购中心'],
    ['fyxqglwyh', '番禺校区管理委员会'],
    ['tyxy', '体育学院'],
    ['yxb', '医学部'],
    ['xljkjyzx', '心理健康教育中心'],
    ['syjszx', '实验技术中心'],
    ['zcjyyxgs', '资产经营有限公司'],
    ['gjyjypgzx', '高教研究与评估中心'],
    ['xmz', '校门诊'],
    ['dwjsgzb', '党委教师工作部'],
    ['sydwglzx', '实验动物管理中心'],
    ['xtgly', '系统管理员'],
    ['zhxq_16374', '珠海校区'],
    ['jsfzzx', '教师发展中心'],
    ['jcjybgs', '基础教育办公室'],
    ['cyxy', '创业学院'],
    ['fpbgs', '扶贫办公室'],
    ['xbbjb', '学报编辑部'],
    ['rmwzb', '人民武装部'],
    ['aqscglwyh', '暨南大学安全生产管理委员会办公室'],
    ['jndxzazhzlwyhbgs', '暨南大学治安综合治理委员会办公室'],
    ['jndxtjygadwqjsgzldxzbgs', '暨南大学推进粤港澳大湾区建设工作领导小组办公室'],
    ['xczxgzldxzbgs', '乡村振兴工作领导小组办公室'],
    ['jndxxfaqwyhbgs', '暨南大学消防安全委员会办公室']
  ].map(([code, name]) => Object.freeze({ code, name }))
);

const NAV_TITLE_PATTERN = /^(?:首页|上一页|下一页|尾页|末页|更多|跳转|第?\d+页|\[\d+\]|\d+)$/;
const GENERIC_BREADCRUMBS = new Set(['首页', '快速链接', '校内通知', '新校内通知', '学校通知']);
const ATTACHMENT_EXT_PATTERN = /\.(?:doc|docx|pdf|xls|xlsx|ppt|pptx|zip|rar|7z|wps|csv|txt|rtf|odt|ods|odp)$/i;
const ICON_IMAGE_PATTERN = /\/_ueditor\/themes\/|\/images\/icon_/i;
const SAFE_SEGMENT_PATTERN = /^[a-z0-9_-]+$/i;

export function resolveNoticeDepartment(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const needle = raw.toLowerCase();

  const exactCode = NOTICE_DEPARTMENTS.find((dept) => dept.code.toLowerCase() === needle);
  if (exactCode) return exactCode;

  const exactName = NOTICE_DEPARTMENTS.find((dept) => dept.name.toLowerCase() === needle);
  if (exactName) return exactName;

  const partialMatches = NOTICE_DEPARTMENTS.filter((dept) => dept.name.toLowerCase().includes(needle));
  if (partialMatches.length === 1) return partialMatches[0];

  return null;
}

export function buildNoticeListUrl({ departmentCode = null, page = 1 } = {}) {
  const slug = departmentCode ? String(departmentCode).trim() : 'tz';
  if (!SAFE_SEGMENT_PATTERN.test(slug)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid notice department code "${slug}".`);
  }
  const pageNumber = Number(page);
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new CliError('INVALID_ARGUMENT', `Invalid notice page "${page}".`);
  }
  const suffix = pageNumber > 1 ? `list${pageNumber}.psp` : 'list.psp';
  return `${NOTICE_ORIGIN}/${slug}/${suffix}`;
}

export function resolveNoticeDetailTarget({ id, url } = {}) {
  const hasId = id !== undefined && id !== null && String(id).trim() !== '';
  const hasUrl = url !== undefined && url !== null && String(url).trim() !== '';

  if (hasId && hasUrl) {
    throw new CliError('INVALID_ARGUMENT', 'Pass either --id or --url, not both.', {
      hint: 'Use `--id <id>` from `jnu-cli notice list` or `--url <https://www.jnu.edu.cn/.../page.psp>`.'
    });
  }
  if (!hasId && !hasUrl) {
    throw new CliError('INVALID_ARGUMENT', 'Provide --id or --url to view a campus notice.', {
      hint: 'Run `jnu-cli notice list` first and pass one of the returned `id` or `url` values.'
    });
  }

  if (hasUrl) {
    const rawUrl = String(url).trim();
    if (/^\/\//.test(rawUrl) || /\s/.test(rawUrl)) {
      throw new CliError('INVALID_ARGUMENT', `Invalid notice URL "${rawUrl}".`);
    }
    let parsed;
    try {
      parsed = rawUrl.startsWith('/') ? new URL(rawUrl, NOTICE_ORIGIN) : new URL(rawUrl);
    } catch {
      throw new CliError('INVALID_ARGUMENT', `Invalid notice URL "${rawUrl}".`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CliError('INVALID_ARGUMENT', `Notice URL must use http(s): "${rawUrl}".`);
    }
    if (parsed.hostname.toLowerCase() !== 'www.jnu.edu.cn') {
      throw new CliError('INVALID_ARGUMENT', `Notice URL must point to www.jnu.edu.cn, got "${parsed.hostname}".`, {
        hint: 'Only campus notices hosted on https://www.jnu.edu.cn are supported.'
      });
    }
    const rawSegments = parsed.pathname.split('/').filter(Boolean);
    if (rawSegments.length === 0 || rawSegments.some((seg) => seg === '.' || seg === '..')) {
      throw new CliError('INVALID_ARGUMENT', `Invalid notice URL path "${parsed.pathname}".`);
    }
    if (/\/list\d*\.(?:htm|html|psp)$/i.test(parsed.pathname)) {
      throw new CliError('INVALID_ARGUMENT', 'Notice URL points to a list page rather than a notice detail page.', {
        hint: 'Use `jnu-cli notice list` for list pages, or pass a `/page.psp` / `/page.htm` notice URL.'
      });
    }
    const normalizedPath = parsed.pathname.replace(/\/page\.(?:htm|html)$/i, '/page.psp');
    const fetchUrl = `${NOTICE_ORIGIN}${normalizedPath}`;
    return {
      id: deriveNoticeId(fetchUrl),
      fetchUrl,
      pathname: normalizedPath
    };
  }

  const rawId = String(id).trim();
  if (/^https?:\/\//i.test(rawId) || /[?#\s\\]/.test(rawId)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid notice id "${rawId}".`, {
      hint: 'Pass a notice id like `2026/1217/c2619a869159`, or use `--url` for a full URL.'
    });
  }
  const stripped = rawId
    .replace(/^\/+/, '')
    .replace(/\/page\.(?:htm|html|psp)$/i, '')
    .replace(/\/+$/, '');
  const segments = stripped.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => !SAFE_SEGMENT_PATTERN.test(seg))) {
    throw new CliError('INVALID_ARGUMENT', `Invalid notice id "${rawId}".`, {
      hint: 'Pass a notice id returned by `jnu-cli notice list` (for example `2026/1217/c2619a869159`).'
    });
  }
  const normalizedId = segments.join('/');
  const pathname = `/${normalizedId}/page.psp`;
  return {
    id: normalizedId,
    fetchUrl: `${NOTICE_ORIGIN}${pathname}`,
    pathname
  };
}

export function resolveNoticeAttachmentUrl(url) {
  const rawUrl = String(url ?? '').trim();
  if (!rawUrl || /^\/\//.test(rawUrl) || /\s/.test(rawUrl)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid attachment URL "${rawUrl}".`, {
      hint: 'Pass an attachment or image URL returned by `jnu-cli notice view` (hosted on https://www.jnu.edu.cn).'
    });
  }
  const rawWithoutQuery = rawUrl.split(/[?#]/, 1)[0];
  const rawPathPart = /^https?:\/\//i.test(rawWithoutQuery)
    ? rawWithoutQuery.replace(/^https?:\/\/[^/]*/i, '')
    : rawWithoutQuery;
  const decodedRawPath = decodeURIComponentSafe(rawPathPart);
  if (rawPathPart.split('/').some((seg) => seg === '.' || seg === '..')
    || decodedRawPath.split('/').some((seg) => seg === '.' || seg === '..')) {
    throw new CliError('INVALID_ARGUMENT', `Invalid attachment URL path "${rawUrl}".`);
  }
  let parsed;
  try {
    parsed = rawUrl.startsWith('/') ? new URL(rawUrl, NOTICE_ORIGIN) : new URL(rawUrl);
  } catch {
    throw new CliError('INVALID_ARGUMENT', `Invalid attachment URL "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CliError('INVALID_ARGUMENT', `Attachment URL must use http(s): "${rawUrl}".`);
  }
  if (parsed.hostname.toLowerCase() !== 'www.jnu.edu.cn') {
    throw new CliError('INVALID_ARGUMENT', `Attachment URL must point to www.jnu.edu.cn, got "${parsed.hostname}".`, {
      hint: 'Only notice attachments and images hosted on https://www.jnu.edu.cn are supported.'
    });
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '.' || seg === '..')) {
    throw new CliError('INVALID_ARGUMENT', `Invalid attachment URL path "${parsed.pathname}".`);
  }
  if (/\/(?:list\d*|page)\.(?:htm|html|psp)$/i.test(parsed.pathname)) {
    throw new CliError('INVALID_ARGUMENT', 'Attachment URL points to a notice web page instead of a downloadable file.', {
      hint: 'Use `jnu-cli notice view` to inspect the notice and get its attachment URLs, or pass `--id` to `notice download`.'
    });
  }
  const pathname = parsed.pathname;
  const fetchUrl = `${NOTICE_ORIGIN}${pathname}${parsed.search}`;
  const defaultName = decodeURIComponentSafe(segments[segments.length - 1] ?? '') || 'attachment';
  return { fetchUrl, pathname, defaultName };
}

export function sanitizeDownloadFilename(name, { fallbackName = 'attachment', extensionSource = '' } = {}) {
  const clean = (value) =>
    String(value ?? '')
      .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
      .replace(/[/\\<>:"|?*]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s_]+|[.\s]+$/g, '');

  let base = clean(name);
  if (!base || base === '.' || base === '..') {
    base = clean(fallbackName) || 'attachment';
  }

  const extMatch = (text) => {
    const m = String(text ?? '').trim().match(/(\.[a-z0-9]{1,10})$/i);
    return m ? m[1] : '';
  };

  if (!extMatch(base)) {
    const ext = extMatch(extensionSource) || extMatch(fallbackName);
    if (ext) base = `${base}${ext}`;
  }

  if (base.length > 180) {
    const ext = extMatch(base);
    base = `${base.slice(0, 180 - ext.length).replace(/[.\s]+$/g, '')}${ext}`;
  }
  return base || 'attachment';
}

export function deriveNoticeId(url) {
  let pathname;
  try {
    pathname = new URL(url, NOTICE_ORIGIN).pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
  const webplusMatch = pathname.match(/^\/(.+?)\/page\.(?:htm|html|psp)$/i);
  if (webplusMatch) return webplusMatch[1];

  const fileMatch = pathname.match(/\/([^/]+)\.[^/]+$/);
  if (fileMatch) return fileMatch[1];

  const segment = pathname.split('/').filter(Boolean).pop();
  return segment ?? null;
}

export function parseNoticeListPage(html, { baseUrl = NOTICE_LIST_URL } = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    return { notices: [], pagination: null, departments: [] };
  }

  const pagination = parsePagination(html);
  const departments = parseSidebarDepartments(html);
  const tableTbody = extractReportTableBody(html);

  if (tableTbody !== null) {
    return {
      notices: parseReportTableRows(tableTbody, baseUrl),
      pagination,
      departments
    };
  }

  return {
    notices: parseGenericListBlocks(html, baseUrl),
    pagination,
    departments
  };
}

export function parseNoticeListHtml(html, options = {}) {
  return parseNoticeListPage(html, options).notices;
}

export function parseNoticeDetailHtml(html, { url = null, baseUrl = NOTICE_ORIGIN } = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    return {
      id: url ? deriveNoticeId(url) : null,
      articleId: extractArticleId('', url),
      title: null,
      department: null,
      departmentCode: null,
      date: extractDateFromUrl(url),
      url,
      content: '',
      attachments: [],
      images: []
    };
  }

  const resolvedBase = url || baseUrl;
  const htmlNoScripts = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  const title = extractDetailTitle(htmlNoScripts);
  const articleId = extractArticleId(html, url);
  const breadcrumb = extractBreadcrumbDepartment(htmlNoScripts);
  const unitEl = htmlNoScripts.match(/<[^>]*\bid\s*=\s*["']unit["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
  const unitText = unitEl ? stripBrackets(stripHtml(unitEl[1])) : '';
  const department = unitText || breadcrumb.department || null;
  const departmentCode = breadcrumb.departmentCode
    || (department ? resolveNoticeDepartment(department)?.code ?? null : null);

  const bodyHtml = extractDetailBodyHtml(html);
  const content = htmlToReadableText(bodyHtml);
  const attachments = extractDetailAttachments(bodyHtml, resolvedBase);
  const images = extractDetailImages(bodyHtml, resolvedBase);

  const publishTimeEl = htmlNoScripts.match(/<[^>]*\bid\s*=\s*["']publishTime["'][^>]*>([\s\S]*?)<\/[^>]+>/i);
  const date = (publishTimeEl ? normalizeIsoDate(stripHtml(publishTimeEl[1])) : null)
    || extractDateFromUrl(url)
    || extractTrailingContentDate(content);

  return {
    id: url ? deriveNoticeId(url) : null,
    articleId,
    title,
    department,
    departmentCode,
    date,
    url,
    content,
    attachments,
    images
  };
}

function extractReportTableBody(html) {
  const match = html.match(
    /<div\b[^>]*class\s*=\s*["'][^"']*\bxnReportContent\b[^"']*["'][^>]*>[\s\S]*?<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i
  );
  return match ? match[1] : null;
}

function parseReportTableRows(tbodyHtml, baseUrl) {
  const cleaned = tbodyHtml.replace(/<!--[\s\S]*?-->/g, '');
  const items = [];
  const seenUrls = new Set();

  for (const rowMatch of cleaned.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)].map((m) => ({
      attrs: m[1] ?? '',
      html: m[2] ?? ''
    }));
    if (cells.length === 0) continue;

    const titleCell = cells.find((cell) => /\bclass\s*=\s*["'][^"']*\breportTitle\b/i.test(cell.attrs)) ?? cells[0];
    const anchor = extractTitleCellAnchor(titleCell.html, baseUrl);
    if (!anchor || NAV_TITLE_PATTERN.test(anchor.title)) continue;
    if (seenUrls.has(anchor.url)) continue;

    const unitCell = cells.find((cell) => /\bclass\s*=\s*["'][^"']*\bunit\b/i.test(cell.attrs)) ?? cells[1] ?? null;
    const timeCell = cells.find((cell) => /\bclass\s*=\s*["'][^"']*\btime\b/i.test(cell.attrs)) ?? cells[2] ?? null;
    const viewsCell = cells.find((cell) => cell !== titleCell && cell !== unitCell && cell !== timeCell) ?? cells[3] ?? null;

    const unitInfo = unitCell ? extractUnitCell(unitCell.html) : { department: null, departmentCode: null };
    const date = timeCell ? extractDate(timeCell.html) : null;
    const views = viewsCell ? extractViews(viewsCell.html) : null;

    seenUrls.add(anchor.url);
    items.push({
      id: deriveNoticeId(anchor.url),
      title: anchor.title,
      department: unitInfo.department,
      departmentCode: unitInfo.departmentCode,
      date,
      views,
      url: anchor.url
    });
  }

  return items;
}

function extractTitleCellAnchor(cellHtml, baseUrl) {
  let url = null;
  let longestTitleAttr = '';

  for (const tagMatch of cellHtml.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = tagMatch[1] ?? '';
    if (!url) {
      const href = readAttr(attrs, 'href');
      const resolved = resolveHttpUrl(href, baseUrl);
      if (resolved) url = resolved;
    }
    const attrTitle = decodeHtmlEntities(readAttr(attrs, 'title')).trim();
    if (attrTitle.length > longestTitleAttr.length) {
      longestTitleAttr = attrTitle;
    }
  }

  if (!url) return null;
  const textTitle = stripHtml(cellHtml);
  const title = choosePreferredTitle(longestTitleAttr, textTitle);
  if (!title) return null;
  return { url, title };
}

function extractUnitCell(cellHtml) {
  let departmentCode = null;
  let attrTitle = '';

  for (const tagMatch of cellHtml.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = tagMatch[1] ?? '';
    if (!departmentCode) {
      const href = readAttr(attrs, 'href');
      const codeMatch = href.match(/^\/(?:_s\d+\/)?([^/?#]+)\/list\.(?:htm|html|psp)$/i);
      if (codeMatch && codeMatch[1].toLowerCase() !== 'tz') {
        departmentCode = codeMatch[1];
      }
    }
    const candidate = decodeHtmlEntities(readAttr(attrs, 'title')).trim();
    if (candidate.length > attrTitle.length) {
      attrTitle = candidate;
    }
  }

  const text = stripBrackets(stripHtml(cellHtml));
  const department = stripBrackets(attrTitle.length >= text.length ? attrTitle : text) || null;
  return { department, departmentCode };
}

function extractViews(cellHtml) {
  const match = stripHtml(cellHtml).match(/^\(?\s*(\d+)\s*\)?$/);
  return match ? Number(match[1]) : null;
}

function parsePagination(html) {
  const blockMatch = html.match(/<div\b[^>]*id\s*=\s*["']wp_paging_w\d+["'][^>]*>([\s\S]*?)<\/div>/i);
  if (!blockMatch) return null;
  const block = blockMatch[1];

  const page = readIntByClass(block, 'curr_page');
  const totalPages = readIntByClass(block, 'all_pages');
  const pageSize = readIntByClass(block, 'per_count');
  const totalItems = readIntByClass(block, 'all_count');

  if (page === null && totalPages === null && pageSize === null && totalItems === null) {
    return null;
  }

  const prevHref = readAnchorHrefByClass(block, 'prev');
  const nextHref = readAnchorHrefByClass(block, 'next');

  return {
    page: page ?? 1,
    pageSize,
    totalItems,
    totalPages,
    hasPrev: page !== null ? page > 1 : Boolean(prevHref && !/^javascript:/i.test(prevHref)),
    hasNext: (page !== null && totalPages !== null)
      ? page < totalPages
      : Boolean(nextHref && !/^javascript:/i.test(nextHref))
  };
}

function readIntByClass(html, className) {
  const match = html.match(new RegExp(`<em\\b[^>]*class\\s*=\\s*["'][^"']*\\b${className}\\b[^"']*["'][^>]*>\\s*(\\d+)\\s*<\\/em>`, 'i'));
  return match ? Number(match[1]) : null;
}

function readAnchorHrefByClass(html, className) {
  const match = html.match(new RegExp(`<a\\b[^>]*class\\s*=\\s*["'][^"']*\\b${className}\\b[^"']*["'][^>]*>`, 'i'));
  return match ? readAttr(match[0], 'href') : '';
}

function parseSidebarDepartments(html) {
  const navMatch = html.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bleftListNav\b[^"']*["'][^>]*>[\s\S]*?<ul\b[^>]*>([\s\S]*?)<\/ul>/i);
  if (!navMatch) return [];

  const departments = [];
  const seen = new Set();
  for (const m of navMatch[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = readAttr(m[1], 'href');
    const codeMatch = href.match(/^\/(?:_s\d+\/)?([^/?#]+)\/list\.(?:htm|html|psp)$/i);
    if (!codeMatch) continue;
    const code = codeMatch[1];
    if (['tz', 'gg', 'xsjz', '2017sjgdwzbhz'].includes(code.toLowerCase()) || seen.has(code)) continue;
    const name = stripHtml(m[2]);
    if (!name) continue;
    seen.add(code);
    departments.push({ code, name });
  }
  return departments;
}

function parseGenericListBlocks(html, baseUrl) {
  const items = [];
  const seenUrls = new Set();

  for (const block of extractListBlocks(html)) {
    const anchor = extractGenericAnchor(block, baseUrl);
    if (!anchor || NAV_TITLE_PATTERN.test(anchor.title)) continue;
    if (seenUrls.has(anchor.url)) continue;

    const date = extractDate(block);
    const pathname = new URL(anchor.url).pathname;
    if (!date && /\/list\d*\.(?:htm|html|psp)$/i.test(pathname)) continue;

    seenUrls.add(anchor.url);
    items.push({
      id: deriveNoticeId(anchor.url),
      title: anchor.title,
      department: extractGenericDepartment(block, anchor.title),
      departmentCode: null,
      date,
      views: null,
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

function extractGenericAnchor(block, baseUrl) {
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(block)) !== null) {
    const attrs = match[1];
    const url = resolveHttpUrl(readAttr(attrs, 'href'), baseUrl);
    if (!url) continue;
    const innerText = stripHtml(match[2]);
    const attrTitle = decodeHtmlEntities(readAttr(attrs, 'title')).trim();
    const title = choosePreferredTitle(attrTitle, innerText);
    if (!title) continue;
    return { url, title };
  }
  return null;
}

function extractDate(block) {
  const match = stripHtml(block).match(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/);
  return match ? normalizeIsoDate(match[0]) : null;
}

function extractGenericDepartment(block, title) {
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

function extractDetailTitle(htmlNoScripts) {
  const infoTitle = htmlNoScripts.match(
    /<div\b[^>]*class\s*=\s*["'][^"']*\binformationTitle\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
  );
  if (infoTitle) {
    const heading = infoTitle[1].match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const text = stripHtml(heading ? heading[1] : infoTitle[1]);
    if (text) return text;
  }

  const h1 = htmlNoScripts.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const text = stripHtml(h1[1]);
    if (text && text !== '暨南大学') return text;
  }

  const titleTag = htmlNoScripts.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleTag) {
    const text = stripHtml(titleTag[1]);
    if (text && text !== '暨南大学') return text;
  }
  return null;
}

function extractArticleId(html, url) {
  const visitMatch = html.match(/_visitcount\?[^"'<>\s]*\barticleId=(\d+)/i);
  if (visitMatch) return visitMatch[1];
  if (url) {
    const urlMatch = String(url).match(/\/c\d+a(\d+)(?:\/|$)/i);
    if (urlMatch) return urlMatch[1];
  }
  return null;
}

function extractBreadcrumbDepartment(htmlNoScripts) {
  const crumbMatch = htmlNoScripts.match(/<li\b[^>]*class\s*=\s*["'][^"']*\bhome\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/i);
  if (!crumbMatch) return { department: null, departmentCode: null };

  const links = [...crumbMatch[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
    .map((m) => ({
      href: readAttr(m[1], 'href'),
      text: stripHtml(m[2])
    }))
    .filter((entry) => entry.text && !GENERIC_BREADCRUMBS.has(entry.text));

  if (links.length === 0) return { department: null, departmentCode: null };
  const last = links[links.length - 1];
  const codeMatch = last.href.match(/^\/(?:_s\d+\/)?([^/?#]+)\/list\.(?:htm|html|psp)$/i);
  return {
    department: last.text,
    departmentCode: codeMatch ? codeMatch[1] : null
  };
}

function extractDetailBodyHtml(html) {
  const primary = html.match(
    /<div\b[^>]*class\s*=\s*["'][^"']*\binformationContent\b[^"']*["'][^>]*>([\s\S]*?)(?:<!--endprint-->|<\/div>\s*<!--\/informationContent-->)/i
  );
  if (primary) return primary[1];

  const balancedInfo = extractBalancedDivByClass(html, 'informationContent');
  if (balancedInfo !== null) return balancedInfo;

  const balancedWp = extractBalancedDivByClass(html, 'wp_articlecontent');
  if (balancedWp !== null) return balancedWp;

  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  return articleMatch ? articleMatch[1] : '';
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

function htmlToReadableText(bodyHtml) {
  if (!bodyHtml) return '';
  const raw = String(bodyHtml)
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, '\t')
    .replace(/<[^>]*>/g, '');

  const decoded = decodeHtmlEntities(raw).replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
  const lines = decoded.split('\n').map((line) =>
    line
      .split('\t')
      .map((cell) => cell.replace(/[ ]+/g, ' ').trim())
      .join('\t')
      .replace(/\t+$/, '')
      .trim()
  );

  const compacted = [];
  let blankStreak = 0;
  for (const line of lines) {
    if (!line) {
      blankStreak += 1;
      if (blankStreak === 1 && compacted.length > 0) compacted.push('');
    } else {
      blankStreak = 0;
      compacted.push(line);
    }
  }
  while (compacted.length > 0 && compacted[compacted.length - 1] === '') {
    compacted.pop();
  }
  return compacted.join('\n');
}

function extractDetailAttachments(bodyHtml, baseUrl) {
  if (!bodyHtml) return [];
  const attachments = [];
  const seenUrls = new Set();

  for (const match of bodyHtml.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1] ?? '';
    const url = resolveHttpUrl(readAttr(attrs, 'href'), baseUrl);
    if (!url || seenUrls.has(url)) continue;

    const pathname = new URL(url).pathname;
    const isAttachment = /^\/_upload\/article\/files\//i.test(pathname) || ATTACHMENT_EXT_PATTERN.test(pathname);
    if (!isAttachment) continue;

    const textName = stripHtml(match[2]);
    const attrTitle = decodeHtmlEntities(readAttr(attrs, 'title')).trim();
    const sudyTitle = readSudyFileTitle(attrs);
    const fallbackName = decodeURIComponentSafe(pathname.split('/').pop() ?? '');
    const name = textName || attrTitle || sudyTitle || fallbackName;

    seenUrls.add(url);
    attachments.push({ name, url });
  }
  return attachments;
}

function extractDetailImages(bodyHtml, baseUrl) {
  if (!bodyHtml) return [];
  const images = [];
  const seenUrls = new Set();

  for (const match of bodyHtml.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = match[1] ?? '';
    const className = readAttr(attrs, 'class');
    const src = readAttr(attrs, 'src');
    const originalSrc = readAttr(attrs, 'original-src');

    if (/\bsudy-attachment-icon\b/i.test(className)) continue;
    if (ICON_IMAGE_PATTERN.test(src) || ICON_IMAGE_PATTERN.test(originalSrc)) continue;

    const url = resolveHttpUrl(originalSrc || src, baseUrl);
    if (!url || seenUrls.has(url)) continue;

    const title = decodeHtmlEntities(
      readAttr(attrs, 'title') || readAttr(attrs, 'alt') || readSudyFileTitle(attrs)
    ).trim();

    seenUrls.add(url);
    images.push({
      ...(title ? { title } : {}),
      url
    });
  }
  return images;
}

function extractDateFromUrl(url) {
  if (!url) return null;
  const match = String(url).match(/\/(20\d{2})\/(\d{2})(\d{2})\/c\d+a\d+/i);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function extractTrailingContentDate(content) {
  if (!content) return null;
  const matches = [...content.matchAll(/20\d{2}年\d{1,2}月\d{1,2}日/g)];
  if (matches.length === 0) return null;
  return normalizeIsoDate(matches[matches.length - 1][0]);
}

function readAttr(attrs, name) {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = String(attrs ?? '').match(regex);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function readSudyFileTitle(attrs) {
  const raw = decodeHtmlEntities(readAttr(attrs, 'sudyfile-attr'));
  if (!raw) return '';
  const match = raw.match(/['"]title['"]\s*:\s*['"]([^'"]+)['"]/i);
  return match ? match[1].trim() : '';
}

function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripBrackets(value) {
  return String(value ?? '').replace(/^[【[]\s*|\s*[\]】]$/g, '').trim();
}

function choosePreferredTitle(attrTitle, textTitle) {
  if (!attrTitle) return textTitle;
  if (!textTitle) return attrTitle;
  const textTruncated = /(?:\.\.\.|…)$/.test(textTitle);
  const attrTruncated = /(?:\.\.\.|…)$/.test(attrTitle);
  if (textTruncated && !attrTruncated) return attrTitle;
  return attrTitle.length >= textTitle.length ? attrTitle : textTitle;
}
