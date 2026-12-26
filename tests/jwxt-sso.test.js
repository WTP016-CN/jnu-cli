import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';

import { exitCodeFor } from '../src/lib/errors.js';
import {
  JWXT_LOGIN_URL,
  JwxtClient,
  STUDENT_ROLE_ID,
  buildJwxtCasCandidates,
  resolveStudentId,
  withClient
} from '../src/lib/jwxt.js';
import { saveState } from '../src/lib/state.js';
import { run } from '../src/main.js';
import { listDeferredExams } from '../src/modules/exam.js';
import { viewProfile } from '../src/modules/profile.js';

const CAS_COOKIE = {
  name: 'CASTGC',
  value: 'TGT-jwxt-mock',
  domain: 'icas.jnu.edu.cn',
  path: '/cas',
  expires: -1
};

const WILDCARD_COOKIE = {
  name: 'amp.locale',
  value: 'zh',
  domain: '.jnu.edu.cn',
  path: '/',
  expires: -1
};

const STALE_JWXT_COOKIE = {
  name: 'JSESSIONID',
  value: 'stale-jwxt-session',
  domain: 'jw.jnu.edu.cn',
  path: '/',
  expires: -1
};

test('JwxtClient.hasJwxtSession enforces exactHost and ignores wildcard .jnu.edu.cn cookies', () => {
  const client = new JwxtClient({
    state: { cookies: [CAS_COOKIE, WILDCARD_COOKIE] },
    fetchImpl: async () => new Response('{}', { status: 200 }),
    persist: false
  });
  assert.equal(client.hasSession(), true);
  assert.equal(client.hasJwxtSession(), false);
  assert.equal(client.hasHostCookies('jw.jnu.edu.cn'), false);
  assert.equal(client.hasHostCookies('jw.jnu.edu.cn', { exactHost: false }), true);

  const exactClient = new JwxtClient({
    state: { cookies: [CAS_COOKIE, STALE_JWXT_COOKIE] },
    fetchImpl: async () => new Response('{}', { status: 200 }),
    persist: false
  });
  assert.equal(exactClient.hasJwxtSession(), true);
});

