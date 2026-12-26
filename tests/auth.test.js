import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';

import {
  ICAS_LOGIN_URL,
  exchangeCasTicket,
  hasCasSession,
  hasHostSession,
  resolveEntryUrl
} from '../src/lib/cas.js';
import { CookieJar } from '../src/lib/cookies.js';
import {
  JWXT_LOGIN_URL,
  JWXT_STATUS_PATH,
  JWXT_USER_INFO_PATH,
  JwxtClient,
  buildUrl
} from '../src/lib/jwxt.js';
import { saveState } from '../src/lib/state.js';
import { CAS_ENTRY_URL } from '../src/modules/auth.js';
import { doctor } from '../src/modules/doctor.js';
import { SILAB_LOGIN_URL, SILAB_URL } from '../src/modules/silab.js';
import { run } from '../src/main.js';

const HOME = mkdtempSync(join(tmpdir(), 'jnu-cli-auth-'));
const originalFetch = globalThis.fetch;
const SESSION_COOKIE = {
  name: 'MOD_AMP_AUTH',
  value: 'mock',
  domain: '.jnu.edu.cn',
  path: '/',
  expires: -1
};

test.after(() => {
  globalThis.fetch = originalFetch;
  rmSync(HOME, { recursive: true, force: true });
});

test('JNU auth enters at icas.jnu.edu.cn while named services open directly', () => {
  assert.equal(CAS_ENTRY_URL, 'https://icas.jnu.edu.cn/cas/login');
  assert.equal(ICAS_LOGIN_URL, CAS_ENTRY_URL);
  assert.equal(JWXT_LOGIN_URL, 'https://jw.jnu.edu.cn/new/index.html');
  assert.notEqual(CAS_ENTRY_URL, JWXT_LOGIN_URL);
  assert.equal(resolveEntryUrl(), CAS_ENTRY_URL);
  assert.equal(resolveEntryUrl('silab'), 'https://silab.jnu.edu.cn');
  assert.equal(resolveEntryUrl('pysd'), 'https://pysd.jnu.edu.cn/weoverview/overview/index.do');
  assert.equal(SILAB_LOGIN_URL, SILAB_URL);
  assert.equal(buildUrl(JWXT_USER_INFO_PATH, { type: '' }).href.startsWith('https://jw.jnu.edu.cn/jsonp/'), true);
});

