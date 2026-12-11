import { CliError, upstreamChanged } from '../lib/errors.js';

export const LIBRARY_BASE_URL = 'https://lib.jnu.edu.cn';

export const DOC_TYPE_LABELS = Object.freeze({
  1: '图书',
  2: '期刊',
  3: '期刊文献',
  4: '学位论文',
  5: '标准',
  6: '会议',
  7: '专利',
  8: '法律法规',
  9: '成果',
  10: '多媒体',
  11: '报纸',
  12: '科技报告',
  14: '资讯',
  17: '司法案例'
});

function stripTags(html = '') {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/<\/?(?:em|mark|font)\b[^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSemicolon(value) {
  if (!value) return [];
  const raw = Array.isArray(value) ? value.join(';') : String(value);
  return [...new Set(raw.split(/[;；]/).map((part) => cleanText(part)).filter(Boolean))];
}

function inferCampus(text = '') {
  const s = String(text);
  for (const campus of ['石牌校区', '番禺校区', '珠海校区', '深圳校区', '华文校区']) {
    if (s.includes(campus)) return campus;
  }
  if (s.includes('石牌') || s.includes('本部')) return '石牌校区';
  if (s.includes('番禺')) return '番禺校区';
  if (s.includes('珠海')) return '珠海校区';
  if (s.includes('深圳')) return '深圳校区';
  if (s.includes('华文学院') || s.includes('华文')) return '华文校区';
  return '';
}

function parseMediums(mediumOwner, medium) {
  const tokens = splitSemicolon(mediumOwner);
  const mediums = [];
  const hasJnu1 = tokens.some((t) => /^jnu@1$/i.test(t));
  const hasJnu2 = tokens.some((t) => /^jnu@2$/i.test(t));
  if (hasJnu1) mediums.push('paper');
  if (hasJnu2) mediums.push('electronic');
  if (mediums.length > 0) return mediums;

  const fallback = splitSemicolon(medium);
  if (fallback.includes('1')) mediums.push('paper');
  if (fallback.includes('2')) mediums.push('electronic');
  return mediums;
}

function parseYear(displayYear, rawYear) {
  const candidate = displayYear ?? rawYear;
  if (candidate === null || candidate === undefined || candidate === '') return null;
  const num = Number(candidate);
  if (Number.isInteger(num) && num >= 1000 && num <= 2999) return num;
  return cleanText(candidate) || null;
}

function parseSources(sourceCollection, fallbackUrl) {
  const sources = [];
  const seen = new Set();

  if (Array.isArray(sourceCollection)) {
    for (const entry of sourceCollection) {
      if (!entry || typeof entry !== 'object') continue;
      const title = cleanText(entry.title);
      const provider = cleanText(entry.provider);
      const url = cleanText(entry.originalAddress);
      const key = `${title}|${provider}|${url}`;
      if ((!title && !url) || seen.has(key)) continue;
      seen.add(key);
      sources.push({
        title,
        provider,
        url,
        isOA: Boolean(entry.isOA),
        isOwnerProvider: Boolean(entry.isOwnerProvider)
      });
    }
  }

  const cleanFallback = cleanText(fallbackUrl);
  if (sources.length === 0 && cleanFallback) {
    sources.push({
      title: '',
      provider: '',
      url: cleanFallback,
      isOA: false,
      isOwnerProvider: false
    });
  }
  return sources;
}

function parseFilterCounts(filter4count) {
  const counts = { paper: null, electronic: null };
  if (!Array.isArray(filter4count)) return counts;
  for (const entry of filter4count) {
    const key = String(entry?.key ?? '');
    const count = Number(entry?.doc_count);
    if (!Number.isFinite(count)) continue;
    if (key.includes('jnu@1')) counts.paper = count;
    else if (key.includes('jnu@2')) counts.electronic = count;
  }
  return counts;
}

export function parseLibrarySearchResponse(payload) {
  if (!payload || typeof payload !== 'object') {
    throw upstreamChanged('lib.jnu.edu.cn returned malformed JSON for asset-search@4.');
  }
  if (payload.succeeded === false || (payload.statusCode !== undefined && Number(payload.statusCode) !== 200)) {
    const statusCode = Number(payload.statusCode);
    const errorMessage = cleanText(payload.errors) || `statusCode=${payload.statusCode ?? 'unknown'}`;
    if (statusCode === 401) {
      throw new CliError('LOGIN_REQUIRED', `lib.jnu.edu.cn requires authentication: ${errorMessage}`);
    }
    throw new CliError('UPSTREAM_ERROR', `lib.jnu.edu.cn asset-search@4 failed: ${errorMessage}`, {
      details: { statusCode: Number.isFinite(statusCode) ? statusCode : null }
    });
  }

  const hits = payload.data?.hits;
  if (!hits || typeof hits !== 'object') {
    throw upstreamChanged('lib.jnu.edu.cn asset-search@4 response is missing data.hits.');
  }
  const totalHits = Number(hits.total ?? 0);
  if (!Array.isArray(hits.source) && !(hits.source == null && totalHits === 0)) {
    throw upstreamChanged('lib.jnu.edu.cn asset-search@4 response is missing data.hits.source array.');
  }

  const rawItems = Array.isArray(hits.source) ? hits.source : [];
  const items = rawItems
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const docId = cleanText(entry._id ?? entry.id);
      const rawTypeCode = entry.doc_type ?? entry.type;
      const docTypeCode = rawTypeCode !== null && rawTypeCode !== undefined && Number.isFinite(Number(rawTypeCode))
        ? Number(rawTypeCode)
        : null;
      const docType = (docTypeCode !== null ? DOC_TYPE_LABELS[docTypeCode] : null) || cleanText(entry.raw_type) || '';

      const authors = splitSemicolon(entry.author);
      const keywords = splitSemicolon(entry.keyword);
      const coreMarks = splitSemicolon(entry.journal_core_mark || entry.core_mark);
      const mediums = parseMediums(entry.medium_owner, entry.medium);
      const availablePlaces = splitSemicolon(entry.available_place)
        .map((place) => place.replace(/@jnu$/i, '').trim())
        .filter(Boolean);
      const campuses = [...new Set(availablePlaces.map((place) => inferCampus(place)).filter(Boolean))];
      const detailUrl = docId ? `${LIBRARY_BASE_URL}/articlesearch/web_searchingDetail?id=${encodeURIComponent(docId)}` : '';

      return {
        docId,
        title: cleanText(entry.title),
        titleAlt: cleanText(entry.title_alt),
        docType,
        docTypeCode,
        authors,
        author: authors.join('; '),
        journal: cleanText(entry.journal_name),
        publisher: cleanText(entry.publisher),
        organ: cleanText(entry.organ_cluster || entry.organ),
        year: parseYear(entry.pub_year_display, entry.pub_year),
        pubDate: cleanText(entry.pub_date_display),
        volume: cleanText(entry.volume),
        issue: cleanText(entry.issue),
        pages: cleanText(entry.page_info),
        language: cleanText(entry.language).toLowerCase(),
        isbn: cleanText(entry.isbn),
        issn: cleanText(entry.issn),
        doi: cleanText(entry.doi),
        callNumber: cleanText(entry.call_num),
        clcCode: cleanText(entry.clc_code),
        keywords,
        abstract: cleanText(entry.abstract),
        coreMarks,
        mediums,
        availablePlaces,
        campuses,
        detailUrl,
        sources: parseSources(entry.sourceCollection, entry.source_url)
      };
    });

  return {
    totalHits: Number.isFinite(totalHits) ? totalHits : items.length,
    tookMs: Number.isFinite(Number(payload.data?.took)) ? Number(payload.data.took) : null,
    counts: parseFilterCounts(payload.data?.filter4count),
    items
  };
}

export function parseLibraryHoldingsHtml(html = '') {
  const text = String(html);
  const rows = [...text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  const items = [];

  for (const row of rows) {
    const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => stripTags(c[1]));
    if (cells.length < 8) continue;
    const loanType = cells[2] ?? '';
    const status = cells[3] ?? '';
    const subLibrary = cells[5] ?? '';
    const location = cells[6] ?? '';
    const callNumber = cells[7] ?? '';
    const barcode = cells[11] ?? '';

    if (
      !subLibrary ||
      !callNumber ||
      subLibrary.includes('选择分馆') ||
      loanType.includes('选择') ||
      location.includes('隐藏已外借') ||
      loanType === '单册状态'
    ) {
      continue;
    }
    const available = status === '在架上';

    items.push({
      barcode,
      callNumber,
      loanType,
      status,
      available,
      campus: inferCampus(`${subLibrary} ${location}`),
      subLibrary,
      location
    });
  }

  return items;
}
