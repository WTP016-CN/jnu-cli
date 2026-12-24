import { CliError, invalidArgument } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  DUTY_BASE_URL,
  DUTY_LIST_URL,
  DUTY_PORTAL_URL,
  buildDutyUnitUrl,
  parseDutyDirectoryHtml,
  parseDutyUnitRosterHtml
} from '../parsers/duty-parser.js';

export const DUTY_HOST = 'webapi4.jnu.edu.cn';
export { DUTY_BASE_URL, DUTY_LIST_URL, DUTY_PORTAL_URL };

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if webapi4.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service duty`).';

export async function listDutySchedules({
  category,
  search,
  available = false,
  page = 1,
  limit = 100,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist = true
} = {}) {
  let html;
  let sourceUrl = DUTY_BASE_URL;
  const useMock = isMockMode() && !fetchImpl;

  if (useMock) {
    const entry = await readMockRoute('DUTY GET /jqzb/', { loginHint: LOGIN_HINT });
    html = typeof entry === 'string' ? entry : String(entry?.html ?? '');
  } else {
    const fetched = await withServiceSession(
      {
        service: 'duty',
        host: DUTY_HOST,
        entryUrl: DUTY_BASE_URL,
        paceKey: 'duty',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      ({ requestHtml }) => requestHtml(DUTY_BASE_URL, { referer: DUTY_PORTAL_URL })
    );
    html = fetched.html;
    sourceUrl = fetched.url;
  }

  const parsed = parseDutyDirectoryHtml(html, { baseUrl: sourceUrl });
  if (!useMock && parsed.units.length === 0 && !/contentNav|getUnits\.php/i.test(html)) {
    throw new CliError('UPSTREAM_CHANGED', 'webapi4.jnu.edu.cn/jqzb/ returned an unexpected HTML structure.', {
      hint: 'Capture current traffic with `jnu-cli dev capture --service duty` and update the parser.'
    });
  }

  const categoryFilter = category ? String(category).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.units.filter((item) => {
    if (available && !item.hasData) return false;
    if (categoryFilter && !String(item.category ?? '').toLowerCase().includes(categoryFilter)) return false;
    if (keyword) {
      const haystack = `${item.unit ?? ''} ${item.category ?? ''} ${item.unitId ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const offset = (page - 1) * limit;
  const sliced = filtered.slice(offset, offset + limit);
  return {
    sourceUrl,
    portalUrl: DUTY_PORTAL_URL,
    title: parsed.title,
    page,
    ...(category ? { category } : {}),
    ...(keyword ? { search } : {}),
    ...(available ? { availableOnly: true } : {}),
    categories: parsed.categories,
    totalUnits: parsed.units.length,
    availableUnits: parsed.units.filter((item) => item.hasData).length,
    totalMatched: filtered.length,
    count: sliced.length,
    units: sliced,
    ...(raw ? { raw: html } : {})
  };
}