test('hasCasSession, hasHostSession, and exchangeCasTicket manage direct-to-ICAS redirects safely', async () => {
  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-mock',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };
  assert.equal(hasCasSession([casCookie]), true);
  assert.equal(hasHostSession([casCookie], 'jw.jnu.edu.cn'), false);
  assert.equal(hasHostSession([SESSION_COOKIE], 'jw.jnu.edu.cn'), true);
  assert.equal(hasHostSession([SESSION_COOKIE], 'cw.jnu.edu.cn', { exactHost: true }), false);

  const jar = new CookieJar([casCookie]);
  const calls = [];
  const exchanged = await exchangeCasTicket(jar, JWXT_LOGIN_URL, {
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fnew%2Findex.html' }
        });
      }
      if (calls.length === 2) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://jw.jnu.edu.cn/new/index.html?ticket=ST-mock' }
        });
      }
      if (calls.length === 3) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://jw.jnu.edu.cn/new/index.html',
            'set-cookie': 'MOD_AMP_AUTH=mock-jwxt; Path=/; Domain=.jnu.edu.cn'
          }
        });
      }
      return new Response('<html>jwxt</html>', { status: 200 });
    }
  });
  assert.equal(calls[0], JWXT_LOGIN_URL);
  assert.equal(exchanged.ok, true);
  assert.equal(exchanged.host, 'jw.jnu.edu.cn');
  assert.equal(hasHostSession(jar.cookies, 'jw.jnu.edu.cn'), true);

  const expiredJar = new CookieJar([]);
  let expiredCalls = 0;
  const loginNeeded = await exchangeCasTicket(expiredJar, JWXT_LOGIN_URL, {
    fetchImpl: async () => {
      expiredCalls += 1;
      if (expiredCalls === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fnew%2Findex.html' }
        });
      }
      return new Response('<form>ICAS login</form>', { status: 200 });
    }
  });
  assert.deepEqual(loginNeeded, {
    ok: false,
    reason: 'cas-login-required',
    finalUrl: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fnew%2Findex.html',
    hopTrace: ['jw.jnu.edu.cn/new/index.html', 'icas.jnu.edu.cn/cas/login']
  });

  const externalBlocked = await exchangeCasTicket(new CookieJar([casCookie]), JWXT_LOGIN_URL, {
    fetchImpl: async () => new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example.com/steal' }
    })
  });
  assert.equal(externalBlocked.ok, false);
  assert.equal(externalBlocked.reason, 'disallowed-redirect-host');

  const staticHtmlNoCookie = await exchangeCasTicket(new CookieJar([casCookie, SESSION_COOKIE]), 'https://cw.jnu.edu.cn/fee/PayList.html', {
    fetchImpl: async () => new Response('<html>PayList</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' }
    })
  });
  assert.equal(staticHtmlNoCookie.ok, false);
  assert.equal(staticHtmlNoCookie.reason, 'no-cas-redirect');

  const auth4Required = await exchangeCasTicket(new CookieJar([casCookie]), 'https://mynet.jnu.edu.cn', {
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://mynet.jnu.edu.cn/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=mock' }
        });
      }
      return new Response('<form>auth4</form>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
  });
  assert.equal(auth4Required.ok, false);
  assert.equal(auth4Required.reason, 'cas-login-required');
  assert.equal(auth4Required.finalUrl, 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=mock');

  const portalJar = new CookieJar([casCookie]);
  const portalCalls = [];
  const portalExchanged = await exchangeCasTicket(portalJar, 'https://www.jnu.edu.cn/tz/list.psp', {
    fetchImpl: async (url) => {
      portalCalls.push(String(url));
      if (portalCalls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=http%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
        });
      }
      if (portalCalls.length === 2) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://www.jnu.edu.cn/tz/list.psp?ticket=ST-portal-mock' }
        });
      }
      if (portalCalls.length === 3) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'http://www.jnu.edu.cn/tz/list.psp',
            'set-cookie': 'JSESSIONID=portal-mock; Path=/; HttpOnly'
          }
        });
      }
      return new Response('<html><div class="xnReportContent"></div></html>', { status: 200 });
    }
  });
  assert.equal(portalExchanged.ok, true);
  assert.equal(portalExchanged.host, 'www.jnu.edu.cn');
  assert.equal(portalCalls[2], 'https://www.jnu.edu.cn/tz/list.psp?ticket=ST-portal-mock');
  assert.equal(portalCalls[3], 'https://www.jnu.edu.cn/tz/list.psp');
  assert.equal(hasHostSession(portalJar.cookies, 'www.jnu.edu.cn', { exactHost: true }), true);
});

test('auth status reports icas-session-saved and exchanges CAS ticket when JWXT cookies are absent', async () => {
  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-mock',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };
  await withIsolatedHome(async () => {
    await saveState({ cookies: [casCookie], savedAt: '2026-10-26T00:00:00.000Z' });
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.startsWith('https://icas.jnu.edu.cn/')) {
        return new Response('<form>ICAS login</form>', { status: 200 });
      }
      if (target.includes('userDesktopInfo')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login' }
        });
      }
      return new Response(JSON.stringify({ hasLogin: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };
    const started = Date.now();
    // Explicitly unset JNU_DISABLE_BROWSER_SSO to verify auth status stays pure HTTP without launching Playwright.
    const res = await invoke(['auth', 'status'], { JNU_DISABLE_BROWSER_SSO: undefined });
    assert.ok(Date.now() - started < 5000, 'auth status must not launch a slow headless browser');
    assert.equal(res.code, 0);
    assert.equal(res.body.data.loggedIn, true);
    assert.equal(res.body.data.reason, 'icas-session-saved');
    assert.equal(res.body.data.casSession, true);
    assert.equal(res.body.data.jwxtActive, false);
  });
});

