import { CliError, upstreamChanged } from '../lib/errors.js';
import { decodeHtmlEntities, normalizeIsoDate, resolveHttpUrl, stripHtml } from '../lib/html.js';
import { LIBRARY_BASE_URL } from './library-parser.js';

export const VRLIB_BASE_URL = 'https://vrlib.jnu.edu.cn';

export const LIBRARY_NEWS_COLUMNS = Object.freeze({
  news: '60',
  media: '117',
  training: '72',
  resources: '125',
  banner: '52'
});

export const LIBRARY_NEWS_COLUMN_NAMES = Object.freeze({
  '60': '新闻公告',
  '117': '媒体报道',
  '72': '培训讲座',
  '125': '资源动态',
  '52': '宣传图片'
});

export const LIBRARY_DATABASE_COLUMN_ID = '1052a656-516c-6749-00c0-b691e40ccd1f';

export const LIBRARY_RECOMMEND_COLUMNS = Object.freeze({
  popular: '95363ffd-046e-4f78-8401-28ec99ce5b54',
  new: '20299434-00bf-4c40-ab68-7a44177960eb',
  booklist: 'a4a91dbf-495b-4bb6-9d82-c2aa2b8e3fee',
  journals: '40e0ccd4-645e-4599-8b38-81a0a06ef615'
});

// Captured from POST /gateway/navigation/api/navigation/getprontscenescatalogue.
// Note: columns 127, 61, 129 pass getContent: true and populate contentList[];
// column b67aea27-84ca-4701-aa0e-67d9c15610f7 omits getContent and populates catalogueList[].
export const LIBRARY_NAV_COLUMNS = Object.freeze([
  Object.freeze({
    key: 'services',
    name: '读者服务',
    columnId: '127',
    request: Object.freeze({
      count: 12,
      columnId: '127',
      sortField: 'Default',
      level: 3,
      getContent: true
    })
  }),
  Object.freeze({
    key: 'quickServices',
    name: '快捷服务',
    columnId: 'b67aea27-84ca-4701-aa0e-67d9c15610f7',
    request: Object.freeze({
      count: 6,
      columnId: 'b67aea27-84ca-4701-aa0e-67d9c15610f7',
      sortField: 'Default',
      level: 3
    })
  }),
  Object.freeze({
    key: 'quickLinks',
    name: '快速链接',
    columnId: '61',
    request: Object.freeze({
      count: 8,
      columnId: '61',
      sortField: 'Default',
      level: 3,
      getContent: true
    })
  }),
  Object.freeze({
    key: 'research',
    name: '科研支持',
    columnId: '129',
    request: Object.freeze({
      count: 8,
      columnId: '129',
      sortField: 'Default',
      level: 3,
      getContent: true
    })
  })
]);

export const LIBRARY_HEADER_QUERY =
  'templatecode=%2Fjnu%2Fheader_sys%2Ftemp1&level=4&cid=09cd73ff-2fa7-4747-821e-0e4342091e09%3B188E338D-C142-D83F-B819-E2D2019F13DD&sceneid=55f248c4-f8e8-4119-8f1b-133876e25f08';

const BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0e-\x1f\x7f]/;
const CLIENT_IP_KEY_PATTERN = /^(?:userclientip|clientip|remoteip|userip|ipaddress|client_ip|user_client_ip|remote_ip|ip)$/i;
const OFF_CAMPUS_PATTERN = /carsi|shibboleth|校外|vpn|wayfless|fsso/i;
const OPENING_HOURS_CAMPUS_PATTERN =
  /([\u4e00-\u9fff]{1,8}校区(?:图书馆|馆)?|校本部(?:图书馆|馆)?|华文学院(?:图书馆|馆)?)\s*[：:]\s*([^\r\n]+?)(?=(?:[\u4e00-\u9fff]{1,8}校区(?:图书馆|馆)?|校本部(?:图书馆|馆)?|华文学院(?:图书馆|馆)?)\s*[：:]|$)/g;

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return decodeHtmlEntities(String(value))
    .replace(/<\/?(?:em|mark|font)\b[^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toIntOrZero(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

function parseYear(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (Number.isInteger(num) && num >= 1000 && num <= 2999) return num;
  const text = cleanText(value);
  return text || null;
}

function decodeBase64Strict(encoded) {
  const compact = String(encoded ?? '').replace(/\s+/g, '');
  if (!compact || !BASE64_PATTERN.test(compact)) return null;
  const standard = compact.replace(/-/g, '+').replace(/_/g, '/');
  if (standard.length % 4 === 1) return null;
  const padded = standard.padEnd(standard.length + ((4 - (standard.length % 4)) % 4), '=');
  let bytes;
  try {
    bytes = Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
  if (bytes.length === 0) return null;
  const text = bytes.toString('utf8');
  if (text.includes('\uFFFD') || CONTROL_CHAR_PATTERN.test(text)) return null;
  return text;
}

export function decodeVrlibBase64(value) {
  if (value === null || value === undefined) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  const decoded = decodeBase64Strict(trimmed);
  if (decoded !== null) return decoded.trim();
  return trimmed;
}

export function unwrapLibraryRedirectUrl(rawUrl, baseUrl = LIBRARY_BASE_URL) {
  const resolved = resolveHttpUrl(rawUrl, baseUrl);
  if (!resolved) return null;

  let parsed;
  try {
    parsed = new URL(resolved);
  } catch {
    return null;
  }

  if (!/\/redirect$/i.test(parsed.pathname)) {
    return parsed.href;
  }

  const encodedTarget = parsed.searchParams.get('url');
  if (!encodedTarget || !encodedTarget.trim()) {
    return parsed.href;
  }

  const trimmedTarget = encodedTarget.trim();
  if (/^(?:https?:\/\/|\/)/i.test(trimmedTarget)) {
    return resolveHttpUrl(trimmedTarget, baseUrl);
  }

  const decodedBase64 = decodeBase64Strict(trimmedTarget);
  if (decodedBase64 === null) {
    return parsed.href;
  }

  let target = decodedBase64.trim();
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep decoded base64 string when not percent-encoded.
  }
  target = target.trim();
  if (!target) return parsed.href;

  return resolveHttpUrl(target, baseUrl);
}

export function sanitizeLibraryHeaderRaw(payload) {
  if (Array.isArray(payload)) {
    return payload.map((item) => sanitizeLibraryHeaderRaw(item));
  }
  if (!payload || typeof payload !== 'object') {
    return payload;
  }
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (CLIENT_IP_KEY_PATTERN.test(key)) {
      out[key] = value !== null && value !== undefined && String(value).trim() !== '' ? '<redacted>' : value;
      continue;
    }
    out[key] = sanitizeLibraryHeaderRaw(value);
  }
  return out;
}

export function sanitizeLibraryNewsRaw(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const cloned = structuredClone(payload);

  const scrubColumn = (col) => {
    if (!col || typeof col !== 'object') return;
    if (Array.isArray(col.contentList)) {
      for (const item of col.contentList) {
        if (!item || typeof item !== 'object') continue;
        if (item.publisher !== null && item.publisher !== undefined && String(item.publisher).trim() !== '') {
          item.publisher = '<redacted>';
        }
      }
    }
    if (Array.isArray(col.childs)) {
      for (const child of col.childs) scrubColumn(child);
    }
  };

  if (Array.isArray(cloned.data)) {
    for (const col of cloned.data) scrubColumn(col);
  }
  return cloned;
}

export function sanitizeLibraryBooklistRaw(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const cloned = structuredClone(payload);
  if (Array.isArray(cloned.data)) {
    for (const col of cloned.data) {
      if (!col || !Array.isArray(col.bookList_Infos)) continue;
      for (const info of col.bookList_Infos) {
        if (!info || typeof info !== 'object') continue;
        for (const field of ['userKey', 'userName']) {
          if (info[field] !== null && info[field] !== undefined && String(info[field]).trim() !== '') {
            info[field] = '<redacted>';
          }
        }
      }
    }
  }
  return cloned;
}

function unwrapLibraryEnvelope(payload, endpointName) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw upstreamChanged(`lib.jnu.edu.cn returned malformed JSON for ${endpointName}.`);
  }
  const statusCode = Number(payload.statusCode);
  if (statusCode === 401) {
    const message = cleanText(payload.errors) || 'HTTP 401';
    throw new CliError('LOGIN_REQUIRED', `lib.jnu.edu.cn requires authentication for ${endpointName}: ${message}`, {
      details: { statusCode: 401 }
    });
  }
  if (statusCode !== 200 || payload.succeeded === false) {
    const message = cleanText(payload.errors) || `statusCode=${payload.statusCode ?? 'unknown'}`;
    throw upstreamChanged(`lib.jnu.edu.cn ${endpointName} returned an unexpected envelope: ${message}`, {
      statusCode: Number.isFinite(statusCode) ? statusCode : null,
      succeeded: payload.succeeded ?? null
    });
  }
  return payload.data;
}