test('withClient exchanges CAS ticket proactively even with wildcard .jnu.edu.cn cookies', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  const calls = [];

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    const cookie = String(init.headers?.Cookie ?? '');
    calls.push({ method: init.method ?? 'GET', href: parsed.href, pathname: parsed.pathname, cookie });

    if (parsed.origin === 'https://jw.jnu.edu.cn' && parsed.pathname === '/jwapp/sys/wdkb/*default/index.do') {
      if (parsed.searchParams.get('ticket') === 'ST-jwxt-1') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
            'set-cookie': 'JSESSIONID=fresh-jwxt; Path=/; HttpOnly'
          }
        });
      }
      if (cookie.includes('JSESSIONID=fresh-jwxt')) {
        return new Response('<html>wdkb app</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fwdkb%2F*default%2Findex.do'
        }
      });
    }

    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      assert.match(cookie, /CASTGC=TGT-jwxt-mock/);
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do?ticket=ST-jwxt-1'
        }
      });
    }

    if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/wdkb/${STUDENT_ROLE_ID}.do`) {
      assert.match(cookie, /JSESSIONID=fresh-jwxt/);
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (parsed.pathname === '/jwapp/sys/wdkb/modules/jshkcb/dqzc.do') {
      assert.match(cookie, /JSESSIONID=fresh-jwxt/);
      return new Response(JSON.stringify({ code: '0', datas: { dqzc: { rows: [{ ZC: '9', XQJ: '2' }] } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response('missing', { status: 404 });
  };

  try {
    const result = await withClient(
      (client) => client.postForm('/jwapp/sys/wdkb/modules/jshkcb/dqzc.do', {}, { skipCaptureGuard: true }),
      {
        apps: ['wdkb'],
        state: { cookies: [CAS_COOKIE, WILDCARD_COOKIE] },
        fetchImpl,
        browserSsoImpl: null,
        persist: false
      }
    );
    assert.equal(result.dqzc.rows[0].ZC, '9');
    assert.equal(calls[0].pathname, '/jwapp/sys/wdkb/*default/index.do');
    assert.ok(calls.some((c) => c.pathname === '/cas/login'));
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('withClient throws LOGIN_REQUIRED immediately when proactive CAS exchange fails without touching changeAppRole', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  const calls = [];

  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    calls.push(parsed.pathname);
    if (parsed.origin === 'https://jw.jnu.edu.cn') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fwdkb%2F*default%2Findex.do' }
      });
    }
    if (parsed.origin === 'https://icas.jnu.edu.cn') {
      return new Response('<form action="/cas/login"><input type="password"></form>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }
    return new Response('missing', { status: 404 });
  };

  try {
    await assert.rejects(
      () => withClient(
        () => assert.fail('operation should not run when CAS exchange fails'),
        {
          apps: ['wdkb'],
          state: { cookies: [CAS_COOKIE] },
          fetchImpl,
          browserSsoImpl: null,
          persist: false
        }
      ),
      (err) => err.code === 'LOGIN_REQUIRED' && err.details?.reason === 'cas-login-required'
    );
    assert.equal(calls.some((p) => p.includes('changeAppRole')), false);
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('withClient falls back to browserSsoImpl when pure HTTP JWXT entry points return static SPA HTML', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  let browserCalls = 0;

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    const cookie = String(init.headers?.Cookie ?? '');
    if (parsed.pathname === '/jwapp/sys/wdkb/*default/index.do' || parsed.pathname === '/new/index.html') {
      return new Response('<html><body><div id="app">SPA</div></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }
    if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/wdkb/${STUDENT_ROLE_ID}.do`) {
      assert.match(cookie, /JSESSIONID=browser-jwxt/);
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/jwapp/sys/wdkb/modules/xskcb/xskcb.do') {
      assert.match(cookie, /JSESSIONID=browser-jwxt/);
      return new Response(JSON.stringify({ code: '0', datas: { xskcb: { rows: [] } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('missing', { status: 404 });
  };

  try {
    const result = await withClient(
      (client) => client.postForm('/jwapp/sys/wdkb/modules/xskcb/xskcb.do', {}, { skipCaptureGuard: true }),
      {
        apps: ['wdkb'],
        state: { cookies: [CAS_COOKIE] },
        fetchImpl,
        browserSsoImpl: async ({ service, entryUrl }) => {
          browserCalls += 1;
          assert.equal(service, 'jwxt');
          assert.equal(entryUrl, 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do');
          return {
            ok: true,
            cookies: [
              CAS_COOKIE,
              { name: 'JSESSIONID', value: 'browser-jwxt', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }
            ]
          };
        },
        persist: false
      }
    );
    assert.equal(browserCalls, 1);
    assert.deepEqual(result.xskcb.rows, []);
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('JwxtClient performs one-shot reactive CAS retry on stale cookies across 302 (incl. 405 POST fallback), 401, CAS HTML, and JSON 401', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const runReactiveCase = async (staleFailureMode) => {
    let roleCalls = 0;
    let apiCalls = 0;
    let casHits = 0;

    const fetchImpl = async (url, init = {}) => {
      const parsed = new URL(url);
      const cookie = String(init.headers?.Cookie ?? '');
      const hasFresh = cookie.includes('JSESSIONID=fresh-reactive');

      if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/cjcx/${STUDENT_ROLE_ID}.do`) {
        if ((init.method ?? 'GET') === 'GET') {
          return new Response('Method Not Allowed', { status: 405 });
        }
        roleCalls += 1;
        if (!hasFresh && staleFailureMode === 'role-302') {
          return new Response(null, {
            status: 302,
            headers: {
              location: `https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(parsed.origin + parsed.pathname)}`
            }
          });
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }

      if (parsed.origin === 'https://jw.jnu.edu.cn' && parsed.pathname === '/jwapp/sys/cjcx/*default/index.do') {
        if (parsed.searchParams.get('ticket') === 'ST-reactive') {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
              'set-cookie': 'JSESSIONID=fresh-reactive; Path=/; HttpOnly'
            }
          });
        }
        if (hasFresh) {
          return new Response('<html>cjcx</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fcjcx%2F*default%2Findex.do'
          }
        });
      }

      if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
        casHits += 1;
        const service = parsed.searchParams.get('service') ?? '';
        return new Response(null, {
          status: 302,
          headers: { location: `${service}?ticket=ST-reactive` }
        });
      }

      if (parsed.pathname === '/jwapp/sys/cjcx/modules/cjcx/cxdqxnxqhsygxnxq.do') {
        apiCalls += 1;
        if (!hasFresh) {
          if (staleFailureMode === 'api-401') {
            return new Response('Unauthorized', { status: 401 });
          }
          if (staleFailureMode === 'api-cas-html') {
            return new Response('<html><title>统一身份认证</title><form action="/cas/login"></form></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          if (staleFailureMode === 'api-json-401') {
            return new Response(JSON.stringify({ code: 401, message: '登录超时，请重新登录' }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
        }
        return new Response(JSON.stringify({
          code: '0',
          datas: { cxdqxnxqhsygxnxq: { rows: [{ XNXQDM: '2026-2027-1' }] } }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }

      return new Response('missing', { status: 404 });
    };

    const res = await withClient(
      (client) => client.postForm('/jwapp/sys/cjcx/modules/cjcx/cxdqxnxqhsygxnxq.do', {}, { skipCaptureGuard: true }),
      {
        apps: ['cjcx'],
        state: { cookies: [CAS_COOKIE, STALE_JWXT_COOKIE] },
        fetchImpl,
        browserSsoImpl: null,
        persist: false
      }
    );
    assert.equal(res.cxdqxnxqhsygxnxq.rows[0].XNXQDM, '2026-2027-1');
    assert.ok(casHits >= 1);
    assert.equal(roleCalls, 2);
    assert.equal(apiCalls, staleFailureMode === 'role-302' ? 1 : 2);
  };

  try {
    await runReactiveCase('role-302');
    await runReactiveCase('api-401');
    await runReactiveCase('api-cas-html');
    await runReactiveCase('api-json-401');
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('resolveStudentId retries via JWXT_LOGIN_URL or browserSsoImpl and re-binds active JWXT app roles when cookies are replaced', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  let browserCalls = 0;
  const roleBoundSessions = new Set();
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    const cookie = String(init.headers?.Cookie ?? '');
    const sessionId = cookie.match(/JSESSIONID=([^;]+)/)?.[1] ?? null;

    if (parsed.pathname === '/jwapp/sys/xjxxbg/*default/index.do') {
      if (parsed.searchParams.get('ticket') === 'ST-jwapp') {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
            'set-cookie': 'JSESSIONID=jwapp-ok; Path=/jwapp; HttpOnly'
          }
        });
      }
      if (cookie.includes('JSESSIONID=jwapp-ok')) {
        return new Response('<html>xjxxbg</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fxjxxbg%2F*default%2Findex.do'
        }
      });
    }

    if (parsed.href === JWXT_LOGIN_URL) {
      // Static AMP SPA shell with no HTTP 302 -> triggers browserSsoImpl fallback
      return new Response('<html><body>AMP SPA</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }

    if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do?ticket=ST-jwapp' }
      });
    }

    if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/xjxxbg/${STUDENT_ROLE_ID}.do`) {
      assert.ok(sessionId === 'jwapp-ok' || sessionId === 'browser-new-jwapp');
      roleBoundSessions.add(sessionId);
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (parsed.pathname === '/jsonp/userDesktopInfo.json') {
      if (cookie.includes('MOD_AMP_AUTH=amp-browser-ok')) {
        return new Response(JSON.stringify({ hasLogin: true, userId: '23000001', userName: '张三' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ hasLogin: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (parsed.pathname === '/jsonp/getCurrentLocale.json') {
      return new Response(JSON.stringify({ hasLogin: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (parsed.pathname === '/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do') {
      // Simulate real JWXT: reject with HTTP 403 unless the current session ID bound its role via changeAppRole
      if (!sessionId || !roleBoundSessions.has(sessionId)) {
        return new Response('Forbidden', { status: 403 });
      }
      assert.equal(sessionId, 'browser-new-jwapp');
      assert.equal(new URLSearchParams(init.body).get('XH'), '23000001');
      return new Response(JSON.stringify({
        code: '0',
        datas: {
          cxxsjbxx: {
            rows: [{ XH: '23000001', XM: '张三', ZYDM_DISPLAY: '计算机科学与技术' }]
          }
        }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    return new Response('missing', { status: 404 });
  };

  try {
    const profileRes = await withClient(
      (client) => viewProfile(client),
      {
        apps: ['xjxxbg'],
        state: { cookies: [CAS_COOKIE] },
        fetchImpl,
        browserSsoImpl: async () => {
          browserCalls += 1;
          // Mirror real silentBrowserSso + exportSession({ targetHost: 'jw.jnu.edu.cn' }):
          // replaces jw.jnu.edu.cn JSESSIONID with a fresh browser session that has not called changeAppRole yet.
          return {
            ok: true,
            cookies: [
              CAS_COOKIE,
              { name: 'JSESSIONID', value: 'browser-new-jwapp', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
              { name: 'MOD_AMP_AUTH', value: 'amp-browser-ok', domain: '.jnu.edu.cn', path: '/', expires: -1 }
            ]
          };
        },
        persist: false
      }
    );
    assert.equal(browserCalls, 1);
    assert.equal(roleBoundSessions.has('jwapp-ok'), true);
    assert.equal(roleBoundSessions.has('browser-new-jwapp'), true);
    assert.equal(profileRes.profile.studentNumber, '23000001');
    assert.equal(profileRes.profile.major, '计算机科学与技术');

    // Direct resolveStudentId failure without CAS still throws LOGIN_REQUIRED cleanly
    const noCasClient = new JwxtClient({
      state: { cookies: [STALE_JWXT_COOKIE] },
      fetchImpl: async () => new Response(JSON.stringify({ hasLogin: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }),
      browserSsoImpl: null,
      persist: false
    });
    await assert.rejects(() => resolveStudentId(noCasClient), { code: 'LOGIN_REQUIRED' });
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('exam deferred switches role to studentWdksapApp and back to hksq when windowConfig.upstreamTerm is absent', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  const paths = [];

  const client = new JwxtClient({
    state: { cookies: [STALE_JWXT_COOKIE] },
    browserSsoImpl: null,
    persist: false,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname.includes('/changeAppRole/')) {
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname.endsWith('/cxcs.do')) {
        return new Response(JSON.stringify({ code: '0', datas: { cxcs: { rows: [{ SFQY: '1', CSSM: '' }] } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (parsed.pathname.endsWith('/dqxnxq.do')) {
        return new Response(JSON.stringify({ code: '0', datas: { dqxnxq: { rows: [{ DM: '2026-2027-1' }] } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (parsed.pathname === '/jsonp/userDesktopInfo.json') {
        return new Response(JSON.stringify({ hasLogin: true, userId: '23000001' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (parsed.pathname.endsWith('/hksqcx.do')) {
        return new Response(JSON.stringify({ code: '0', datas: { hksqcx: { totalSize: 0, rows: [] } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('missing', { status: 404 });
    }
  });

  try {
    const res = await listDeferredExams(client);
    assert.equal(res.term, '2026-1');
    assert.deepEqual(paths, [
      '/jwapp/sys/hksq/modules/hksq/cxcs.do',
      `/jwapp/sys/funauthapp/api/changeAppRole/studentWdksapApp/${STUDENT_ROLE_ID}.do`,
      '/jwapp/sys/studentWdksapApp/modules/wdksap/dqxnxq.do',
      `/jwapp/sys/funauthapp/api/changeAppRole/hksq/${STUDENT_ROLE_ID}.do`,
      '/jsonp/userDesktopInfo.json',
      '/jwapp/sys/hksq/modules/hksq/hksqcx.do'
    ]);
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('uncaptured grade credits and completion courses fail closed without CAS/role network calls even when CASTGC is saved', async () => {
  const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-jwxt-sso-'));
  const prevHome = process.env.JNU_CLI_HOME;
  const prevBackend = process.env.JNU_BACKEND;
  const prevFetch = globalThis.fetch;
  let fetchCalls = 0;

  process.env.JNU_CLI_HOME = tempHome;
  delete process.env.JNU_BACKEND;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('uncaptured command must not touch network');
  };

  try {
    await saveState({ cookies: [CAS_COOKIE] });

    for (const args of [['grade', 'credits'], ['completion', 'courses']]) {
      let output = '';
      const stdout = new Writable({
        write(chunk, _enc, cb) {
          output += chunk.toString();
          cb();
        }
      });
      const code = await run(args, { stdout });
      const body = JSON.parse(output);
      assert.equal(code, exitCodeFor('UPSTREAM_NOT_CAPTURED'));
      assert.equal(body.ok, false);
      assert.equal(body.error.code, 'UPSTREAM_NOT_CAPTURED');
    }
    assert.equal(fetchCalls, 0);
  } finally {
    process.exitCode = 0;
    globalThis.fetch = prevFetch;
    if (prevHome === undefined) delete process.env.JNU_CLI_HOME;
    else process.env.JNU_CLI_HOME = prevHome;
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test('JwxtClient prioritizes GET app entry URL before changeAppRole-wrapping amp-auth-adapter redirectUrl, passes app entryUrl to browserSsoImpl, and reports redacted diagnostics', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  try {
    // (a) Reactive 302 from POST changeAppRole -> amp-auth-adapter/login?service=.../changeAppRole/...
    //     Must try GET /jwapp/sys/cjcx/*default/index.do FIRST, never hitting amp-auth-adapter/login?service=.../changeAppRole/... via GET.
    const seenUrls = [];
    const ampAdapterRes = await withClient(
      (client) => client.postForm('/jwapp/sys/cjcx/modules/cjcx/cxdqxnxqhsygxnxq.do', {}, { skipCaptureGuard: true }),
      {
        apps: ['cjcx', 'wdkb'],
        state: { cookies: [CAS_COOKIE, STALE_JWXT_COOKIE] },
        browserSsoImpl: null,
        persist: false,
        fetchImpl: async (url, init = {}) => {
          const parsed = new URL(url);
          const cookie = String(init.headers?.Cookie ?? '');
          const hasFresh = cookie.includes('JSESSIONID=fresh-amp');
          seenUrls.push({ method: init.method ?? 'GET', pathname: parsed.pathname, search: parsed.search });

          if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/cjcx/${STUDENT_ROLE_ID}.do`) {
            if (!hasFresh) {
              return new Response(null, {
                status: 302,
                headers: {
                  location: `https://jw.jnu.edu.cn:443/amp-auth-adapter/login?service=${encodeURIComponent(`http://jw.jnu.edu.cn/jwapp/sys/funauthapp/api/changeAppRole/cjcx/${STUDENT_ROLE_ID}.do?_t=123`)}`
                }
              });
            }
            return new Response(JSON.stringify({ success: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }

          if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/wdkb/${STUDENT_ROLE_ID}.do`) {
            assert.equal(hasFresh, true);
            return new Response(JSON.stringify({ success: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }

          if (parsed.pathname === '/amp-auth-adapter/login') {
            const service = parsed.searchParams.get('service') ?? '';
            if (service.includes('changeAppRole')) {
              assert.fail('must try GET /jwapp/sys/cjcx/*default/index.do before changeAppRole-wrapping amp-auth-adapter redirect');
            }
            return new Response(null, {
              status: 302,
              headers: { location: `https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(service)}` }
            });
          }

          if (parsed.pathname === '/jwapp/sys/cjcx/*default/index.do') {
            if (parsed.searchParams.get('ticket') === 'ST-amp-1') {
              return new Response(null, {
                status: 302,
                headers: {
                  location: 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
                  'set-cookie': 'JSESSIONID=fresh-amp; Path=/; HttpOnly'
                }
              });
            }
            if (hasFresh) {
              return new Response('<html>cjcx</html>', { status: 200, headers: { 'content-type': 'text/html' } });
            }
            return new Response(null, {
              status: 302,
              headers: {
                location: 'https://jw.jnu.edu.cn/amp-auth-adapter/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fcjcx%2F*default%2Findex.do'
              }
            });
          }

          if (parsed.origin === 'https://icas.jnu.edu.cn' && parsed.pathname === '/cas/login') {
            const service = parsed.searchParams.get('service') ?? '';
            return new Response(null, {
              status: 302,
              headers: { location: `${service}?ticket=ST-amp-1` }
            });
          }

          if (parsed.pathname === '/jwapp/sys/cjcx/modules/cjcx/cxdqxnxqhsygxnxq.do') {
            assert.equal(hasFresh, true);
            return new Response(JSON.stringify({ code: '0', datas: { ok: true } }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }

          return new Response('missing', { status: 404 });
        }
      }
    );
    assert.deepEqual(ampAdapterRes, { ok: true });
    assert.ok(seenUrls.some((u) => u.method === 'GET' && u.pathname === '/jwapp/sys/cjcx/*default/index.do'));

    // (b) & (c) When pure HTTP CAS and browserSsoImpl both fail, entryUrl is passed to browserSsoImpl
    //     and safe redacted diagnostics (httpReason, httpStatus, httpTrace, browserFinalHost, browserFinalPath)
    //     are propagated into LOGIN_REQUIRED details without leaking query strings or tickets.
    let capturedBrowserArgs = null;
    await assert.rejects(
      () => withClient(
        () => assert.fail('operation should not run'),
        {
          apps: ['cjcx', 'wdkb'],
          state: { cookies: [CAS_COOKIE] },
          persist: false,
          browserSsoImpl: async (args) => {
            capturedBrowserArgs = args;
            return {
              ok: false,
              reason: 'timeout',
              finalHost: 'jw.jnu.edu.cn',
              finalPath: '/jwapp/sys/cjcx/*default/index.do;jsessionid=SECRET123?ticket=ST-secret'
            };
          },
          fetchImpl: async (url) => {
            const parsed = new URL(url);
            if (parsed.pathname === '/jwapp/sys/cjcx/*default/index.do') {
              return new Response('<html>spa shell</html>', { status: 200, headers: { 'content-type': 'text/html' } });
            }
            if (parsed.pathname === '/new/index.html') {
              return new Response('Service Unavailable', { status: 503, headers: { 'content-type': 'text/plain' } });
            }
            return new Response('missing', { status: 404 });
          }
        }
      ),
      (err) => {
        assert.equal(err.code, 'LOGIN_REQUIRED');
        assert.equal(err.details?.reason, 'timeout');
        assert.equal(err.details?.httpReason, 'unexpected-status-503');
        assert.equal(err.details?.httpStatus, 503);
        assert.equal(err.details?.browserFinalHost, 'jw.jnu.edu.cn');
        assert.equal(err.details?.browserFinalPath, '/jwapp/sys/cjcx/*default/index.do');
        assert.equal(JSON.stringify(err.details).includes('jsessionid'), false);
        assert.equal(JSON.stringify(err.details).includes('SECRET123'), false);
        assert.equal(JSON.stringify(err.details).includes('ST-secret'), false);
        if (err.details?.httpTrace) {
          assert.ok(Array.isArray(err.details.httpTrace));
          assert.ok(err.details.httpTrace.every((hop) => !hop.includes('?') && !hop.includes('ticket=') && !hop.includes(';jsessionid')));
        }
        return true;
      }
    );
    assert.equal(capturedBrowserArgs?.service, 'jwxt');
    assert.equal(capturedBrowserArgs?.entryUrl, 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do');
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('JwxtClient.hasJwxtSession ignores non-auth jw.jnu.edu.cn cookies (route, amp.locale, EMAP_LANG, THEME) and triggers proactive CAS', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const nonAuthCookies = [
    { name: 'route', value: 'lb-node-1', domain: 'jw.jnu.edu.cn', path: '/jsonp', expires: -1 },
    { name: 'amp.locale', value: 'zh', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
    { name: 'EMAP_LANG', value: 'zh', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
    { name: 'THEME', value: 'cherry', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }
  ];

  const nonAuthClient = new JwxtClient({
    state: { cookies: [CAS_COOKIE, ...nonAuthCookies] },
    fetchImpl: async () => new Response('{}', { status: 200 }),
    persist: false
  });
  assert.equal(nonAuthClient.hasJwxtSession(), false);

  for (const authCookie of [
    { name: 'JSESSIONID', value: 'sid-1', domain: 'jw.jnu.edu.cn', path: '/jwapp', expires: -1 },
    { name: 'MOD_AMP_AUTH', value: 'amp-1', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
    { name: '_WEU', value: 'weu-1', domain: 'jw.jnu.edu.cn', path: '/jwapp', expires: -1 }
  ]) {
    const authClient = new JwxtClient({
      state: { cookies: [CAS_COOKIE, ...nonAuthCookies, authCookie] },
      fetchImpl: async () => new Response('{}', { status: 200 }),
      persist: false
    });
    assert.equal(authClient.hasJwxtSession(), true, `expected hasJwxtSession()=true for ${authCookie.name}`);
  }

  // Verify withClient proactively runs CAS exchange when only route/amp.locale exist alongside CASTGC.
  const paths = [];
  try {
    const res = await withClient(
      (client) => client.postForm('/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do', { XH: '23000001' }, { skipCaptureGuard: true }),
      {
        apps: ['xjxxbg'],
        state: { cookies: [CAS_COOKIE, ...nonAuthCookies] },
        browserSsoImpl: null,
        persist: false,
        fetchImpl: async (url, init = {}) => {
          const parsed = new URL(url);
          const cookie = String(init.headers?.Cookie ?? '');
          paths.push(parsed.pathname);
          if (parsed.pathname === '/jwapp/sys/xjxxbg/*default/index.do') {
            if (parsed.searchParams.get('ticket') === 'ST-nonauth') {
              return new Response('<html>xjxxbg</html>', {
                status: 200,
                headers: {
                  'content-type': 'text/html',
                  'set-cookie': 'JSESSIONID=fresh-nonauth; Path=/jwapp; HttpOnly'
                }
              });
            }
            return new Response(null, {
              status: 302,
              headers: {
                location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fxjxxbg%2F*default%2Findex.do'
              }
            });
          }
          if (parsed.origin === 'https://icas.jnu.edu.cn') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do?ticket=ST-nonauth' }
            });
          }
          if (parsed.pathname === `/jwapp/sys/funauthapp/api/changeAppRole/xjxxbg/${STUDENT_ROLE_ID}.do`) {
            assert.match(cookie, /JSESSIONID=fresh-nonauth/);
            return new Response(JSON.stringify({ success: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          if (parsed.pathname === '/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do') {
            assert.match(cookie, /JSESSIONID=fresh-nonauth/);
            return new Response(JSON.stringify({ code: '0', datas: { cxxsjbxx: { rows: [{ XH: '23000001' }] } } }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          return new Response('missing', { status: 404 });
        }
      }
    );
    assert.equal(res.cxxsjbxx.rows[0].XH, '23000001');
    assert.equal(paths[0], '/jwapp/sys/xjxxbg/*default/index.do');
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('buildJwxtCasCandidates prioritizes EMAP app entry before guest /new/index.html even when apps is empty', async () => {
  assert.deepEqual(buildJwxtCasCandidates({ apps: [] }), [
    'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
    'https://jw.jnu.edu.cn/new/index.html'
  ]);
  assert.deepEqual(buildJwxtCasCandidates(), [
    'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
    'https://jw.jnu.edu.cn/new/index.html'
  ]);
  assert.deepEqual(buildJwxtCasCandidates({ apps: ['xjxxbg'] }), [
    'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
    'https://jw.jnu.edu.cn/new/index.html'
  ]);

  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;
  const visited = [];
  try {
    const out = await withClient(
      async () => 'ok',
      {
        apps: [],
        state: { cookies: [CAS_COOKIE] },
        browserSsoImpl: null,
        persist: false,
        fetchImpl: async (url) => {
          const parsed = new URL(url);
          visited.push(parsed.pathname);
          if (parsed.pathname === '/jwapp/sys/wdkb/*default/index.do') {
            if (parsed.searchParams.get('ticket') === 'ST-empty-apps') {
              return new Response('<html>wdkb</html>', {
                status: 200,
                headers: {
                  'content-type': 'text/html',
                  'set-cookie': 'JSESSIONID=wdkb-empty-apps; Path=/jwapp; HttpOnly'
                }
              });
            }
            return new Response(null, {
              status: 302,
              headers: {
                location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fwdkb%2F*default%2Findex.do'
              }
            });
          }
          if (parsed.origin === 'https://icas.jnu.edu.cn') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do?ticket=ST-empty-apps' }
            });
          }
          return new Response('missing', { status: 404 });
        }
      }
    );
    assert.equal(out, 'ok');
    assert.equal(visited[0], '/jwapp/sys/wdkb/*default/index.do');
    assert.equal(visited.includes('/new/index.html'), false);
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});

test('JwxtClient preserves 502 diagnostics over /new/index.html no-cas-redirect and maps upstream 5xx to UPSTREAM_ERROR (exit 4)', async () => {
  const prevBackend = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const fetch502ThenSpa = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/jwapp/sys/xjxxbg/*default/index.do') {
      return new Response('<html><head><title>502 Bad Gateway</title></head><body>openresty</body></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' }
      });
    }
    if (parsed.pathname === '/new/index.html') {
      return new Response('<html><body><div id="app">Guest SPA</div></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }
    return new Response('missing', { status: 404 });
  };

  try {
    // 1. Candidate 1 (xjxxbg) -> 502, Candidate 2 (/new/index.html) -> 200 no-cas-redirect,
    //    browser SSO -> 502 upstream-error => throws UPSTREAM_ERROR (exit 4), preserving 502 diagnostics & full redacted trace.
    await assert.rejects(
      () => withClient(
        () => assert.fail('operation should not run'),
        {
          apps: ['xjxxbg'],
          state: { cookies: [CAS_COOKIE] },
          fetchImpl: fetch502ThenSpa,
          browserSsoImpl: async () => ({
            ok: false,
            reason: 'upstream-error',
            status: 502,
            finalHost: 'jw.jnu.edu.cn',
            finalPath: '/jwapp/sys/xjxxbg/*default/index.do;jsessionid=SECRET?ticket=ST-secret'
          }),
          persist: false
        }
      ),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_ERROR');
        assert.equal(exitCodeFor(err.code), 4);
        assert.equal(err.details?.reason, 'upstream-error');
        assert.equal(err.details?.httpReason, 'unexpected-status-502');
        assert.equal(err.details?.httpStatus, 502);
        assert.equal(err.details?.browserStatus, 502);
        assert.equal(err.details?.browserFinalHost, 'jw.jnu.edu.cn');
        assert.equal(err.details?.browserFinalPath, '/jwapp/sys/xjxxbg/*default/index.do');
        assert.deepEqual(err.details?.httpTrace, [
          'jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
          'jw.jnu.edu.cn/new/index.html'
        ]);
        assert.doesNotMatch(JSON.stringify(err.details), /SECRET|ST-secret|jsessionid|\?/i);
        return true;
      }
    );

    // 2. Same HTTP failure with browserSsoImpl=null (and also browser-sso-disabled) => still UPSTREAM_ERROR (exit 4).
    for (const browserSsoImpl of [null, async () => ({ ok: false, reason: 'browser-sso-disabled' })]) {
      await assert.rejects(
        () => withClient(
          () => assert.fail('operation should not run'),
          {
            apps: ['xjxxbg'],
            state: { cookies: [CAS_COOKIE] },
            fetchImpl: fetch502ThenSpa,
            browserSsoImpl,
            persist: false
          }
        ),
        (err) => {
          assert.equal(err.code, 'UPSTREAM_ERROR');
          assert.equal(exitCodeFor(err.code), 4);
          assert.equal(err.details?.httpReason, 'unexpected-status-502');
          assert.equal(err.details?.httpStatus, 502);
          assert.deepEqual(err.details?.httpTrace, [
            'jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
            'jw.jnu.edu.cn/new/index.html'
          ]);
          return true;
        }
      );
    }

    // 3. If HTTP hit 502 but browser SSO reached ICAS login form => LOGIN_REQUIRED (exit 3) while keeping 502 HTTP diagnostics.
    await assert.rejects(
      () => withClient(
        () => assert.fail('operation should not run'),
        {
          apps: ['xjxxbg'],
          state: { cookies: [CAS_COOKIE] },
          fetchImpl: fetch502ThenSpa,
          browserSsoImpl: async () => ({
            ok: false,
            reason: 'cas-login-required',
            finalHost: 'icas.jnu.edu.cn',
            finalPath: '/cas/login'
          }),
          persist: false
        }
      ),
      (err) => {
        assert.equal(err.code, 'LOGIN_REQUIRED');
        assert.equal(exitCodeFor(err.code), 3);
        assert.equal(err.details?.reason, 'cas-login-required');
        assert.equal(err.details?.httpReason, 'unexpected-status-502');
        assert.equal(err.details?.httpStatus, 502);
        return true;
      }
    );

    // 4. JwxtClient.request() returning HTML 502 on changeAppRole or module .do throws UPSTREAM_ERROR (NOT UPSTREAM_CHANGED).
    await assert.rejects(
      () => withClient(
        () => assert.fail('should fail during changeAppRole 502'),
        {
          apps: ['xjxxbg'],
          state: { cookies: [CAS_COOKIE, STALE_JWXT_COOKIE] },
          browserSsoImpl: null,
          persist: false,
          fetchImpl: async () => new Response('<html><title>502 Bad Gateway</title><body>openresty</body></html>', {
            status: 502,
            headers: { 'content-type': 'text/html' }
          })
        }
      ),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_ERROR');
        assert.equal(exitCodeFor(err.code), 4);
        assert.equal(err.details?.status, 502);
        assert.equal(err.details?.snippet, undefined);
        return true;
      }
    );

    const apiClient = new JwxtClient({
      state: { cookies: [STALE_JWXT_COOKIE] },
      browserSsoImpl: null,
      persist: false,
      fetchImpl: async () => new Response('<html><title>502 Bad Gateway | 云防护</title></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' }
      })
    });
    await assert.rejects(
      () => apiClient.postForm('/jwapp/sys/xjxxbg/modules/xsxxbgsq/cxxsjbxx.do', { XH: '23000001' }, { skipCaptureGuard: true }),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_ERROR');
        assert.equal(exitCodeFor(err.code), 4);
        assert.equal(err.details?.status, 502);
        return true;
      }
    );
  } finally {
    if (prevBackend !== undefined) process.env.JNU_BACKEND = prevBackend;
  }
});
