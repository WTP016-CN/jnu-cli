import { readFile } from 'node:fs/promises';

import { CliError, invalidArgument, upstreamChanged } from '../lib/errors.js';
import { isMockMode } from '../lib/mock.js';
import { notCaptured } from '../lib/not-captured.js';
import { paceRequest } from '../lib/rate-limit.js';
import {
  LIBRARY_BASE_URL,
  parseLibraryHoldingsHtml,
  parseLibrarySearchResponse
} from '../parsers/library-parser.js';

export const LIBRARY_ENTRY_URL = `${LIBRARY_BASE_URL}/`;
export const LIBRARY_SEARCH_PATH = '/gateway/articlesearch/api/search/asset-search@4';
export const LIBRARY_OPAC_HOLDINGS_URL = 'https://libjz.jnu.edu.cn/opac/search';

const FIELD_SYMBOL_MAP = Object.freeze({
  any: 'TKS',
  tks: 'TKS',
  title: 'T',
  t: 'T',
  keyword: 'K',
  subject: 'K',
  k: 'K',
  author: 'A',
  a: 'A',
  abstract: 'S',
  s: 'S',
  organ: 'O',
  o: 'O',
  series: 'TS',
  ts: 'TS',
  journal: 'P',
  publication: 'P',
  p: 'P',
  publisher: 'PU',
  pu: 'PU',
  callno: 'LC',
  clc: 'LC',
  lc: 'LC',
  discipline: 'CC',
  cc: 'CC',
  doi: 'DI',
  di: 'DI',
  fund: 'F',
  f: 'F',
  issn: 'IS',
  is: 'IS',
  isbn: 'TKS'
});

function normalizeLanguageFilter(lang) {
  if (lang === undefined || lang === null || lang === '') return null;
  const normalized = String(lang).trim().toLowerCase();
  if (['zh', 'cn'].includes(normalized)) return 'zh';
  if (['en', 'west'].includes(normalized)) return 'en';
  throw invalidArgument(`Invalid --lang "${lang}". Use "zh" or "en".`);
}

function resolveHoldingsLocalBase(lang = 'zh') {
  const normalized = String(lang || 'zh').toLowerCase();
  if (['zh', 'cn'].includes(normalized)) return 'JNU01';
  if (['en', 'west'].includes(normalized)) return 'JNU09';
  throw invalidArgument(`Invalid --lang "${lang}". Use "zh" (中文文献 JNU01) or "en" (西文文献 JNU09).`);
}

export function buildLibrarySearchBody({ keyword, fieldSymbol = 'TKS', page = 1, limit = 20 }) {
  const paramKey = `@${fieldSymbol}_1_0_f`;
  return {
    aggsField: null,
    usePreference: false,
    sortTypes: '',
    rule: {
      ruleBody: `${fieldSymbol}=${paramKey}`,
      ruleParameters: [
        {
          key: paramKey,
          value: keyword
        }
      ]
    },
    filterRule: {
      ruleBody: '',
      ruleParameters: []
    },
    sort: '',
    sortMode: null,
    searchFilterRule: {
      ruleBody: '',
      ruleParameters: []
    },
    rf: {
      ruleBody: '',
      ruleParameters: []
    },
    requestAggsType: 1,
    pageIndex: page,
    pageSize: limit,
    keywords: keyword,
    useCE: null,
    useSynonym: null
  };
}

async function readLocalMockTable() {
  const file = process.env.JNU_MOCK_FILE;
  if (!file) return {};
  return JSON.parse(await readFile(file, 'utf8'));
}

async function fetchLibrarySearch(body, { fetchImpl } = {}) {
  if (isMockMode() && !fetchImpl) {
    const table = await readLocalMockTable();
    const key = `LIB POST ${LIBRARY_SEARCH_PATH}`;
    if (key in table) return table[key];
    throw new CliError('UPSTREAM_ERROR', `No mock library search fixture for ${key}`);
  }

  await paceRequest('library', 400);
  const baseUrl = (process.env.JNU_LIBRARY_BASE_URL || LIBRARY_BASE_URL).replace(/\/+$/, '');
  const url = `${baseUrl}${LIBRARY_SEARCH_PATH}`;
  const doFetch = fetchImpl ?? globalThis.fetch;

  let res;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        Referer: `${baseUrl}/articlesearch/web_searchingResult`,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) jnu-cli/0.3'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('NETWORK_ERROR', `Failed to reach JNU Library search (${url}): ${error.message}`, {
      hint: 'Check network connectivity to lib.jnu.edu.cn.',
      cause: error
    });
  }

  if (res.status === 429) {
    throw new CliError('RATE_LIMITED', 'lib.jnu.edu.cn rate-limited the request (HTTP 429).', {
      hint: 'Wait before retrying and avoid high-frequency queries.',
      details: { url, status: res.status }
    });
  }
  if (res.status === 401 || res.status === 403) {
    throw new CliError('UPSTREAM_ERROR', `lib.jnu.edu.cn rejected the search request (HTTP ${res.status}).`, {
      hint: 'Access may require campus network or an updated request context. Re-capture traffic with `jnu-cli dev capture --url https://lib.jnu.edu.cn/`.',
      details: { url, status: res.status }
    });
  }

  const text = await res.text();
  if (!res.ok) {
    throw new CliError('UPSTREAM_ERROR', `lib.jnu.edu.cn returned HTTP ${res.status} for ${LIBRARY_SEARCH_PATH}.`, {
      details: { url, status: res.status, snippet: text.slice(0, 200) }
    });
  }

  try {
    return JSON.parse(text);
  } catch {
    throw upstreamChanged(`lib.jnu.edu.cn returned non-JSON content for ${LIBRARY_SEARCH_PATH} (HTTP ${res.status}).`, {
      status: res.status,
      snippet: text.slice(0, 200)
    });
  }
}