function extractJnuProviderToken(rawValue) {
  if (!rawValue) return null;
  const parts = String(rawValue)
    .split(/[;；]/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const match = part.match(/^jnudaorubook@(.+)$/i);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
  }
  return null;
}

function extractPrimaryIsbn(isbnAll, pisbn) {
  const candidates = [];
  if (isbnAll) {
    for (const part of String(isbnAll).split(/[;；,\s]+/)) {
      const cleaned = cleanText(part);
      if (cleaned) candidates.push(cleaned);
    }
  }
  if (pisbn) {
    const cleaned = cleanText(pisbn);
    if (cleaned) candidates.push(cleaned);
  }
  if (candidates.length === 0) return null;
  const isbn13 = candidates.find((c) => /^97[89]\d{10}$/.test(c.replace(/-/g, '')));
  return isbn13 ?? candidates[0];
}

function extractRequestedBarcode(entry) {
  if (typeof entry === 'string') return entry.trim();
  if (entry && typeof entry === 'object') {
    const raw = entry.Barcode ?? entry.barcode ?? '';
    return String(raw).trim();
  }
  return '';
}

export function parseVrlibLocateResponse(payload, requestedCopies = []) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw upstreamChanged('vrlib.jnu.edu.cn returned malformed JSON for find_ifa_GetSiteColl.');
  }
  if (String(payload.error ?? '') !== '0') {
    const message = cleanText(payload.errorname) || `error=${payload.error ?? 'unknown'}`;
    throw upstreamChanged(`vrlib.jnu.edu.cn find_ifa_GetSiteColl failed: ${message}`, {
      error: payload.error ?? null,
      errorname: payload.errorname ?? null
    });
  }
  if (!Array.isArray(payload.find_ifa_GetSiteColl_list1)) {
    throw upstreamChanged('vrlib.jnu.edu.cn find_ifa_GetSiteColl response is missing find_ifa_GetSiteColl_list1 array.');
  }

  const decodedItems = payload.find_ifa_GetSiteColl_list1
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const siteNo = decodeVrlibBase64(row.SiteNo);
      const siteType = decodeVrlibBase64(row.SiteTp);
      const located = Boolean(siteNo && siteNo !== '0' && siteType !== '无定位');
      const rawFloor = decodeVrlibBase64(row.SiteL);
      const rawArea = decodeVrlibBase64(row.Area);
      const rawVrUrl = decodeVrlibBase64(row.VrSiteUrl);
      const rawMapCode = decodeVrlibBase64(row.FgMapLoc);

      return {
        barcode: decodeVrlibBase64(row.Barcode),
        callNo: decodeVrlibBase64(row.Callno),
        status: decodeVrlibBase64(row.Status),
        located,
        campus: decodeVrlibBase64(row.Sublib),
        room: decodeVrlibBase64(row.Room),
        roomShort: decodeVrlibBase64(row.Room2),
        floor: rawFloor || null,
        area: rawArea || null,
        location: decodeVrlibBase64(row.Site),
        shelf: decodeVrlibBase64(row.SitePJ),
        siteNo: siteNo || null,
        siteType: siteType || null,
        mapCode: rawMapCode || null,
        vrUrl: resolveHttpUrl(rawVrUrl, VRLIB_BASE_URL)
      };
    });

  let items = decodedItems;
  if (Array.isArray(requestedCopies) && requestedCopies.length > 0) {
    const buckets = new Map();
    const lowerBuckets = new Map();
    const consumed = new Set();

    decodedItems.forEach((item, index) => {
      const key = item.barcode;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(index);
      const lowerKey = key.toLowerCase();
      if (!lowerBuckets.has(lowerKey)) lowerBuckets.set(lowerKey, []);
      lowerBuckets.get(lowerKey).push(index);
    });

    const ordered = [];
    const takeNext = (queue) => {
      if (!queue) return null;
      while (queue.length > 0) {
        const idx = queue.shift();
        if (!consumed.has(idx)) {
          consumed.add(idx);
          return decodedItems[idx];
        }
      }
      return null;
    };

    for (const copy of requestedCopies) {
      const barcode = extractRequestedBarcode(copy);
      if (!barcode) continue;
      const matched = takeNext(buckets.get(barcode)) ?? takeNext(lowerBuckets.get(barcode.toLowerCase()));
      if (matched) ordered.push(matched);
    }

    decodedItems.forEach((item, index) => {
      if (!consumed.has(index)) ordered.push(item);
    });
    items = ordered;
  }

  return {
    procName: cleanText(payload.procname) || 'find_ifa_GetSiteColl',
    inTime: cleanText(payload.InTime) || null,
    count: items.length,
    locatedCount: items.filter((item) => item.located).length,
    items
  };
}

