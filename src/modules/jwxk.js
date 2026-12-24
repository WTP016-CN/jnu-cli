import { CliError, invalidArgument, upstreamChanged } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  JWXK_CAMPUS_MAP,
  JWXK_TAB_TYPES,
  parseJwxkClassDetail,
  parseJwxkCourses,
  parseJwxkRounds,
  parseJwxkStudentContext,
  resolveJwxkCampusCode,
  resolveJwxkTabType,
  sanitizeJwxkRaw
} from '../parsers/jwxk-parser.js';

export const JWXK_URL = 'https://jwxk.jnu.edu.cn';
export const JWXK_ENTRY_URL = `${JWXK_URL}/`;
export const JWXK_REGISTER_PATH = '/xsxkapp/sys/xsxkapp/student/register.do';
export const JWXK_BATCH_PATH = '/xsxkapp/sys/xsxkapp/elective/batch.do';
export const JWXK_XKXF_PATH = '/xsxkapp/sys/xsxkapp/student/xkxf.do';
export const JWXK_VOLUNTEER_RESULT_PATH = '/xsxkapp/sys/xsxkapp/elective/volunteerResult.do';
export const JWXK_COURSE_RESULT_PATH = '/xsxkapp/sys/xsxkapp/elective/courseResult.do';
export const JWXK_RECOMMENDED_COURSE_PATH = '/xsxkapp/sys/xsxkapp/elective/recommendedCourse.do';
export const JWXK_PROGRAM_COURSE_PATH = '/xsxkapp/sys/xsxkapp/elective/programCourse.do';
export const JWXK_PUBLIC_COURSE_PATH = '/xsxkapp/sys/xsxkapp/elective/publicCourse.do';
export const JWXK_CLASS_DETAIL_PATH = '/xsxkapp/sys/xsxkapp/publicinfo/queryjxb.do';

const JWXK_PRE_REFERER = `${JWXK_URL}/xsxkapp/sys/xsxkapp/*default/curriculavariable.do`;
const JWXK_MAIN_REFERER = `${JWXK_URL}/xsxkapp/sys/xsxkapp/*default/grablessons.do`;

export const JWXK_MOCK_ROUTES = Object.freeze({
  student: 'JWXK GET /xsxkapp/sys/xsxkapp/student/2026000001.do',
  credit: 'JWXK POST /xsxkapp/sys/xsxkapp/student/xkxf.do',
  volunteerResult: 'JWXK GET /xsxkapp/sys/xsxkapp/elective/volunteerResult.do',
  courseResult: 'JWXK GET /xsxkapp/sys/xsxkapp/elective/courseResult.do',
  recommendedCourse: 'JWXK POST /xsxkapp/sys/xsxkapp/elective/recommendedCourse.do',
  programCourse: 'JWXK POST /xsxkapp/sys/xsxkapp/elective/programCourse.do',
  publicCourse: 'JWXK POST /xsxkapp/sys/xsxkapp/elective/publicCourse.do',
  classDetail: 'JWXK GET /xsxkapp/sys/xsxkapp/publicinfo/queryjxb.do'
});

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if jwxk.jnu.edu.cn still requires browser login, run `jnu-cli auth refresh --service jwxk` or `jnu-cli auth login --service jwxk`).';
const AUTH_EXPIRED_MSG_PATTERN = /未登录|登录|token|过期|失效|认证|session|login|expired|unauth/i;
const JWXK_AUTH_EXPIRED_KEY = Symbol('jwxkAuthExpired');
const JWXK_PACE_MS = 500;

export function checkJwxkEnvelope(payload, endpoint) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw upstreamChanged(`Unexpected response from jwxk.jnu.edu.cn ${endpoint}.`);
  }

  const code = payload.code;
  const msg = String(payload.msg ?? payload.message ?? payload.error ?? '').trim();

  if (isTruthyFlag(payload.keyExpired)) {
    const err = new CliError('LOGIN_REQUIRED', msg || 'jwxk.jnu.edu.cn session token has expired.', {
      hint: LOGIN_HINT,
      details: { endpoint, code: code ?? null, keyExpired: true }
    });
    err[JWXK_AUTH_EXPIRED_KEY] = true;
    throw err;
  }

  if (code !== '1' && code !== 1) {
    if (code === '401' || code === 401 || AUTH_EXPIRED_MSG_PATTERN.test(msg)) {
      const err = new CliError('LOGIN_REQUIRED', msg || 'jwxk.jnu.edu.cn session expired or login required.', {
        hint: LOGIN_HINT,
        details: { endpoint, code: code ?? null }
      });
      err[JWXK_AUTH_EXPIRED_KEY] = true;
      throw err;
    }
    throw new CliError(
      'UPSTREAM_ERROR',
      `jwxk.jnu.edu.cn ${endpoint} returned code ${code ?? 'unknown'}${msg ? `: ${msg}` : ''}.`,
      {
        details: { endpoint, code: code ?? null }
      }
    );
  }
}