export async function viewDutyRoster({
  id,
  unit,
  teacher,
  date,
  search,
  limit = 100,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist = true
} = {}) {
  const useMock = isMockMode() && !fetchImpl;
  const hasId = id !== undefined && id !== null && String(id).trim() !== '';
  const hasUnit = unit !== undefined && unit !== null && String(unit).trim() !== '';

  if (hasId && hasUnit) {
    throw invalidArgument('Pass either --id <unitId> or --unit <name>, not both.', {
      hint: 'Run `jnu-cli duty list --available` to look up unit IDs and names.'
    });
  }
  if (!hasId && !hasUnit) {
    throw invalidArgument('Provide --id <unitId> or --unit <name> to view a unit holiday duty roster.', {
      hint: 'Run `jnu-cli duty list --available` to see units that have uploaded duty rosters.'
    });
  }

  let resolvedUnitId = null;
  let detailUrl = null;
  if (hasId) {
    detailUrl = buildDutyUnitUrl(id);
    resolvedUnitId = String(id).trim();
  }

  let matchedUnit = null;
  let holidayTitle = null;
  let detailHtml = '';

  const runLookup = async ({ fetchDirectory, fetchUnitHtml }) => {
    if (!hasId) {
      const dir = await fetchDirectory();
      const directory = parseDutyDirectoryHtml(dir.html, { baseUrl: dir.url });
      if (!useMock && directory.units.length === 0 && !/contentNav|getUnits\.php/i.test(dir.html)) {
        throw new CliError('UPSTREAM_CHANGED', 'webapi4.jnu.edu.cn/jqzb/ returned an unexpected HTML structure.', {
          hint: 'Capture current traffic with `jnu-cli dev capture --service duty` and update the parser.'
        });
      }
      holidayTitle = directory.title;
      matchedUnit = resolveUnitFromDirectory(directory.units, unit);
      if (!matchedUnit.hasData) {
        return {
          earlyResult: {
            sourceUrl: dir.url,
            portalUrl: DUTY_PORTAL_URL,
            ...(holidayTitle ? { holidayTitle } : {}),
            unitId: null,
            unit: matchedUnit.unit,
            ...(matchedUnit.category ? { category: matchedUnit.category } : {}),
            hasData: false,
            message: `${matchedUnit.unit}暂未上传本假期值班表。`,
            totalMatched: 0,
            count: 0,
            entries: []
          }
        };
      }
      if (matchedUnit.isImageOnly || !matchedUnit.unitId) {
        return {
          earlyResult: {
            sourceUrl: dir.url,
            portalUrl: DUTY_PORTAL_URL,
            ...(holidayTitle ? { holidayTitle } : {}),
            unitId: null,
            unit: matchedUnit.unit,
            ...(matchedUnit.category ? { category: matchedUnit.category } : {}),
            hasData: true,
            isImageOnly: true,
            imageUrl: new URL('image/all.png', DUTY_BASE_URL).href,
            totalMatched: 0,
            count: 0,
            entries: []
          }
        };
      }
      resolvedUnitId = matchedUnit.unitId;
      detailUrl = buildDutyUnitUrl(resolvedUnitId);
    }

    const detail = await fetchUnitHtml(detailUrl, resolvedUnitId);
    detailHtml = detail.html;
    detailUrl = detail.url;
    return { earlyResult: null };
  };

  let outcome;
  if (useMock) {
    outcome = await runLookup({
      fetchDirectory: async () => {
        const entry = await readMockRoute('DUTY GET /jqzb/', { loginHint: LOGIN_HINT });
        return { html: typeof entry === 'string' ? entry : String(entry?.html ?? ''), url: DUTY_BASE_URL };
      },
      fetchUnitHtml: async (url, unitId) => {
        const entry = await readMockRoute(`DUTY GET /jqzb/getUnits.php?unitId=${unitId}`, { loginHint: LOGIN_HINT });
        return { html: typeof entry === 'string' ? entry : String(entry?.html ?? ''), url };
      }
    });
  } else {
    outcome = await withServiceSession(
      {
        service: 'duty',
        host: DUTY_HOST,
        entryUrl: DUTY_BASE_URL,
        paceKey: 'duty',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: false,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      ({ requestHtml, exchangeCas }) => {
        let directoryVerified = false;
        return runLookup({
          fetchDirectory: async () => {
            let res = await requestHtml(DUTY_BASE_URL, { referer: DUTY_PORTAL_URL });
            if (res.html.trim() === '') {
              const exchange = await exchangeCas();
              if (exchange.ok) {
                res = await requestHtml(DUTY_BASE_URL, { referer: DUTY_PORTAL_URL, retryOnCas: false });
              }
            }
            if (res.html.trim() === '') {
              throw new CliError('LOGIN_REQUIRED', `${DUTY_HOST} returned an empty directory response.`, {
                hint: LOGIN_HINT
              });
            }
            directoryVerified = true;
            return res;
          },
          fetchUnitHtml: async (url) => {
            const unitRequestOptions = {
              referer: DUTY_BASE_URL,
              headers: { 'X-Requested-With': 'XMLHttpRequest' }
            };
            const res = await requestHtml(url, unitRequestOptions);
            if (res.html.trim() !== '' || directoryVerified) {
              return res;
            }
            // Empty getUnits.php body can indicate either an unpopulated unitId or an expired session.
            // Probe /jqzb/ without auto-retry so we can distinguish an active session from auth expiry.
            let sessionExpired = false;
            try {
              const dirProbe = await requestHtml(DUTY_BASE_URL, {
                referer: DUTY_PORTAL_URL,
                retryOnCas: false
              });
              sessionExpired = dirProbe.html.trim() === '';
            } catch (error) {
              if (error?.code === 'LOGIN_REQUIRED') {
                sessionExpired = true;
              } else {
                throw error;
              }
            }
            if (!sessionExpired) {
              directoryVerified = true;
              return res;
            }
            const exchange = await exchangeCas();
            if (!exchange.ok) {
              throw new CliError('LOGIN_REQUIRED', `${DUTY_HOST} session expired.`, {
                hint: LOGIN_HINT,
                ...(exchange.attempted ? { details: { reason: exchange.reason } } : {})
              });
            }
            return requestHtml(url, { ...unitRequestOptions, retryOnCas: false });
          }
        });
      }
    );
  }

  if (outcome.earlyResult) {
    return outcome.earlyResult;
  }

  if (detailHtml.trim() === '') {
    return {
      sourceUrl: detailUrl,
      portalUrl: DUTY_PORTAL_URL,
      ...(holidayTitle ? { holidayTitle } : {}),
      unitId: resolvedUnitId,
      unit: matchedUnit?.unit ?? null,
      ...(matchedUnit?.category ? { category: matchedUnit.category } : {}),
      hasData: false,
      message: 'No holiday duty roster data was returned for this unitId.',
      totalMatched: 0,
      count: 0,
      entries: [],
      ...(raw ? { raw: detailHtml } : {})
    };
  }

  const parsed = parseDutyUnitRosterHtml(detailHtml, {
    unitId: resolvedUnitId,
    fallbackUnit: matchedUnit?.unit ?? null
  });
  if (parsed.entries.length === 0 && !/<table\b|table_show/i.test(detailHtml)) {
    throw new CliError('UPSTREAM_CHANGED', 'webapi4.jnu.edu.cn/jqzb/getUnits.php returned an unexpected HTML structure.', {
      hint: 'Capture current traffic with `jnu-cli dev capture --service duty` and update the parser.'
    });
  }

  const teacherFilter = teacher ? String(teacher).trim().toLowerCase() : null;
  const dateFilter = date ? String(date).trim() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;

  const filtered = parsed.entries.filter((entry) => {
    if (teacherFilter) {
      const people = `${entry.teacher ?? ''} ${entry.leader ?? ''}`.toLowerCase();
      if (!people.includes(teacherFilter)) return false;
    }
    if (dateFilter && String(entry.date ?? '') !== dateFilter) return false;
    if (keyword) {
      const haystack = [
        entry.unit,
        entry.date,
        entry.teacher,
        entry.phone,
        entry.mobile,
        entry.location,
        entry.leader,
        entry.leaderPhone,
        entry.remark
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    sourceUrl: detailUrl,
    portalUrl: DUTY_PORTAL_URL,
    ...(holidayTitle ? { holidayTitle } : {}),
    unitId: resolvedUnitId,
    unit: parsed.unit,
    ...(matchedUnit?.category ? { category: matchedUnit.category } : {}),
    ...(parsed.title ? { title: parsed.title } : {}),
    ...(parsed.unitRemark ? { unitRemark: parsed.unitRemark } : {}),
    hasData: true,
    ...(teacher ? { teacher } : {}),
    ...(date ? { date } : {}),
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    entries: sliced,
    ...(raw ? { raw: detailHtml } : {})
  };
}

function resolveUnitFromDirectory(units, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  const exact = units.filter((item) => String(item.unit ?? '').trim().toLowerCase() === needle);
  if (exact.length === 1) return exact[0];

  const partial = units.filter((item) => String(item.unit ?? '').toLowerCase().includes(needle));
  if (partial.length === 1) return partial[0];
  if (partial.length === 0) {
    throw invalidArgument(`No holiday duty unit matched "${query}".`, {
      hint: 'Run `jnu-cli duty list` to see all available units.'
    });
  }
  throw invalidArgument(
    `Multiple holiday duty units (${partial.length}) matched "${query}". Pass a more exact --unit or use --id.`,
    {
      matches: partial.slice(0, 12).map((item) => ({
        unitId: item.unitId,
        unit: item.unit,
        category: item.category,
        hasData: item.hasData
      }))
    }
  );
}