export function parseLibraryNewsResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'pront-scenes-news');
  if (!Array.isArray(data)) {
    throw upstreamChanged('lib.jnu.edu.cn pront-scenes-news response is missing data array.');
  }

  const columns = [];
  const items = [];

  for (const col of data) {
    if (!col || typeof col !== 'object') continue;
    const columnId = cleanText(col.columnID ?? col.columnId);
    const columnName = stripHtml(col.columnName);
    const moreUrl = unwrapLibraryRedirectUrl(col.jumpLink);
    const rawList = Array.isArray(col.contentList) ? col.contentList : [];

    let columnCount = 0;
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const title = stripHtml(entry.title);
      if (!title) continue;
      const url = unwrapLibraryRedirectUrl(entry.jumpLink);
      const externalUrl = unwrapLibraryRedirectUrl(entry.externalLink);
      const rawPublish = cleanText(entry.publishDate);
      const publishDate = normalizeIsoDate(rawPublish) ?? (rawPublish || null);
      const subTitle = stripHtml(entry.subTitle) || null;

      items.push({
        id: cleanText(entry.contentID ?? entry.id),
        columnId,
        columnName,
        title,
        subTitle,
        summary: stripHtml(entry.content),
        publishDate,
        createTime: cleanText(entry.createTime) || null,
        isTop: Boolean(entry.isTop),
        url,
        externalUrl,
        isExternal: Boolean(externalUrl),
        cover: resolveHttpUrl(entry.cover, LIBRARY_BASE_URL)
      });
      columnCount += 1;
    }

    columns.push({
      columnId,
      columnName,
      moreUrl,
      count: columnCount
    });
  }

  return { columns, items };
}