async function fetchOpacHtml(queryString) {
  if (isMockMode()) {
    const table = await readLocalMockTable();
    const key = `OPAC ${queryString}`;
    if (key in table) return table[key];
    throw new CliError('UPSTREAM_ERROR', `No mock OPAC fixture for ${queryString}`);
  }

  throw notCaptured(
    'libjz.jnu.edu.cn OPAC holdings',
    `Capture per-copy OPAC holdings traffic from ${LIBRARY_OPAC_HOLDINGS_URL} with \`jnu-cli dev capture --url ${LIBRARY_OPAC_HOLDINGS_URL} --include-html\`.`
  );
}

export async function searchLibrary({
  query,
  field = 'any',
  lang,
  campus,
  page = 1,
  limit = 20,
  raw = false,
  fetchImpl
} = {}) {
  const keyword = String(query ?? '').trim();
  if (!keyword) {
    throw invalidArgument('Missing --query <keyword> for `jnu-cli library search`.');
  }
  const fieldKey = String(field || 'any').trim().toLowerCase();
  const fieldSymbol = FIELD_SYMBOL_MAP[fieldKey];
  if (!fieldSymbol) {
    throw invalidArgument(
      `Invalid --field "${field}". Supported: any, title, keyword, subject, author, abstract, organ, series, journal, publisher, callno, discipline, doi, fund, issn, isbn.`
    );
  }
  const langFilter = normalizeLanguageFilter(lang);
  const pageIndex = Number.isInteger(page) && page >= 1 ? page : 1;
  const pageSize = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 100) : 20;

  const requestBody = buildLibrarySearchBody({ keyword, fieldSymbol, page: pageIndex, limit: pageSize });
  const payload = await fetchLibrarySearch(requestBody, { fetchImpl });
  const parsed = parseLibrarySearchResponse(payload);

  let items = parsed.items;
  if (langFilter) {
    items = items.filter((item) => {
      const code = String(item.language ?? '').toLowerCase();
      if (!code) return false;
      if (langFilter === 'zh') return code === 'zh' || code === 'cn' || code.startsWith('zh-') || code.startsWith('chi');
      if (langFilter === 'en') return code === 'en' || code.startsWith('en-') || code.startsWith('eng');
      return code === langFilter;
    });
  }
  const campusFilter = campus ? String(campus).trim() : null;
  if (campusFilter) {
    items = items.filter(
      (item) =>
        item.campuses.some((c) => c.includes(campusFilter)) ||
        item.availablePlaces.some((place) => place.includes(campusFilter))
    );
  }

  return {
    entryUrl: LIBRARY_ENTRY_URL,
    query: keyword,
    field: fieldSymbol,
    page: pageIndex,
    limit: pageSize,
    langFilter,
    campusFilter,
    totalHits: parsed.totalHits,
    counts: parsed.counts,
    count: items.length,
    items,
    ...(raw ? { raw: payload } : {})
  };
}

export async function getLibraryHoldings({ doc, lang = 'zh', campus, availableOnly = false } = {}) {
  const rawDoc = String(doc ?? '').trim();
  if (!rawDoc) {
    throw invalidArgument('Missing --doc <docNumber> for `jnu-cli library holdings`.');
  }
  const docNumber = rawDoc.padStart(9, '0');
  const localBase = resolveHoldingsLocalBase(lang);
  const qs = `func=item-global&doc_library=${localBase}&doc_number=${encodeURIComponent(docNumber)}`;
  const html = await fetchOpacHtml(qs);
  let items = parseLibraryHoldingsHtml(html);

  if (campus) {
    const q = String(campus).trim();
    items = items.filter((item) => item.campus.includes(q) || item.subLibrary.includes(q) || item.location.includes(q));
  }
  if (availableOnly) {
    items = items.filter((item) => item.available);
  }

  return {
    docNumber,
    base: localBase,
    campusFilter: campus ?? null,
    availableOnly: Boolean(availableOnly),
    count: items.length,
    availableCount: items.filter((item) => item.available).length,
    items
  };
}