test('auth status retries CAS exchange when stale jw.jnu.edu.cn cookies expire while CASTGC is valid', async () => {
  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-valid',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };
  const staleJwxtCookie = {
    name: 'JSESSIONID',
    value: 'stale-jwxt',
    domain: 'jw.jnu.edu.cn',
    path: '/',
    expires: -1
  };
  await withIsolatedHome(async () => {
    await saveState({ cookies: [casCookie, staleJwxtCookie], savedAt: '2026-10-26T00:00:00.000Z' });
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      const cookie = String(init.headers?.Cookie ?? '');
      if (target.includes('userDesktopInfo')) {
        if (cookie.includes('JSESSIONID=fresh-jwxt')) {
          return new Response(JSON.stringify({ hasLogin: true, userId: '23000001', userName: '张三' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fnew%2Findex.html' }
        });
      }
      if (target.includes('getCurrentLocale')) {
        return new Response(JSON.stringify({ hasLogin: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (target.startsWith('https://jw.jnu.edu.cn/new/index.html') || target.startsWith('https://jw.jnu.edu.cn/jwapp/sys/')) {
        if (target.includes('ticket=ST-fresh')) {
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://jw.jnu.edu.cn/new/index.html',
              'set-cookie': 'JSESSIONID=fresh-jwxt; Path=/; HttpOnly'
            }
          });
        }
        if (cookie.includes('JSESSIONID=fresh-jwxt')) {
          return new Response('<html>jwxt</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fnew%2Findex.html' }
        });
      }
      if (target.startsWith('https://icas.jnu.edu.cn/cas/login')) {
        assert.match(cookie, /CASTGC=TGT-valid/);
        return new Response(null, {
          status: 302,
          headers: { location: 'https://jw.jnu.edu.cn/new/index.html?ticket=ST-fresh' }
        });
      }
      return new Response('unexpected', { status: 404 });
    };
    const res = await invoke(['auth', 'status']);
    assert.equal(res.code, 0);
    assert.equal(res.body.data.loggedIn, true);
    assert.equal(res.body.data.reason, 'jwxt-session-active');
    assert.equal(res.body.data.casSession, true);
    assert.equal(res.body.data.userId, '23000001');
  });
});

test('auth status reads userDesktopInfo and persists refreshed cookies', async () => {
  const calls = [];
  const state = await withIsolatedHome(async () => {
    await saveState({ cookies: [SESSION_COOKIE] });
    const client = new JwxtClient({
      state: { cookies: [SESSION_COOKIE] },
      fetchImpl: async (url) => {
        calls.push(String(url));
        return new Response(JSON.stringify({
          userId: '23000001',
          userName: '张三',
          hasLogin: true
        }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'amp.locale=zh; Path=/; Domain=.jnu.edu.cn; Secure'
          }
        });
      }
    });

    const result = await client.loginStatus();
    await client.persist();
    return result;
  });

  assert.deepEqual(state, {
    loggedIn: true,
    userId: '23000001',
    userName: '张三'
  });
  assert.match(calls[0], /\/jsonp\/userDesktopInfo\.json\?type=&_t=/);
});

test('auth status falls back to getCurrentLocale when user info redirects to ICAS', async () => {
  const calls = [];
  const client = new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes('userDesktopInfo')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=auth4' }
        });
      }
      return new Response(JSON.stringify({ hasLogin: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });

  const result = await client.loginStatus();
  assert.deepEqual(result, { loggedIn: false, userId: null, userName: null });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /getCurrentLocale\.json/);
});

test('auth status reports a missing session without a network request', async () => {
  rmSync(join(HOME, 'session.json'), { force: true });
  const result = await withIsolatedHome(() => invoke(['auth', 'status']));
  assert.equal(result.code, 0);
  assert.equal(result.body.data.loggedIn, false);
  assert.equal(result.body.data.reason, 'session-missing');
});