export function parseLibraryDatabasesResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'database-in-portal');
  if (!data || typeof data !== 'object' || !Array.isArray(data.portalColumns)) {
    throw upstreamChanged('lib.jnu.edu.cn database-in-portal response is missing data.portalColumns array.');
  }

  const firstCol = data.portalColumns.find((col) => col && typeof col === 'object') ?? {};
  const items = [];

  for (const col of data.portalColumns) {
    if (!col || typeof col !== 'object' || !Array.isArray(col.list)) continue;
    for (const entry of col.list) {
      if (!entry || typeof entry !== 'object') continue;
      const title = stripHtml(entry.title);
      if (!title) continue;

      const labels = Array.isArray(entry.customLabel)
        ? [...new Set(entry.customLabel.map((label) => cleanText(label)).filter(Boolean))]
        : [];
      const resourceTypes = Array.isArray(entry.articleType)
        ? [...new Set(entry.articleType.map((type) => cleanText(type)).filter(Boolean))]
        : [];
      const directUrls = Array.isArray(entry.directUrls)
        ? entry.directUrls
          .filter((link) => link && typeof link === 'object' && !link.deleteFlag)
          .map((link) => {
            const name = cleanText(link.name);
            const url = unwrapLibraryRedirectUrl(link.url ?? link.jumpUrl);
            const primaryUrl = resolveHttpUrl(link.primaryUrl, LIBRARY_BASE_URL);
            const vpnUrl = resolveHttpUrl(link.vpnUrl, LIBRARY_BASE_URL);
            const isOffCampus = OFF_CAMPUS_PATTERN.test(`${name} ${primaryUrl ?? ''} ${url ?? ''}`);
            return { name, url, primaryUrl, vpnUrl, isOffCampus };
          })
          .filter((link) => link.url || link.primaryUrl || link.vpnUrl)
        : [];

      const id = cleanText(entry.id);
      const databaseId = cleanText(entry.databaseID ?? entry.databaseId) || id;

      items.push({
        id,
        databaseId,
        code: cleanText(entry.srcdb) || databaseId,
        title,
        intro: stripHtml(entry.briefIntro ?? entry.introduction),
        labels,
        resourceTypes,
        purchaseType: cleanText(entry.purchaseType) || null,
        authRequired: Boolean(entry.auth),
        portalUrl: unwrapLibraryRedirectUrl(entry.portalUrl),
        directUrls,
        updatedAt: cleanText(entry.updatedTime) || null
      });
    }
  }

  return {
    moreUrl: unwrapLibraryRedirectUrl(data.moreUrl),
    columnId: cleanText(firstCol.columnId ?? firstCol.columnID) || null,
    columnName: stripHtml(firstCol.columnName) || null,
    items
  };
}