export async function ensureJwxkSession(
  ctx,
  {
    casExchange = null,
    casFinalUrl = null,
    forceRefresh = false,
    ignoreToken = null,
    allowCasFallback = true,
    retryOnCas = true,
    getCasExchange,
    getBootstrappedSession
  } = {}
) {
  if (!forceRefresh) {
    const savedToken = textOrNull(ctx.state?.jwxk?.token);
    const savedStudentCode = textOrNull(ctx.state?.jwxk?.studentCode);
    if (savedToken && savedStudentCode && savedToken !== ignoreToken) {
      return { token: savedToken, studentCode: savedStudentCode, fromCache: true };
    }
  }

  return bootstrapJwxkSession(ctx, {
    casExchange,
    casFinalUrl,
    forceRefresh,
    ignoreToken,
    allowCasFallback,
    retryOnCas,
    getCasExchange,
    getBootstrappedSession
  });
}

export async function listJwxkRounds({ raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  if (isMockMode() && !fetchImpl) {
    const studentRes = await readMockRoute(JWXK_MOCK_ROUTES.student, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(studentRes, JWXK_MOCK_ROUTES.student);
    const rounds = parseJwxkRounds(studentRes);
    return {
      entryUrl: JWXK_URL,
      student: parseJwxkStudentContext(studentRes),
      count: rounds.length,
      rounds,
      ...(raw ? { raw: sanitizeJwxkRaw(studentRes) } : {})
    };
  }

  return withJwxkSession({ state, fetchImpl, browserSsoImpl, persist }, async (ctx, session) => {
    const { studentRes, batchRes, rounds } = await fetchStudentAndRounds(ctx, session);
    return {
      entryUrl: JWXK_URL,
      student: parseJwxkStudentContext(studentRes),
      count: rounds.length,
      rounds,
      ...(raw ? { raw: sanitizeJwxkRaw(batchRes ? { student: studentRes, batch: batchRes } : studentRes) } : {})
    };
  });
}

export async function listSelectedCourses({ roundId, raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  if (isMockMode() && !fetchImpl) {
    const studentRes = await readMockRoute(JWXK_MOCK_ROUTES.student, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(studentRes, JWXK_MOCK_ROUTES.student);
    const rounds = parseJwxkRounds(studentRes);
    const round = resolveTargetRound(rounds, roundId);
    const resultRoute = round.typeCode === '01'
      ? JWXK_MOCK_ROUTES.volunteerResult
      : JWXK_MOCK_ROUTES.courseResult;
    const resultRes = await readMockRoute(resultRoute, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(resultRes, resultRoute);

    let creditRes = null;
    try {
      creditRes = await readMockRoute(JWXK_MOCK_ROUTES.credit, { loginHint: LOGIN_HINT });
      checkJwxkEnvelope(creditRes, JWXK_MOCK_ROUTES.credit);
    } catch (error) {
      if (error instanceof CliError && error.code === 'LOGIN_REQUIRED') throw error;
      creditRes = null;
    }

    const courses = parseJwxkCourses(resultRes, { defaultSelected: true });
    return {
      entryUrl: JWXK_URL,
      roundId: round.roundId,
      roundName: round.roundName,
      roundType: round.typeName,
      term: round.term,
      creditSummary: parseJwxkStudentContext(studentRes, creditRes),
      count: courses.length,
      courses,
      ...(raw ? { raw: sanitizeJwxkRaw({ result: resultRes, credit: creditRes }) } : {})
    };
  }

  return withJwxkSession({ state, fetchImpl, browserSsoImpl, persist }, async (ctx, session) => {
    const { studentRes, rounds } = await fetchStudentAndRounds(ctx, session);
    const round = resolveTargetRound(rounds, roundId);
    const referer = roundReferer(round);
    const resultBasePath = round.typeCode === '01'
      ? JWXK_VOLUNTEER_RESULT_PATH
      : JWXK_COURSE_RESULT_PATH;
    const resultQuery =
      `?timestamp=${Date.now()}&studentCode=${encodeURIComponent(session.studentCode)}&electiveBatchCode=${encodeURIComponent(round.roundId)}`;

    const resultRes = await ctx.requestJson('GET', `${resultBasePath}${resultQuery}`, {
      referer,
      headers: () => ({ token: session.token })
    });
    checkJwxkEnvelope(resultRes, resultBasePath);

    let creditRes = null;
    try {
      creditRes = await ctx.requestJson('POST', JWXK_XKXF_PATH, {
        referer,
        origin: JWXK_URL,
        headers: () => ({ token: session.token }),
        form: {
          xh: session.studentCode,
          xklcdm: round.roundId,
          xklclx: round.batchType || '01'
        }
      });
      checkJwxkEnvelope(creditRes, JWXK_XKXF_PATH);
    } catch (error) {
      if (error instanceof CliError && (error.code === 'LOGIN_REQUIRED' || error.code === 'RATE_LIMITED')) {
        throw error;
      }
      creditRes = null;
    }

    const courses = parseJwxkCourses(resultRes, { defaultSelected: true });
    return {
      entryUrl: JWXK_URL,
      roundId: round.roundId,
      roundName: round.roundName,
      roundType: round.typeName,
      term: round.term,
      creditSummary: parseJwxkStudentContext(studentRes, creditRes),
      count: courses.length,
      courses,
      ...(raw ? { raw: sanitizeJwxkRaw({ result: resultRes, credit: creditRes }) } : {})
    };
  });
}

export async function listSelectableCourses({
  roundId,
  type,
  search,
  category,
  campus,
  page = 1,
  limit = 30,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist
} = {}) {
  const typeText = type !== undefined && type !== null ? String(type).trim() : '';
  const explicitTab = typeText ? resolveJwxkTabType(typeText) : null;
  if (typeText && !explicitTab) {
    throw invalidArgument(`Unknown course list type "${type}".`, {
      supported: [...JWXK_TAB_TYPES]
    });
  }

  const campusText = campus !== undefined && campus !== null ? String(campus).trim() : '';
  const explicitCampusCode = campusText ? resolveJwxkCampusCode(campusText) : null;
  if (campusText && explicitCampusCode === null) {
    throw invalidArgument(`Unknown campus "${campus}".`, {
      supported: Object.entries(JWXK_CAMPUS_MAP).map(([code, name]) => `${code} (${name})`)
    });
  }

  if (!Number.isInteger(page) || page < 1) {
    throw invalidArgument('--page must be a positive integer.');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw invalidArgument('--limit must be an integer between 1 and 200.');
  }

  const searchText = search !== undefined && search !== null ? String(search).trim() : '';
  const categoryText = category !== undefined && category !== null ? String(category).trim() : '';

  if (isMockMode() && !fetchImpl) {
    const studentRes = await readMockRoute(JWXK_MOCK_ROUTES.student, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(studentRes, JWXK_MOCK_ROUTES.student);
    const rounds = parseJwxkRounds(studentRes);
    const round = resolveTargetRound(rounds, roundId);
    const teachingClassType = explicitTab ?? pickDefaultTabType(round);
    const routeKey = mockCourseRouteForType(teachingClassType);
    const courseRes = await readMockRoute(routeKey, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(courseRes, routeKey);

    return formatSelectableCoursesResult({
      round,
      teachingClassType,
      courseRes,
      category: categoryText || undefined,
      campus: campusText || undefined,
      explicitCampusCode,
      search: searchText || undefined,
      page,
      limit,
      raw
    });
  }

  return withJwxkSession({ state, fetchImpl, browserSsoImpl, persist }, async (ctx, session) => {
    const { studentRes, rounds } = await fetchStudentAndRounds(ctx, session);
    const round = resolveTargetRound(rounds, roundId);
    const teachingClassType = explicitTab ?? pickDefaultTabType(round);
    const endpoint = courseEndpointForType(teachingClassType);
    const referer = roundReferer(round);

    const studentCampusCode = studentRes?.data?.campus !== undefined && studentRes?.data?.campus !== null
      ? String(studentRes.data.campus).trim()
      : '';
    const campusCode = explicitCampusCode !== null
      ? explicitCampusCode
      : (teachingClassType === 'QXKC' ? '' : studentCampusCode);

    const needsCheckCapacity = teachingClassType === 'TJKC'
      || (teachingClassType === 'FANKC' && round.typeCode === '02');

    const querySetting = {
      data: {
        studentCode: session.studentCode,
        campus: campusCode,
        electiveBatchCode: round.roundId,
        isMajor: '1',
        teachingClassType,
        checkConflict: '2',
        ...(needsCheckCapacity ? { checkCapacity: '2' } : {}),
        queryContent: searchText
      },
      pageSize: String(limit),
      pageNumber: String(page - 1),
      order: ''
    };

    const form = {
      querySetting: JSON.stringify(querySetting),
      ...(teachingClassType === 'QXKC' ? { electiveBatchCode: round.roundId } : {})
    };

    const courseRes = await ctx.requestJson('POST', endpoint, {
      referer,
      origin: JWXK_URL,
      headers: () => ({ token: session.token }),
      form
    });
    checkJwxkEnvelope(courseRes, endpoint);

    return formatSelectableCoursesResult({
      round,
      teachingClassType,
      courseRes,
      category: categoryText || undefined,
      campus: campusText || undefined,
      explicitCampusCode,
      search: searchText || undefined,
      page,
      limit,
      raw
    });
  });
}

export async function getJwxkClassDetail({ roundId, classId, raw = false, state, fetchImpl, browserSsoImpl, persist } = {}) {
  const normalizedClassId = classId !== undefined && classId !== null ? String(classId).trim() : '';
  if (!normalizedClassId) {
    throw invalidArgument('--class-id is required.', {
      option: '--class-id'
    });
  }

  const requestedRoundId = roundId !== undefined && roundId !== null ? String(roundId).trim() : '';

  if (isMockMode() && !fetchImpl) {
    let resolvedRoundId = requestedRoundId;
    if (!resolvedRoundId) {
      const studentRes = await readMockRoute(JWXK_MOCK_ROUTES.student, { loginHint: LOGIN_HINT });
      checkJwxkEnvelope(studentRes, JWXK_MOCK_ROUTES.student);
      const rounds = parseJwxkRounds(studentRes);
      const round = resolveTargetRound(rounds, null);
      resolvedRoundId = round.roundId;
    }

    const detailRes = await readMockRoute(JWXK_MOCK_ROUTES.classDetail, { loginHint: LOGIN_HINT });
    checkJwxkEnvelope(detailRes, JWXK_MOCK_ROUTES.classDetail);
    return {
      entryUrl: JWXK_URL,
      roundId: resolvedRoundId,
      classId: normalizedClassId,
      detail: parseJwxkClassDetail(detailRes),
      ...(raw ? { raw: sanitizeJwxkRaw(detailRes) } : {})
    };
  }

  return withJwxkSession({ state, fetchImpl, browserSsoImpl, persist }, async (ctx, session) => {
    let resolvedRoundId = requestedRoundId;
    let referer = JWXK_MAIN_REFERER;
    if (!resolvedRoundId) {
      const { rounds } = await fetchStudentAndRounds(ctx, session);
      const round = resolveTargetRound(rounds, null);
      resolvedRoundId = round.roundId;
      referer = roundReferer(round);
    }

    const detailUrl =
      `${JWXK_CLASS_DETAIL_PATH}?xklcdm=${encodeURIComponent(resolvedRoundId)}&jxbid=${encodeURIComponent(normalizedClassId)}`;
    const detailRes = await ctx.requestJson('GET', detailUrl, {
      referer,
      headers: () => ({ token: session.token })
    });
    checkJwxkEnvelope(detailRes, JWXK_CLASS_DETAIL_PATH);

    return {
      entryUrl: JWXK_URL,
      roundId: resolvedRoundId,
      classId: normalizedClassId,
      detail: parseJwxkClassDetail(detailRes),
      ...(raw ? { raw: sanitizeJwxkRaw(detailRes) } : {})
    };
  });
}

async function withJwxkSession({ state, fetchImpl, browserSsoImpl, persist }, operation) {
  let lastCasExchange = null;
  let bootstrappedFromCas = null;
  let activeSession = null;
  let sessionInitialized = false;
  let rejectedToken = null;

  return withServiceSession(
    {
      host: 'jwxk.jnu.edu.cn',
      entryUrl: JWXK_ENTRY_URL,
      service: 'jwxk',
      paceKey: 'jwxk',
      paceMs: JWXK_PACE_MS,
      loginHint: LOGIN_HINT,
      emptyBodyMeansAuthExpired: true,
      state,
      fetchImpl,
      browserSsoImpl,
      persist,
      afterCasExchange: async (ctx) => {
        const viaBrowser = Boolean(ctx.viaBrowser ?? ctx.exchange?.viaBrowser);
        lastCasExchange = {
          finalUrl: ctx.exchange?.finalUrl ?? null,
          finalHtml: ctx.exchange?.finalHtml ?? null,
          redirectUrls: Array.isArray(ctx.exchange?.redirectUrls) ? ctx.exchange.redirectUrls : [],
          viaBrowser
        };

        const ignoreToken = rejectedToken ?? (sessionInitialized && activeSession ? activeSession.token : null);
        let refreshed = null;

        if (viaBrowser) {
          const browserToken = textOrNull(ctx.state?.jwxk?.token ?? ctx.exchange?.jwxk?.token);
          const browserStudentCode = textOrNull(ctx.state?.jwxk?.studentCode ?? ctx.exchange?.jwxk?.studentCode);
          if (browserToken && browserStudentCode && (!ignoreToken || browserToken !== ignoreToken)) {
            ctx.updateState({
              jwxk: {
                token: browserToken,
                studentCode: browserStudentCode,
                savedAt: ctx.state?.jwxk?.savedAt ?? new Date().toISOString()
              }
            });
            refreshed = { token: browserToken, studentCode: browserStudentCode, fromCache: false };
          }
        }

        if (!refreshed) {
          refreshed = await bootstrapJwxkSession(ctx, {
            casExchange: lastCasExchange,
            casFinalUrl: lastCasExchange.finalUrl,
            forceRefresh: true,
            ignoreToken,
            allowCasFallback: false,
            retryOnCas: false,
            getCasExchange: () => lastCasExchange
          });
        }

        bootstrappedFromCas = refreshed;
        if (activeSession) {
          activeSession.token = refreshed.token;
          activeSession.studentCode = refreshed.studentCode;
          activeSession.fromCache = false;
        }
      }
    },
    async (ctx) => {
      if (bootstrappedFromCas) {
        activeSession = { ...bootstrappedFromCas };
      } else {
        activeSession = await ensureJwxkSession(ctx, {
          casExchange: lastCasExchange,
          casFinalUrl: lastCasExchange?.finalUrl ?? null,
          forceRefresh: Boolean(lastCasExchange),
          allowCasFallback: true,
          getCasExchange: () => lastCasExchange,
          getBootstrappedSession: () => bootstrappedFromCas
        });
      }
      sessionInitialized = true;

      try {
        return await operation(ctx, activeSession);
      } catch (error) {
        if (error?.[JWXK_AUTH_EXPIRED_KEY] === true && activeSession.fromCache) {
          const staleToken = activeSession.token;
          rejectedToken = staleToken;
          bootstrappedFromCas = null;
          let refreshed;
          try {
            refreshed = await bootstrapJwxkSession(ctx, {
              casExchange: lastCasExchange,
              casFinalUrl: lastCasExchange?.finalUrl ?? null,
              forceRefresh: true,
              ignoreToken: staleToken,
              allowCasFallback: true,
              getCasExchange: () => lastCasExchange,
              getBootstrappedSession: () => bootstrappedFromCas
            });
          } catch (bootstrapError) {
            if (
              bootstrapError instanceof CliError &&
              (
                bootstrapError.code === 'RATE_LIMITED'
                || bootstrapError.code === 'NETWORK_ERROR'
                || bootstrapError.code === 'LOGIN_REQUIRED'
              )
            ) {
              throw bootstrapError;
            }
            throw error;
          } finally {
            rejectedToken = null;
          }
          activeSession.token = refreshed.token;
          activeSession.studentCode = refreshed.studentCode;
          activeSession.fromCache = false;
          return await operation(ctx, activeSession);
        }
        throw error;
      }
    }
  );
}

async function bootstrapJwxkSession(
  ctx,
  {
    casExchange = null,
    casFinalUrl = null,
    forceRefresh = false,
    ignoreToken = null,
    allowCasFallback = false,
    retryOnCas = true,
    getCasExchange,
    getBootstrappedSession
  } = {}
) {
  const { jar, requestHtml, requestJson, updateState, exchangeCas } = ctx;
  const activeExchange = casExchange ?? (typeof getCasExchange === 'function' ? getCasExchange() : null);
  const effectiveCasFinalUrl = casFinalUrl ?? activeExchange?.finalUrl ?? null;

  const isFreshSession = (session) =>
    Boolean(session?.token && session?.studentCode && (!ignoreToken || session.token !== ignoreToken));

  let hints = filterIgnoredToken(
    mergeHints(
      readUrlHints(effectiveCasFinalUrl),
      readRedirectUrlHints(activeExchange?.redirectUrls),
      readHtmlHints(activeExchange?.finalHtml),
      readJwxkCookieHints(jar)
    ),
    ignoreToken
  );

  const hasEnoughHints = (h) => Boolean((h.token && h.studentCode) || h.number);

  if (!hasEnoughHints(hints)) {
    const htmlTarget = effectiveCasFinalUrl || '/';
    const alreadyInspectedHtml = Boolean(
      activeExchange?.finalHtml
      && (!effectiveCasFinalUrl || effectiveCasFinalUrl === activeExchange.finalUrl)
    );

    if (!alreadyInspectedHtml) {
      const htmlRes = await requestHtml(htmlTarget, {
        referer: JWXK_ENTRY_URL,
        retryOnCas
      });
      const casBootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
      if (isFreshSession(casBootstrapped)) {
        return { ...casBootstrapped, fromCache: false };
      }
      const latestExchange = typeof getCasExchange === 'function' ? getCasExchange() : activeExchange;
      hints = filterIgnoredToken(
        mergeHints(
          hints,
          readUrlHints(latestExchange?.finalUrl),
          readRedirectUrlHints(latestExchange?.redirectUrls),
          readHtmlHints(latestExchange?.finalHtml),
          readUrlHints(htmlRes.url),
          readJwxkCookieHints(jar),
          readHtmlHints(htmlRes.html)
        ),
        ignoreToken
      );
    }

    if (!hasEnoughHints(hints) && allowCasFallback && typeof exchangeCas === 'function') {
      let exchange = await exchangeCas();
      const casBootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
      if (exchange?.ok && isFreshSession(casBootstrapped)) {
        return { ...casBootstrapped, fromCache: false };
      }
      if (!exchange?.ok && exchange?.reason === 'already-exchanged') {
        exchange = await exchangeCas({ preferBrowser: true });
        const browserBootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
        if (exchange?.ok && isFreshSession(browserBootstrapped)) {
          return { ...browserBootstrapped, fromCache: false };
        }
      }
      if (exchange?.ok) {
        const latestExchange = typeof getCasExchange === 'function' ? getCasExchange() : exchange;
        hints = filterIgnoredToken(
          mergeHints(
            hints,
            readUrlHints(exchange.finalUrl ?? latestExchange?.finalUrl),
            readRedirectUrlHints(exchange.redirectUrls ?? latestExchange?.redirectUrls),
            readHtmlHints(exchange.finalHtml ?? latestExchange?.finalHtml),
            readJwxkCookieHints(jar)
          ),
          ignoreToken
        );
        if (!hasEnoughHints(hints) && !exchange.finalHtml) {
          const retryTarget = exchange.finalUrl ?? latestExchange?.finalUrl ?? '/';
          const retryHtml = await requestHtml(retryTarget, { referer: JWXK_ENTRY_URL, retryOnCas: false });
          hints = filterIgnoredToken(
            mergeHints(
              hints,
              readUrlHints(retryHtml.url),
              readJwxkCookieHints(jar),
              readHtmlHints(retryHtml.html)
            ),
            ignoreToken
          );
        }
      }
    }
  }

  let { token, studentCode, number } = hints;

  const tryRecoverViaCas = async () => {
    const existingBootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
    if (isFreshSession(existingBootstrapped)) {
      return { ...existingBootstrapped, fromCache: false };
    }
    if (!allowCasFallback || typeof exchangeCas !== 'function') {
      return null;
    }
    let exchange = await exchangeCas();
    let bootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
    if (exchange?.ok && isFreshSession(bootstrapped)) {
      return { ...bootstrapped, fromCache: false };
    }
    if (!exchange?.ok && exchange?.reason === 'already-exchanged') {
      exchange = await exchangeCas({ preferBrowser: true });
      bootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
      if (exchange?.ok && isFreshSession(bootstrapped)) {
        return { ...bootstrapped, fromCache: false };
      }
    }
    return null;
  };

  if (number && (!token || !studentCode)) {
    const registerPath = `${JWXK_REGISTER_PATH}?number=${encodeURIComponent(number)}`;
    const registerRes = await requestJson('GET', registerPath, {
      referer: effectiveCasFinalUrl || JWXK_ENTRY_URL,
      retryOnCas
    });
    if (
      !registerRes
      || typeof registerRes !== 'object'
      || (registerRes.code !== '1' && registerRes.code !== 1)
      || isTruthyFlag(registerRes.keyExpired)
    ) {
      const recovered = await tryRecoverViaCas();
      if (recovered) return recovered;
      const msg = String(registerRes?.msg ?? registerRes?.message ?? '').trim();
      throw new CliError('LOGIN_REQUIRED', msg || 'jwxk.jnu.edu.cn student/register.do bootstrap failed.', {
        hint: LOGIN_HINT,
        details: { endpoint: JWXK_REGISTER_PATH, code: registerRes?.code ?? null }
      });
    }
    const freshToken = textOrNull(registerRes.data?.token);
    if (freshToken && freshToken !== ignoreToken) {
      token = freshToken;
    } else if (!ignoreToken) {
      token = freshToken ?? token;
    }
    studentCode = textOrNull(
      registerRes.data?.number
        ?? registerRes.data?.code
        ?? registerRes.data?.studentCode
        ?? registerRes.data?.xh
    ) ?? studentCode;
  }

  if (!token || !studentCode || (ignoreToken && token === ignoreToken)) {
    if (allowCasFallback && typeof exchangeCas === 'function') {
      const browserExchange = await exchangeCas({ preferBrowser: true });
      const browserBootstrapped = typeof getBootstrappedSession === 'function' ? getBootstrappedSession() : null;
      if (browserExchange?.ok && isFreshSession(browserBootstrapped)) {
        return { ...browserBootstrapped, fromCache: false };
      }
    }
    throw new CliError('LOGIN_REQUIRED', 'Unable to obtain jwxk.jnu.edu.cn session token and studentCode.', {
      hint: LOGIN_HINT
    });
  }

  updateState({
    jwxk: {
      token,
      studentCode,
      savedAt: new Date().toISOString()
    }
  });

  return { token, studentCode, fromCache: false };
}

async function fetchStudentAndRounds(ctx, session) {
  const studentPath = `/xsxkapp/sys/xsxkapp/student/${encodeURIComponent(session.studentCode)}.do`;
  const studentRes = await ctx.requestJson('GET', `${studentPath}?timestamp=${Date.now()}`, {
    referer: JWXK_ENTRY_URL,
    headers: () => ({ token: session.token })
  });
  checkJwxkEnvelope(studentRes, studentPath);

  let rounds = parseJwxkRounds(studentRes);
  let batchRes = null;
  const rawBatches = studentRes?.data?.electiveBatchList;
  if (!Array.isArray(rawBatches) || rawBatches.length === 0) {
    batchRes = await ctx.requestJson('GET', `${JWXK_BATCH_PATH}?timestamp=${Date.now()}`, {
      referer: JWXK_ENTRY_URL,
      headers: () => ({ token: session.token })
    });
    checkJwxkEnvelope(batchRes, JWXK_BATCH_PATH);
    rounds = parseJwxkRounds(batchRes);
  }

  return { studentRes, batchRes, rounds };
}

function resolveTargetRound(rounds, roundId) {
  const requested = roundId !== undefined && roundId !== null ? String(roundId).trim() : '';
  if (requested) {
    const matched = rounds.find((round) => round.roundId === requested);
    if (!matched) {
      throw invalidArgument(`Unknown course selection round "${requested}".`, {
        availableRoundIds: rounds.map((round) => round.roundId).filter(Boolean)
      });
    }
    return matched;
  }

  const chosen =
    rounds.find((round) => round.selectable && round.active)
    ?? rounds.find((round) => round.active)
    ?? rounds[0]
    ?? null;
  if (!chosen || !chosen.roundId) {
    throw new CliError('UPSTREAM_ERROR', 'No course selection rounds were returned by jwxk.jnu.edu.cn.');
  }
  return chosen;
}

function pickDefaultTabType(round) {
  const tabs = Array.isArray(round?.availableTabs) ? round.availableTabs : [];
  if (tabs.includes('TJKC')) return 'TJKC';
  if (tabs.includes('XGXK')) return 'XGXK';
  if (tabs.includes('FANKC')) return 'FANKC';
  return 'QXKC';
}

function courseEndpointForType(teachingClassType) {
  if (teachingClassType === 'TJKC') return JWXK_RECOMMENDED_COURSE_PATH;
  if (teachingClassType === 'FANKC') return JWXK_PROGRAM_COURSE_PATH;
  return JWXK_PUBLIC_COURSE_PATH;
}

function mockCourseRouteForType(teachingClassType) {
  if (teachingClassType === 'TJKC') return JWXK_MOCK_ROUTES.recommendedCourse;
  if (teachingClassType === 'FANKC') return JWXK_MOCK_ROUTES.programCourse;
  return JWXK_MOCK_ROUTES.publicCourse;
}

function roundReferer(round) {
  return round?.typeCode === '01' ? JWXK_PRE_REFERER : JWXK_MAIN_REFERER;
}

function formatSelectableCoursesResult({
  round,
  teachingClassType,
  courseRes,
  category,
  campus,
  explicitCampusCode,
  search,
  page,
  limit,
  raw
}) {
  const parsed = parseJwxkCourses(courseRes);
  const categoryFilter = category ? category.toLowerCase() : null;
  const campusFilter = campus ? campus.toLowerCase() : null;
  const expectedCampusName = explicitCampusCode && JWXK_CAMPUS_MAP[explicitCampusCode]
    ? JWXK_CAMPUS_MAP[explicitCampusCode].toLowerCase()
    : null;
  const keyword = search ? search.toLowerCase() : null;

  const filtered = parsed.filter((course) => {
    if (categoryFilter) {
      const categoryFields = [
        course.category,
        course.publicCategory,
        course.courseType,
        course.nature
      ]
        .filter(Boolean)
        .map((field) => String(field).toLowerCase());
      if (!categoryFields.some((field) => field.includes(categoryFilter))) {
        return false;
      }
    }

    if (explicitCampusCode !== null && explicitCampusCode !== '') {
      const courseCampusName = String(course.campus ?? '').toLowerCase();
      const matchesCode = course.campusCode === explicitCampusCode;
      const matchesMappedName = expectedCampusName ? courseCampusName.includes(expectedCampusName) : false;
      const matchesRawFilter = campusFilter ? courseCampusName.includes(campusFilter) : false;
      if (!matchesCode && !matchesMappedName && !matchesRawFilter) {
        return false;
      }
    }

    if (keyword) {
      const haystack = [
        course.courseCode,
        course.courseName,
        course.englishName,
        course.teacher,
        course.department,
        course.teachingClassId
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) {
        return false;
      }
    }

    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    entryUrl: JWXK_URL,
    roundId: round.roundId,
    roundName: round.roundName,
    roundType: round.typeName,
    courseListType: teachingClassType,
    ...(category ? { category } : {}),
    ...(campus ? { campus } : {}),
    ...(search ? { search } : {}),
    page,
    pageSize: limit,
    total: numberOrFallback(courseRes?.totalCount, filtered.length),
    totalMatched: filtered.length,
    count: sliced.length,
    courses: sliced,
    ...(raw ? { raw: sanitizeJwxkRaw(courseRes) } : {})
  };
}

function readRedirectUrlHints(redirectUrls) {
  if (!Array.isArray(redirectUrls) || redirectUrls.length === 0) {
    return { token: null, studentCode: null, number: null };
  }
  const hintsList = [...redirectUrls].reverse().map((url) => readUrlHints(url));
  return mergeHints(...hintsList);
}

function readUrlHints(urlString) {
  if (!urlString) return { token: null, studentCode: null, number: null };
  try {
    const parsed = new URL(urlString);
    const rawNumber = parsed.search.match(/[?&]number=([^&#]+)/i)?.[1] ?? null;
    const number = sanitizeHintValue(safeDecodeUriComponent(rawNumber) ?? parsed.searchParams.get('number'));
    const token = sanitizeHintValue(parsed.searchParams.get('token'));
    const studentCode = sanitizeHintValue(parsed.searchParams.get('studentCode') ?? parsed.searchParams.get('xh'));
    return { token, studentCode, number };
  } catch {
    return { token: null, studentCode: null, number: null };
  }
}

function readJwxkCookieHints(jar) {
  const nowSeconds = Date.now() / 1000;
  let token = null;
  let studentCode = null;
  let number = null;

  for (const cookie of jar?.cookies ?? []) {
    if (!cookie || typeof cookie.name !== 'string') continue;
    const domain = String(cookie.domain ?? '').replace(/^\./, '').toLowerCase();
    if (domain !== 'jwxk.jnu.edu.cn') continue;
    if (typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds) continue;
    const value = sanitizeHintValue(cookie.value);
    if (!value) continue;
    const lowerName = cookie.name.toLowerCase();
    if (lowerName === 'token' && !token) token = value;
    else if ((lowerName === 'studentcode' || lowerName === 'xh') && !studentCode) studentCode = value;
    else if (lowerName === 'number' && !number) number = value;
  }

  return { token, studentCode, number };
}

function readHtmlHints(html) {
  const text = String(html ?? '');
  if (!text) return { token: null, studentCode: null, number: null };

  const registerNumberMatch = text.match(/register\.do(?:\?|[^"'<>\s]*?(?:&amp;|&))number=([^"'<>\s&#]+)/i);
  const queryNumberMatch = text.match(/(?:\?|&amp;|&)number=([^"'<>\s&#]+)/i);
  const inputNumberMatch =
    text.match(/<input\b[^>]*\bname\s*=\s*["']number["'][^>]*\bvalue\s*=\s*["']([^"']+)["']/i)
    ?? text.match(/<input\b[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']number["']/i);
  const storageNumberMatch =
    text.match(/(?:sessionStorage|localStorage)\.setItem\(\s*["']number["']\s*,\s*["']([^"']+)["']\s*\)/i);
  const jsNumberMatch =
    text.match(/(?:\b(?:var|let|const)\s+number\s*=|\bwindow\.number\s*=|["']number["']\s*:|\bnumber\s*:)\s*["']([^"'\s<>]+)["']/i);

  const number = sanitizeHintValue(
    safeDecodeUriComponent(registerNumberMatch?.[1])
      ?? safeDecodeUriComponent(queryNumberMatch?.[1])
      ?? inputNumberMatch?.[1]
      ?? storageNumberMatch?.[1]
      ?? jsNumberMatch?.[1]
  );

  const storageTokenMatch =
    text.match(/(?:sessionStorage|localStorage)\.setItem\(\s*["']token["']\s*,\s*["']([^"']+)["']\s*\)/i);
  const inputTokenMatch =
    text.match(/<input\b[^>]*\bname\s*=\s*["']token["'][^>]*\bvalue\s*=\s*["']([^"']+)["']/i)
    ?? text.match(/<input\b[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["']token["']/i);
  const jsTokenMatch =
    text.match(/(?:\b(?:var|let|const)\s+token\s*=|\bwindow\.token\s*=|["']token["']\s*:|\btoken\s*:)\s*["']([^"'\s<>]{6,})["']/i);

  const token = sanitizeHintValue(storageTokenMatch?.[1] ?? inputTokenMatch?.[1] ?? jsTokenMatch?.[1]);

  const storageStudentMatch =
    text.match(/(?:sessionStorage|localStorage)\.setItem\(\s*["'](?:studentCode|xh)["']\s*,\s*["']([^"']+)["']\s*\)/i);
  const inputStudentMatch =
    text.match(/<input\b[^>]*\bname\s*=\s*["'](?:studentCode|xh)["'][^>]*\bvalue\s*=\s*["']([^"']+)["']/i)
    ?? text.match(/<input\b[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*\bname\s*=\s*["'](?:studentCode|xh)["']/i);
  const jsStudentMatch =
    text.match(/(?:\b(?:var|let|const)\s+(?:studentCode|xh)\s*=|\bwindow\.(?:studentCode|xh)\s*=|["'](?:studentCode|xh)["']\s*:|\b(?:studentCode|xh)\s*:)\s*["']([A-Za-z0-9_-]{4,})["']/i);

  const studentCode = sanitizeHintValue(storageStudentMatch?.[1] ?? inputStudentMatch?.[1] ?? jsStudentMatch?.[1]);

  return { token, studentCode, number };
}

function mergeHints(...sources) {
  let token = null;
  let studentCode = null;
  let number = null;
  for (const src of sources) {
    if (!src) continue;
    if (!token && src.token) token = src.token;
    if (!studentCode && src.studentCode) studentCode = src.studentCode;
    if (!number && src.number) number = src.number;
  }
  return { token, studentCode, number };
}

function filterIgnoredToken(hints, ignoreToken) {
  if (!ignoreToken || !hints) return hints;
  return {
    ...hints,
    token: hints.token === ignoreToken ? null : hints.token
  };
}

function sanitizeHintValue(value) {
  const text = textOrNull(value);
  if (!text) return null;
  const lower = text.toLowerCase();
  if (lower === 'null' || lower === 'undefined' || lower === 'true' || lower === 'false') {
    return null;
  }
  return text;
}

function safeDecodeUriComponent(value) {
  if (!value) return null;
  try {
    return decodeURIComponent(value).trim() || null;
  } catch {
    return String(value).trim() || null;
  }
}

function isTruthyFlag(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return lower === 'true' || lower === '1';
  }
  return false;
}

function textOrNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text || null;
}

function numberOrFallback(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}