test('real-mode auth endpoints bypass the capture guard, business endpoints do not', async () => {
  const result = await new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    fetchImpl: async () => new Response(JSON.stringify({ hasLogin: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }).loginStatus();
  assert.equal(result.loggedIn, true);

  const business = await assertRejects(() => new JwxtClient({
    state: { cookies: [SESSION_COOKIE] },
    fetchImpl: async () => new Response('{}', { status: 200 })
  }).get('/guessed/course-endpoint'));
  assert.equal(business.code, 'UPSTREAM_NOT_CAPTURED');
});

test('doctor checks the verified JNU user info endpoint', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('{"hasLogin":false}', {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const result = await withIsolatedHome(() => doctor());
  assert.equal(result.checks.network.ok, true);
  assert.equal(result.checks.network.endpoint, JWXT_USER_INFO_PATH);
  assert.match(calls[0].url, /^https:\/\/jw\.jnu\.edu\.cn\/jsonp\/userDesktopInfo\.json/);
});

test('auth refresh --service jwxt targets CAS-protected EMAP entry URL rather than guest /new/index.html', async () => {
  const jwxtRefresh = await invoke(['auth', 'refresh', '--service', 'jwxt'], { JNU_BACKEND: 'mock' });
  assert.equal(jwxtRefresh.code, 0);
  assert.equal(jwxtRefresh.body.data.refreshed, true);
  assert.equal(jwxtRefresh.body.data.service, 'jwxt');
  assert.equal(jwxtRefresh.body.data.entryUrl, 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do');

  const feeRefresh = await invoke(['auth', 'refresh', '--service', 'fee'], { JNU_BACKEND: 'mock' });
  assert.equal(feeRefresh.code, 0);
  assert.equal(feeRefresh.body.data.entryUrl, 'https://cw.jnu.edu.cn/fee/PayList.html');

  const casRefresh = await invoke(['auth', 'refresh'], { JNU_BACKEND: 'mock' });
  assert.equal(casRefresh.code, 0);
  assert.equal(casRefresh.body.data.entryUrl, 'https://icas.jnu.edu.cn/cas/login');
});

test('auth status ignores non-auth route/amp.locale cookies and proactively exchanges CAS on EMAP entry first', async () => {
  const casCookie = {
    name: 'CASTGC',
    value: 'TGT-route-only',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    expires: -1
  };
  const routeCookie = {
    name: 'route',
    value: 'lb-node-1',
    domain: 'jw.jnu.edu.cn',
    path: '/jsonp',
    expires: -1
  };
  const localeCookie = {
    name: 'amp.locale',
    value: 'zh',
    domain: 'jw.jnu.edu.cn',
    path: '/',
    expires: -1
  };
  const seenUrls = [];
  await withIsolatedHome(async () => {
    await saveState({ cookies: [casCookie, routeCookie, localeCookie], savedAt: '2026-10-26T00:00:00.000Z' });
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      const cookie = String(init.headers?.Cookie ?? '');
      seenUrls.push(new URL(target).pathname);
      if (target.startsWith('https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do')) {
        if (target.includes('ticket=ST-route-ok')) {
          return new Response('<html>wdkb</html>', {
            status: 200,
            headers: {
              'content-type': 'text/html',
              'set-cookie': 'MOD_AMP_AUTH=fresh-amp; Path=/; HttpOnly'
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
      if (target.startsWith('https://icas.jnu.edu.cn/cas/login')) {
        assert.match(cookie, /CASTGC=TGT-route-only/);
        return new Response(null, {
          status: 302,
          headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do?ticket=ST-route-ok' }
        });
      }
      if (target.includes('userDesktopInfo')) {
        assert.match(cookie, /MOD_AMP_AUTH=fresh-amp/);
        return new Response(JSON.stringify({ hasLogin: true, userId: '23000001', userName: '张三' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('unexpected', { status: 404 });
    };
    const res = await invoke(['auth', 'status']);
    assert.equal(res.code, 0);
    assert.equal(res.body.data.loggedIn, true);
    assert.equal(res.body.data.reason, 'jwxt-session-active');
    assert.equal(seenUrls[0], '/jwapp/sys/wdkb/*default/index.do');
  });
});

async function invoke(args, env = {}) {
  const previous = {};
  const merged = {
    JNU_BACKEND: undefined,
    JNU_MOCK_FILE: undefined,
    JNU_DISABLE_BROWSER_SSO: '1',
    JNU_CLI_HOME: HOME,
    ...env
  };
  for (const [key, value] of Object.entries(merged)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  let output = '';
  const stdout = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    }
  });
  try {
    const code = await run(args, { stdout });
    return { code, body: JSON.parse(output) };
  } finally {
    process.exitCode = 0;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withIsolatedHome(fn) {
  const previous = process.env.JNU_CLI_HOME;
  process.env.JNU_CLI_HOME = HOME;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.JNU_CLI_HOME;
    else process.env.JNU_CLI_HOME = previous;
  }
}

async function assertRejects(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  assert.fail('Expected operation to reject.');
}