export function parseLibraryRecommendResponse(payload, { columnId } = {}) {
  const data = unwrapLibraryEnvelope(payload, 'articlerecommend/getsceneusebyidbatch');
  if (!Array.isArray(data)) {
    throw upstreamChanged('lib.jnu.edu.cn articlerecommend response is missing data array.');
  }

  const targetCol = columnId
    ? data.find((col) => col && cleanText(col.id ?? col.columnId).toLowerCase() === String(columnId).trim().toLowerCase())
    : data.find((col) => col && typeof col === 'object');

  if (!targetCol) {
    return {
      columnId: columnId ? String(columnId).trim() : null,
      columnName: null,
      total: 0,
      updatedAt: null,
      moreUrl: null,
      items: []
    };
  }

  const rawItems = Array.isArray(targetCol.titleInfos) ? targetCol.titleInfos : [];
  const items = rawItems
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const id = cleanText(entry.id ?? entry._id);
      const title = stripHtml(entry.title);
      const detailUrl =
        unwrapLibraryRedirectUrl(entry.detail_url) ??
        (id ? `${LIBRARY_BASE_URL}/articlesearch/web_searchingDetail?id=${encodeURIComponent(id)}` : null);

      return {
        id,
        title,
        subTitle: stripHtml(entry.title_sub) || null,
        edition: cleanText(entry.title_edition) || null,
        author: cleanText(entry.creator),
        publisher: cleanText(entry.publisher),
        year: parseYear(entry.date_display ?? entry.date),
        language: cleanText(entry.language).toLowerCase() || null,
        isbn: extractPrimaryIsbn(entry.isbn_all, entry.identifier_pisbn),
        callNo: extractJnuProviderToken(entry.provider_bn),
        clcCode: cleanText(entry.subject_clc) || null,
        opacBibId: extractJnuProviderToken(entry.provider_url),
        price: cleanText(entry.price) || null,
        pages: cleanText(entry.page) || null,
        summary: stripHtml(entry.description),
        cover: resolveHttpUrl(entry.cover, LIBRARY_BASE_URL),
        detailUrl
      };
    })
    .filter((item) => item.title || item.id);

  const parsedTotal = Number(targetCol.total);
  return {
    columnId: cleanText(targetCol.id ?? targetCol.columnId) || null,
    columnName: stripHtml(targetCol.name ?? targetCol.columnName) || null,
    total: Number.isFinite(parsedTotal) ? parsedTotal : items.length,
    updatedAt: cleanText(targetCol.dataUpdateTime) || null,
    moreUrl: unwrapLibraryRedirectUrl(targetCol.moreUrl),
    items
  };
}

export function parseLibraryBooklistResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'booklist/getsceneusebyidbatch');
  if (!Array.isArray(data)) {
    throw upstreamChanged('lib.jnu.edu.cn booklist response is missing data array.');
  }

  const col = data.find((entry) => entry && typeof entry === 'object');
  if (!col) {
    return {
      columnId: null,
      columnName: null,
      updatedAt: null,
      moreUrl: null,
      booklists: []
    };
  }

  const rawBooklists = Array.isArray(col.bookList_Infos) ? col.bookList_Infos : [];
  const booklists = rawBooklists
    .filter((entry) => entry && typeof entry === 'object' && !entry.deleteFlag)
    .map((entry) => {
      const rawArticles = Array.isArray(entry.bookList_Articles) ? entry.bookList_Articles : [];
      const items = rawArticles
        .filter((art) => art && typeof art === 'object' && !art.deleteFlag)
        .map((art) => ({
          id: cleanText(art.id),
          articleId: cleanText(art.articleId),
          title: stripHtml(art.title),
          author: cleanText(art.creator),
          date: parseYear(art.date),
          url: unwrapLibraryRedirectUrl(art.detailUrl)
        }))
        .filter((art) => art.title || art.articleId);

      return {
        id: cleanText(entry.id),
        title: stripHtml(entry.title),
        intro: stripHtml(entry.introduction),
        url: unwrapLibraryRedirectUrl(entry.detailUrl),
        cover: resolveHttpUrl(entry.cover1 || entry.cover, LIBRARY_BASE_URL),
        viewCount: toIntOrZero(entry.viewCount),
        focusCount: toIntOrZero(entry.focusCount),
        articleCount: Number.isFinite(Number(entry.articleCount)) ? Number(entry.articleCount) : items.length,
        isRecommend: Boolean(entry.isRecommend),
        updatedAt: cleanText(entry.updateTime ?? entry.createTime) || null,
        items
      };
    });

  return {
    columnId: cleanText(col.id ?? col.columnId) || null,
    columnName: stripHtml(col.title ?? col.name) || null,
    updatedAt: cleanText(col.dataUpdateTime) || null,
    moreUrl: unwrapLibraryRedirectUrl(col.moreUrl),
    booklists
  };
}

export function parseLibraryJournalsResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'journalguide/getcolumninfobyidbatch');
  if (!Array.isArray(data)) {
    throw upstreamChanged('lib.jnu.edu.cn journalguide response is missing data array.');
  }

  const col = data.find((entry) => entry && typeof entry === 'object');
  if (!col) {
    return {
      columnId: null,
      columnName: null,
      updatedAt: null,
      moreUrl: null,
      items: []
    };
  }

  const rawCores = Array.isArray(col.dataBaseCores) ? col.dataBaseCores : [];
  const items = rawCores
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      name: stripHtml(entry.databaseName),
      englishAbbr: cleanText(entry.englishAbbr),
      abbreviation: cleanText(entry.abbreviation),
      keyPrefix: cleanText(entry.keyPrefix)
    }))
    .filter((item) => item.name || item.abbreviation);

  return {
    columnId: cleanText(col.columnId ?? col.id) || null,
    columnName: stripHtml(col.columnName ?? col.name) || null,
    updatedAt: cleanText(col.dataUpdateTime) || null,
    moreUrl: unwrapLibraryRedirectUrl(col.moreUrl),
    items
  };
}

function normalizeHeaderLinks(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter((node) => node && typeof node === 'object')
    .map((node) => ({
      name: stripHtml(node.navigationName),
      url: unwrapLibraryRedirectUrl(node.navigationUrl),
      openInNewWindow: Boolean(node.isOpenNewWindow),
      children: normalizeHeaderLinks(node.children)
    }))
    .filter((node) => node.name || node.url);
}

function parseOpeningHoursBanner(topLinks) {
  const banner = topLinks.find((link) => /\d{1,2}:\d{2}/.test(link.name) || /校区|开馆/.test(link.name));
  if (!banner) {
    return {
      raw: null,
      detailUrl: null,
      campuses: []
    };
  }

  const campuses = [];
  for (const match of banner.name.matchAll(OPENING_HOURS_CAMPUS_PATTERN)) {
    const campus = cleanText(match[1]);
    const hours = cleanText(match[2]);
    if (campus && hours) {
      campuses.push({ campus, hours });
    }
  }

  return {
    raw: banner.name,
    detailUrl: banner.url,
    campuses
  };
}

export function parseLibraryHeaderResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'header-data');
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw upstreamChanged('lib.jnu.edu.cn header-data response is missing data object.');
  }

  const navGroups = Array.isArray(data.navigationColumnList) ? data.navigationColumnList : [];
  const topLinks = normalizeHeaderLinks(navGroups[0]);
  const navLinks = navGroups.slice(1).flatMap((group) => normalizeHeaderLinks(group));
  const openingHours = parseOpeningHoursBanner(topLinks);

  const explicitVpnUrl = unwrapLibraryRedirectUrl(data.vpnUrl);
  const navVpnUrl = navLinks.find((link) => /webvpn\.jnu\.edu\.cn/i.test(link.url ?? ''))?.url ?? null;

  return {
    openingHours,
    vpnUrl: explicitVpnUrl ?? navVpnUrl,
    topLinks,
    navLinks
  };
}

function normalizeCatalogueNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter((node) => node && typeof node === 'object')
    .map((node) => {
      const url = unwrapLibraryRedirectUrl(node.externalLinks) ?? unwrapLibraryRedirectUrl(node.jumpLink);
      const childItems = [
        ...normalizeContentNodes(node.contentList),
        ...normalizeCatalogueNodes(node.children)
      ];
      return {
        title: stripHtml(node.title),
        subTitle: stripHtml(node.alias) || null,
        summary: stripHtml(node.remark),
        url,
        children: childItems
      };
    })
    .filter((item) => item.title || item.url);
}

function normalizeContentNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter((node) => node && typeof node === 'object')
    .map((node) => ({
      title: stripHtml(node.title),
      subTitle: stripHtml(node.subTitle) || null,
      summary: stripHtml(node.content),
      url: unwrapLibraryRedirectUrl(node.linkUrl),
      children: []
    }))
    .filter((item) => item.title || item.url);
}

export function parseLibraryNavigationResponse(payloadOrList) {
  const payloads = Array.isArray(payloadOrList) ? payloadOrList : [payloadOrList];
  const categoryMap = new Map();
  const categories = [];

  for (const payload of payloads) {
    if (payload === null || payload === undefined) continue;
    const data = unwrapLibraryEnvelope(payload, 'navigation/getprontscenescatalogue');
    if (!Array.isArray(data)) {
      throw upstreamChanged('lib.jnu.edu.cn navigation response is missing data array.');
    }

    for (const col of data) {
      if (!col || typeof col !== 'object') continue;
      const columnId = cleanText(col.columnID ?? col.columnId);
      const columnName = stripHtml(col.columnName);
      const moreUrl = unwrapLibraryRedirectUrl(col.jumpLink ?? col.jumnpLink);
      const mergedItems = [
        ...normalizeContentNodes(col.contentList),
        ...normalizeCatalogueNodes(col.catalogueList)
      ];

      const key = columnId || columnName;
      if (!key) continue;

      if (!categoryMap.has(key)) {
        const entry = {
          columnId,
          columnName,
          moreUrl,
          items: []
        };
        categoryMap.set(key, { entry, seen: new Set() });
        categories.push(entry);
      }

      const bucket = categoryMap.get(key);
      if (!bucket.entry.columnName && columnName) bucket.entry.columnName = columnName;
      if (!bucket.entry.moreUrl && moreUrl) bucket.entry.moreUrl = moreUrl;

      for (const item of mergedItems) {
        const itemKey = `${item.title}|${item.url ?? ''}`;
        if (bucket.seen.has(itemKey)) continue;
        bucket.seen.add(itemKey);
        bucket.entry.items.push(item);
      }
    }
  }

  return { categories };
}

export function parseLibrarySpacesResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'subjectspace/getSpaceInfoIntroducelist');
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) {
    throw upstreamChanged('lib.jnu.edu.cn subjectspace response is missing data.items array.');
  }

  const items = data.items
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: cleanText(entry.id),
      title: stripHtml(entry.title),
      collegeCode: cleanText(entry.collegeCode) || null,
      collegeName: stripHtml(entry.collegeName) || null,
      majorCode: cleanText(entry.majorCode) || null,
      majorName: stripHtml(entry.majorName) || null,
      introduction: stripHtml(entry.introduction),
      url: unwrapLibraryRedirectUrl(entry.spaceLink),
      domainCode: cleanText(entry.domainIdCode) || null,
      domainName: cleanText(entry.domainName) || null,
      visitCount: toIntOrZero(entry.visitCount),
      followCount: toIntOrZero(entry.followNum)
    }))
    .filter((item) => item.title || item.id);

  const totalCount = Number(data.totalCount);
  return {
    totalCount: Number.isFinite(totalCount) ? totalCount : items.length,
    items
  };
}

export function parseLibraryHotWordsResponse(payload) {
  const data = unwrapLibraryEnvelope(payload, 'articlesearch/hot-words');
  const hits = data?.hits;
  if (!hits || typeof hits !== 'object') {
    throw upstreamChanged('lib.jnu.edu.cn hot-words response is missing data.hits.');
  }
  const totalHits = Number(hits.total ?? 0);
  if (!Array.isArray(hits.source) && !(hits.source == null && totalHits === 0)) {
    throw upstreamChanged('lib.jnu.edu.cn hot-words response is missing data.hits.source array.');
  }

  const rawSource = Array.isArray(hits.source) ? hits.source : [];
  const items = rawSource
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      word: stripHtml(entry.word),
      frequency: toIntOrZero(entry.frequency),
      articles: Array.isArray(entry.articles) ? entry.articles : (entry.articles ?? null)
    }))
    .filter((item) => item.word);

  return {
    totalHits: Number.isFinite(totalHits) ? totalHits : items.length,
    items
  };
}
