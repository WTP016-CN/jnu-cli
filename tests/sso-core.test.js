import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  collectJwxkFailureDiagnostics,
  createJwxkSessionObserver,
  exportSession,
  extractJwxkSession,
  hydrateContextCookies,
  readJwxkStorageFromPage,
  resolveBrowserSsoEntryUrl,
  silentBrowserSso,
  waitForSession
} from '../src/lib/browser-sso.js';
import {
  exchangeCasTicket,
  extractHtmlRedirect,
  hasCasSession,
  hasHostSession,
  isLoginPageHtml
} from '../src/lib/cas.js';
import { CookieJar, parseSetCookie } from '../src/lib/cookies.js';
import { CliError } from '../src/lib/errors.js';
import { withServiceSession } from '../src/lib/http-session.js';
import { loadState, saveState } from '../src/lib/state.js';

const HOME = mkdtempSync(join(tmpdir(), 'jnu-cli-sso-core-'));

test.after(() => {
  rmSync(HOME, { recursive: true, force: true });
});

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// src/lib/cookies.js
// ---------------------------------------------------------------------------

test('CookieJar enforces host-only vs leading-dot domains, RFC 6265 ordering, Domain= validation, and expiry edge cases', () => {
  const jar = new CookieJar([
    { name: 'host_only', value: 'root', domain: 'jnu.edu.cn', path: '/' },
    { name: 'wildcard', value: 'all', domain: '.jnu.edu.cn', path: '/' },
    { name: 'sid', value: 'sub-root', domain: '.jnu.edu.cn', path: '/' },
    { name: 'sid', value: 'host-root', domain: 'jw.jnu.edu.cn', path: '/' },
    { name: 'sid', value: 'host-deep', domain: 'jw.jnu.edu.cn', path: '/jwapp/sys' },
    { name: 'sid', value: 'dot-host-root', domain: '.jw.jnu.edu.cn', path: '/' },
    { name: 'sec', value: 'https-only', domain: 'jw.jnu.edu.cn', path: '/', secure: true }
  ]);

  // Host-only jnu.edu.cn cookie must NOT leak to subdomains.
  const jwHeader = jar.header('https://jw.jnu.edu.cn/jwapp/sys/wdkb');
  assert.doesNotMatch(jwHeader, /host_only=/);
  assert.match(jwHeader, /wildcard=all/);
  assert.match(jwHeader, /sec=https-only/);

  // RFC 6265 §5.4 ordering: longer path first, then longer domain, then host-only before leading-dot,
  // sending all matching scopes without name-only dedup.
  const sidValues = jwHeader.split('; ').filter((p) => p.startsWith('sid='));
  assert.deepEqual(sidValues, [
    'sid=host-deep',
    'sid=host-root',
    'sid=dot-host-root',
    'sid=sub-root'
  ]);

  // Host-only jnu.edu.cn DOES match exact host jnu.edu.cn.
  assert.match(jar.header('https://jnu.edu.cn/'), /host_only=root/);
  // Secure cookie is omitted over plain http:.
  assert.doesNotMatch(jar.header('http://jw.jnu.edu.cn/jwapp/sys/wdkb'), /sec=https-only/);

  // Domain= attribute rejects foreign and sibling domains.
  assert.equal(parseSetCookie('evil=1; Domain=evil.com; Path=/', 'https://jw.jnu.edu.cn/'), null);
  assert.equal(parseSetCookie('sib=1; Domain=jwxk.jnu.edu.cn; Path=/', 'https://jw.jnu.edu.cn/'), null);
  const validDomain = parseSetCookie('ok=1; Domain=jnu.edu.cn; Path=/', 'https://jw.jnu.edu.cn/');
  assert.equal(validDomain.domain, '.jnu.edu.cn');

  // Pre-1970 Expires is clamped to 0 (expired), NOT negative (-1 session).
  const pre1970 = parseSetCookie('old=x; Expires=Wed, 31 Dec 1969 23:59:59 GMT; Path=/', 'https://jw.jnu.edu.cn/');
  assert.equal(pre1970.expires, 0);

  // Storing an expired Set-Cookie for an absent cookie must NOT mark jar dirty.
  const cleanJar = new CookieJar([{ name: 'keep', value: '1', domain: 'jw.jnu.edu.cn', path: '/' }]);
  assert.equal(cleanJar.dirty, false);
  cleanJar.store('https://jw.jnu.edu.cn/', ['absent=x; Max-Age=0; Path=/']);
  assert.equal(cleanJar.dirty, false);

  // Max-Age=0 deletes an existing matching cookie and marks jar dirty.
  cleanJar.store('https://jw.jnu.edu.cn/', ['keep=; Max-Age=0; Path=/']);
  assert.equal(cleanJar.dirty, true);
  assert.equal(cleanJar.header('https://jw.jnu.edu.cn/'), '');
});

test('CookieJar deleteHostCookies, snapshot/restore, and replaceCookies behave safely', () => {
  const jar = new CookieJar([
    { name: 'CASTGC', value: 'TGT-1', domain: 'icas.jnu.edu.cn', path: '/cas' },
    { name: 'TGC_PROD', value: 'TGT-2', domain: '.jnu.edu.cn', path: '/' },
    { name: 'iPlanetDirectoryPro', value: 'IDP-1', domain: '.jnu.edu.cn', path: '/' },
    { name: 'PHPSESSID', value: 'a4', domain: 'auth4.jnu.edu.cn', path: '/' },
    { name: 'JSESSIONID', value: 'jw-1', domain: 'jw.jnu.edu.cn', path: '/' },
    { name: 'MOD_AMP_AUTH', value: 'amp-1', domain: '.jnu.edu.cn', path: '/' },
    { name: 'WEU', value: 'xk-1', domain: 'jwxk.jnu.edu.cn', path: '/' }
  ]);

  const snap = jar.snapshot();
  assert.equal(snap.dirty, false);

  // exactHost: true removes jw.jnu.edu.cn only, keeping auth hosts, CAS TGCs, .jnu.edu.cn, and other hosts.
  const removedExact = jar.deleteHostCookies('jw.jnu.edu.cn', { exactHost: true });
  assert.equal(removedExact, 1);
  assert.equal(jar.dirty, true);
  assert.deepEqual(
    jar.cookies.map((c) => c.name).sort(),
    ['CASTGC', 'MOD_AMP_AUTH', 'PHPSESSID', 'TGC_PROD', 'WEU', 'iPlanetDirectoryPro']
  );

  // exactHost: false also removes non-TGC .jnu.edu.cn cookies, but STILL preserves CAS TGC & auth hosts.
  const removedWild = jar.deleteHostCookies('jw.jnu.edu.cn', { exactHost: false });
  assert.equal(removedWild, 1);
  assert.deepEqual(
    jar.cookies.map((c) => c.name).sort(),
    ['CASTGC', 'PHPSESSID', 'TGC_PROD', 'WEU', 'iPlanetDirectoryPro']
  );

  // Cannot delete auth-host cookies even if explicitly targeted.
  assert.equal(jar.deleteHostCookies('icas.jnu.edu.cn', { exactHost: true }), 0);
  assert.equal(jar.deleteHostCookies('auth4.jnu.edu.cn', { exactHost: true }), 0);

  // restore() reverts cookies and dirty flag.
  jar.restore(snap);
  assert.equal(jar.dirty, false);
  assert.equal(jar.cookies.length, 7);

  // replaceCookies overwrites jar and marks dirty.
  jar.replaceCookies([{ name: 'CASTGC', value: 'TGT-new', domain: 'icas.jnu.edu.cn', path: '/cas' }]);
  assert.equal(jar.dirty, true);
  assert.equal(jar.cookies.length, 1);
  assert.equal(jar.cookies[0].value, 'TGT-new');
});

// ---------------------------------------------------------------------------
// src/lib/cas.js
// ---------------------------------------------------------------------------

test('hasCasSession and hasHostSession validate cookie names, values, expiry, and host boundaries', () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  const future = Math.floor(Date.now() / 1000) + 3600;

  assert.equal(hasCasSession([{ name: 'CASTGC', value: 'TGT-1', domain: 'icas.jnu.edu.cn', path: '/cas' }]), true);
  assert.equal(hasCasSession([{ name: 'TGC', value: 'TGT-2', domain: 'cas.jnu.edu.cn', path: '/cas' }]), true);
  assert.equal(hasCasSession([{ name: 'CASTGC_JNU', value: 'TGT-3', domain: 'auth4.jnu.edu.cn', path: '/' }]), true);
  assert.equal(hasCasSession([{ name: 'iPlanetDirectoryPro', value: 'idp', domain: '.jnu.edu.cn', path: '/' }]), true);
  assert.equal(hasCasSession([{ name: 'MOD_AUTH_CAS', value: 'mac', domain: 'icas.jnu.edu.cn', path: '/' }]), true);

  // Reject empty, whitespace, quoted-empty, expired, JSESSIONID-only, or non-auth host.
  assert.equal(hasCasSession([{ name: 'CASTGC', value: '', domain: 'icas.jnu.edu.cn', path: '/cas' }]), false);
  assert.equal(hasCasSession([{ name: 'CASTGC', value: '   ', domain: 'icas.jnu.edu.cn', path: '/cas' }]), false);
  assert.equal(hasCasSession([{ name: 'CASTGC', value: '""', domain: 'icas.jnu.edu.cn', path: '/cas' }]), false);
  assert.equal(hasCasSession([{ name: 'CASTGC', value: 'TGT', domain: 'icas.jnu.edu.cn', expires: past }]), false);
  assert.equal(hasCasSession([{ name: 'JSESSIONID', value: 'abc', domain: 'icas.jnu.edu.cn', expires: future }]), false);
  assert.equal(hasCasSession([{ name: 'CASTGC', value: 'TGT', domain: 'jw.jnu.edu.cn' }]), false);

  // hasHostSession excludes auth hosts and CAS TGC names for non-auth target hosts.
  assert.equal(
    hasHostSession([{ name: 'PHPSESSID', value: 'a4', domain: 'auth4.jnu.edu.cn' }], 'jw.jnu.edu.cn'),
    false
  );
  assert.equal(
    hasHostSession([{ name: 'iPlanetDirectoryPro', value: 'idp', domain: '.jnu.edu.cn' }], 'jw.jnu.edu.cn'),
    false
  );
  assert.equal(
    hasHostSession([{ name: 'JSESSIONID', value: '', domain: 'jw.jnu.edu.cn' }], 'jw.jnu.edu.cn', { exactHost: true }),
    false
  );
  assert.equal(
    hasHostSession([{ name: 'JSESSIONID', value: 'ok', domain: 'jw.jnu.edu.cn', expires: past }], 'jw.jnu.edu.cn', { exactHost: true }),
    false
  );
  assert.equal(
    hasHostSession([{ name: 'JSESSIONID', value: 'ok', domain: 'jw.jnu.edu.cn', expires: future }], 'jw.jnu.edu.cn', { exactHost: true }),
    true
  );
});

test('isLoginPageHtml and extractHtmlRedirect distinguish real login/redirect pages from content pages', () => {
  assert.equal(isLoginPageHtml('<html><head><title>暨南大学统一身份认证</title></head></html>'), true);
  assert.equal(isLoginPageHtml('<form action="/cas/login"><input name="u"></form>'), true);
  assert.equal(isLoginPageHtml('<form><input type="password" name="p"></form>'), true);
  assert.equal(isLoginPageHtml('<script>location.href="https://icas.jnu.edu.cn/cas/login"</script>'), true);
  assert.equal(isLoginPageHtml('<meta http-equiv="refresh" content="0;url=https://auth4.jnu.edu.cn/cas_auth/public/casLogin">'), true);

  // Notice mentioning 统一身份认证 & icas.jnu.edu.cn in prose must NOT trigger false positive.
  assert.equal(
    isLoginPageHtml('<html><head><title>暨南大学</title></head><body><p>请登录 icas.jnu.edu.cn 统一身份认证</p></body></html>'),
    false
  );

  // Authenticated page containing /cas/logout or /logout in JS, meta, form, or anonymous function handler must NOT trigger false positive!
  assert.equal(
    isLoginPageHtml('<html><script>window.location.href = "https://icas.jnu.edu.cn/cas/logout?service=https://jw.jnu.edu.cn";</script></html>'),
    false
  );
  assert.equal(
    isLoginPageHtml('<html><meta http-equiv="refresh" content="0;url=https://icas.jnu.edu.cn/cas/logout"></html>'),
    false
  );
  assert.equal(
    isLoginPageHtml('<html><form action="https://icas.jnu.edu.cn/cas/logout"></form></html>'),
    false
  );
  assert.equal(
    isLoginPageHtml('<html><script>const logout = function() { window.location.href = "https://icas.jnu.edu.cn/cas/login"; };</script></html>'),
    false
  );
  assert.equal(
    isLoginPageHtml('<html><script>const go = () => { location.replace("https://icas.jnu.edu.cn/cas/login"); };</script></html>'),
    false
  );
  // Real amp-auth-adapter/login JS redirect still detected.
  assert.equal(
    isLoginPageHtml('<html><script>window.location.href = "https://jw.jnu.edu.cn/amp-auth-adapter/login?service=x";</script></html>'),
    true
  );

  // Meta refresh preserves ;jsessionid=... and decodes &amp;.
  assert.equal(
    extractHtmlRedirect(
      '<meta http-equiv="refresh" content="0;url=https://jw.jnu.edu.cn/app;jsessionid=ABC?a=1&amp;b=2">',
      'https://jw.jnu.edu.cn/'
    ),
    'https://jw.jnu.edu.cn/app;jsessionid=ABC?a=1&b=2'
  );
  assert.equal(
    extractHtmlRedirect(
      '<meta content="0; url=/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee" http-equiv="refresh">',
      'https://cw.jnu.edu.cn/fee/PayList.html'
    ),
    'https://cw.jnu.edu.cn/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee'
  );

  // Inline JS redirects.
  assert.equal(
    extractHtmlRedirect('<html><script>location="/cas"</script></html>', 'https://cw.jnu.edu.cn/fee/PayList.html'),
    'https://cw.jnu.edu.cn/cas'
  );
  assert.equal(
    extractHtmlRedirect(
      '<html><script>window.location.replace("https://icas.jnu.edu.cn/cas/login?service=x");</script></html>',
      'https://cw.jnu.edu.cn/fee/PayList.html'
    ),
    'https://icas.jnu.edu.cn/cas/login?service=x'
  );

  // Safety skips: logout URLs, anonymous functions, arrow functions, password form, event handlers, named functions, external hosts, javascript: URIs.
  assert.equal(
    extractHtmlRedirect(
      '<html><script>window.location.href = "https://icas.jnu.edu.cn/cas/logout?service=https://jw.jnu.edu.cn";</script></html>',
      'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<meta http-equiv="refresh" content="0;url=https://jw.jnu.edu.cn/amp-auth-adapter/logout">',
      'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>const handler = function() { window.location.href = "https://jw.jnu.edu.cn/other"; };</script>',
      'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>const handler = () => { location.href = "/other"; };</script>',
      'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<form><input type="password"></form><script>location.href="https://jw.jnu.edu.cn/ok"</script>',
      'https://icas.jnu.edu.cn/cas/login'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>btn.addEventListener("click", () => { location.href = "/other"; });</script>',
      'https://www.jnu.edu.cn/tz/list.psp'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>function goNext() { window.location.href = "/other"; }</script>',
      'https://www.jnu.edu.cn/tz/list.psp'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>window.location.href = "https://evil.example.com/phish";</script>',
      'https://jw.jnu.edu.cn/'
    ),
    null
  );
  assert.equal(
    extractHtmlRedirect(
      '<script>window.location.href = "javascript:void(0)";</script>',
      'https://jw.jnu.edu.cn/'
    ),
    null
  );
});

test('exchangeCasTicket handles headers, HTTPS upgrade on auth hosts, JS/meta redirects, targetHost override, and rollback', async () => {
  const secureCasCookie = {
    name: 'CASTGC',
    value: 'TGT-secure',
    domain: 'icas.jnu.edu.cn',
    path: '/cas',
    secure: true,
    expires: -1
  };
  const staleHostCookie = {
    name: 'JSESSIONID',
    value: 'stale-old',
    domain: 'cw.jnu.edu.cn',
    path: '/',
    expires: -1
  };

  // 1. JS redirect + http://icas downgrade upgraded to https:// (so Secure CASTGC is sent) + User-Agent/Referer + includeBody.
  const jar = new CookieJar([secureCasCookie, staleHostCookie]);
  const seen = [];
  const res = await exchangeCasTicket(jar, 'https://cw.jnu.edu.cn/fee/PayList.html', {
    clearTargetHostCookies: true,
    includeBody: true,
    fetchImpl: async (url, init = {}) => {
      seen.push({ url: String(url), headers: init.headers });
      if (seen.length === 1) {
        // Stale host cookie was cleared before hop 0.
        assert.equal(init.headers.Cookie, undefined);
        assert.match(init.headers['User-Agent'], /Mozilla\/5\.0/);
        assert.ok(init.headers['Accept-Language']);
        return new Response('<html><script>location="/fee/passport/cas"</script></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (seen.length === 2) {
        assert.equal(init.headers.Referer, 'https://cw.jnu.edu.cn/fee/PayList.html');
        // Reverse proxy returns http://icas.jnu.edu.cn -> must upgrade to https:// so Secure CASTGC is sent.
        return new Response(null, {
          status: 302,
          headers: { location: 'http://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fcw.jnu.edu.cn%2Ffee%2FPayList.html' }
        });
      }
      if (seen.length === 3) {
        assert.ok(String(url).startsWith('https://icas.jnu.edu.cn/cas/login'));
        assert.match(String(init.headers.Cookie ?? ''), /CASTGC=TGT-secure/);
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cw.jnu.edu.cn/fee/PayList.html?ticket=ST-fee' }
        });
      }
      return new Response('<html><body>PayList Ready</body></html>', {
        status: 200,
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'ASP.NET_SessionId=fresh-fee; Path=/; HttpOnly'
        }
      });
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.visitedAuthHost, true);
  assert.equal(res.finalHtml, '<html><body>PayList Ready</body></html>');
  assert.equal(res.redirectUrls.length, 3);
  assert.deepEqual(res.hopTrace, [
    'cw.jnu.edu.cn/fee/PayList.html',
    'cw.jnu.edu.cn/fee/passport/cas',
    'icas.jnu.edu.cn/cas/login',
    'cw.jnu.edu.cn/fee/PayList.html'
  ]);
  assert.equal(res.hopTrace.some((hop) => hop.includes('ticket=') || hop.includes('?')), false);
  assert.match(jar.header('https://cw.jnu.edu.cn/fee/PayList.html'), /ASP\.NET_SessionId=fresh-fee/);
  assert.doesNotMatch(jar.header('https://cw.jnu.edu.cn/fee/PayList.html'), /stale-old/);

  // 1b. Authenticated landing page with inline logout script MUST succeed (not false-positive cas-login-required).
  const logoutPageJar = new CookieJar([secureCasCookie]);
  const logoutPageRes = await exchangeCasTicket(logoutPageJar, 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do', {
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.startsWith('https://jw.jnu.edu.cn/jwapp/sys/wdkb') && !u.includes('ticket=')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login;jsessionid=SECRET-ICAS-SID?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fwdkb%2F*default%2Findex.do' }
        });
      }
      if (u.startsWith('https://icas.jnu.edu.cn/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do;jsessionid=SECRET-JW-SID?ticket=ST-wdkb' }
        });
      }
      return new Response(
        '<html><head><title>我的课表</title></head><body><script>var logout = function(){ window.location.href = "https://icas.jnu.edu.cn/cas/logout"; };</script></body></html>',
        {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'JSESSIONID=wdkb-ok; Path=/jwapp' }
        }
      );
    }
  });
  assert.equal(logoutPageRes.ok, true);
  assert.deepEqual(logoutPageRes.hopTrace, [
    'jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
    'icas.jnu.edu.cn/cas/login',
    'jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do'
  ]);

  // 2. targetHost override when starting directly from a server-returned auth-host redirect Location.
  const jwJar = new CookieJar([secureCasCookie]);
  const jwRes = await exchangeCasTicket(
    jwJar,
    'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn%2Fjwapp%2Fsys%2Fwdkb%2F*default%2Findex.do',
    {
      targetHost: 'jw.jnu.edu.cn',
      clearTargetHostCookies: true,
      fetchImpl: async (url) => {
        if (String(url).startsWith('https://icas.jnu.edu.cn/')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do?ticket=ST-jw' }
          });
        }
        return new Response('<html>wdkb</html>', {
          status: 200,
          headers: {
            'content-type': 'text/html',
            'set-cookie': 'JSESSIONID=jw-fresh; Path=/jwapp; HttpOnly'
          }
        });
      }
    }
  );
  assert.equal(jwRes.ok, true);
  assert.equal(jwRes.host, 'jw.jnu.edu.cn');
  assert.equal(jwRes.visitedAuthHost, true);

  // 3. Same-host redirect WITHOUT visiting any auth host must fail with no-cas-redirect and restore snapshot!
  const rollbackJar = new CookieJar([secureCasCookie, staleHostCookie]);
  const noCasRes = await exchangeCasTicket(rollbackJar, 'https://cw.jnu.edu.cn/fee/PayList.html', {
    clearTargetHostCookies: true,
    fetchImpl: async (url) => {
      if (String(url).endsWith('PayList.html')) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://cw.jnu.edu.cn/fee/index.html',
            'set-cookie': 'JSESSIONID=unauth-temp; Path=/'
          }
        });
      }
      return new Response('<html>still static shell</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }
  });
  assert.equal(noCasRes.ok, false);
  assert.equal(noCasRes.reason, 'no-cas-redirect');
  assert.deepEqual(noCasRes.hopTrace, ['cw.jnu.edu.cn/fee/PayList.html', 'cw.jnu.edu.cn/fee/index.html']);
  assert.equal(rollbackJar.dirty, false);
  assert.equal(rollbackJar.header('https://cw.jnu.edu.cn/'), 'JSESSIONID=stale-old');

  // 4. Network error during clearTargetHostCookies exchange also restores snapshot.
  const netJar = new CookieJar([secureCasCookie, staleHostCookie]);
  await assert.rejects(
    () => exchangeCasTicket(netJar, 'https://cw.jnu.edu.cn/fee/PayList.html', {
      clearTargetHostCookies: true,
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      }
    }),
    (err) => err.code === 'NETWORK_ERROR'
  );
  assert.equal(netJar.dirty, false);
  assert.equal(netJar.header('https://cw.jnu.edu.cn/'), 'JSESSIONID=stale-old');
});

// ---------------------------------------------------------------------------
// src/lib/browser-sso.js
// ---------------------------------------------------------------------------

test('hydrateContextCookies omits negative expires, clears excludeHost, keeps auth hosts, and falls back on malformed cookie', async () => {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const past = Math.floor(Date.now() / 1000) - 60;
  const cleared = [];
  const added = [];
  let bulkTried = false;

  const mockContext = {
    clearCookies: async (filter) => { cleared.push(filter); },
    addCookies: async (list) => {
      if (!bulkTried && list.length > 1) {
        bulkTried = true;
        throw new Error('simulated bulk cookie rejection');
      }
      if (list[0]?.name === 'bad_cookie') {
        throw new Error('bad cookie');
      }
      added.push(...list);
    }
  };

  const count = await hydrateContextCookies(
    mockContext,
    {
      cookies: [
        { name: 'CASTGC', value: 'TGT-1', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1, httpOnly: true, secure: true },
        { name: 'stale_target', value: 'old', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
        { name: 'expired_c', value: 'dead', domain: '.jnu.edu.cn', path: '/', expires: past },
        { name: 'foreign', value: 'no', domain: 'example.com', path: '/', expires: future },
        { name: 'bad_cookie', value: 'x', domain: 'ehall.jnu.edu.cn', path: '/', expires: future },
        { name: 'good_persisted', value: 'ok', domain: '.jnu.edu.cn', path: '/', expires: future, sameSite: 'None', secure: false }
      ]
    },
    { excludeHost: 'jw.jnu.edu.cn' }
  );

  assert.deepEqual(cleared, [{ domain: 'jw.jnu.edu.cn' }, { domain: '.jw.jnu.edu.cn' }]);
  assert.equal(count, 2);
  assert.deepEqual(added.map((c) => c.name), ['CASTGC', 'good_persisted']);
  assert.equal(Object.hasOwn(added[0], 'expires'), false);
  assert.equal(added[1].expires, future);
  // sameSite: 'None' without secure must be omitted to avoid Chromium rejection.
  assert.equal(Object.hasOwn(added[1], 'sameSite'), false);
});

test('waitForSession handles Path=/cas CASTGC, login-form fail-fast, jwxk token+studentCode wait, and info /init probe', async () => {
  // 1. !targetHost reads full context.cookies() (including Path=/cas CASTGC), ignores login form, and exits when form clears.
  let poll = 0;
  const casContext = {
    once: () => {},
    cookies: async (urls) => {
      // Must NOT pass [ICAS_ORIGIN] which drops Path=/cas!
      assert.equal(urls, undefined);
      return [{ name: 'CASTGC', value: 'TGT-cas', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }];
    }
  };
  const casPage = {
    isClosed: () => false,
    url: () => (poll === 0 ? 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin' : 'https://icas.jnu.edu.cn/cas/login'),
    evaluate: async () => {
      poll += 1;
      // Polls 1-2: still login form; poll 3: logged-in confirmation page.
      return poll <= 2;
    }
  };
  const casOutcome = await waitForSession(casContext, casPage, { targetUrl: null, timeoutMs: 8000 });
  assert.equal(casOutcome, 'authenticated');
  assert.ok(poll >= 3);

  // 2. failFastOnLoginForm returns 'login-required' after 2 consecutive polls on CAS login form.
  let ffPolls = 0;
  const ffContext = {
    once: () => {},
    cookies: async () => []
  };
  const ffPage = {
    isClosed: () => false,
    url: () => 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjw.jnu.edu.cn',
    evaluate: async () => {
      ffPolls += 1;
      return true;
    }
  };
  const ffOutcome = await waitForSession(ffContext, ffPage, {
    targetUrl: 'https://jw.jnu.edu.cn/new/index.html',
    timeoutMs: 10000,
    failFastOnLoginForm: true
  });
  assert.equal(ffOutcome, 'login-required');
  assert.equal(ffPolls, 2);

  // 3. jwxk waits for both token and studentCode cleanly.
  let jwxkReads = 0;
  const jwxkContext = { once: () => {}, cookies: async () => [] };
  const jwxkPage = {
    isClosed: () => false,
    url: () => 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/grablessons.do',
    evaluate: async () => {
      jwxkReads += 1;
      if (jwxkReads === 1) return { token: 'tok-1', studentCode: null, studentInfo: null };
      return { token: 'tok-1', studentCode: '2026000001', studentInfo: null };
    }
  };
  const jwxkOutcome = await waitForSession(jwxkContext, jwxkPage, {
    targetUrl: 'https://jwxk.jnu.edu.cn',
    timeoutMs: 8000,
    failFastOnLoginForm: true
  });
  assert.equal(jwxkOutcome, 'authenticated');
  assert.equal(jwxkReads, 2);

  // 4. info.jnu.edu.cn /init probe recognizes code === 0 with encrypted data + secretValue header.
  const infoContext = {
    once: () => {},
    request: {
      get: async (url) => {
        assert.match(url, /^https:\/\/info\.jnu\.edu\.cn\/init\?_=/);
        return {
          status: () => 200,
          headers: () => ({ secretvalue: '12345678' }),
          json: async () => ({ code: 0, data: 'ENCRYPTED_HEX' })
        };
      }
    }
  };
  const infoPage = {
    isClosed: () => false,
    url: () => 'https://info.jnu.edu.cn/'
  };
  const infoOutcome = await waitForSession(infoContext, infoPage, {
    targetUrl: 'https://info.jnu.edu.cn/',
    timeoutMs: 8000,
    failFastOnLoginForm: true
  });
  assert.equal(infoOutcome, 'authenticated');
});

test('exportSession handles replaceAll vs service-scoped merge and host-only vs leading-dot keys', async () => {
  await withEnv({ JNU_CLI_HOME: HOME }, async () => {
    await saveState({
      browser: 'chrome',
      savedAt: '2026-10-20T00:00:00.000Z',
      cookies: [
        { name: 'CASTGC', value: 'TGT-old', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
        { name: 'JSESSIONID', value: 'stale-jwxt', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 },
        { name: 'JSESSIONID', value: 'keep-ehall', domain: 'ehall.jnu.edu.cn', path: '/', expires: -1 },
        { name: 'sid', value: 'host-jnu', domain: 'jnu.edu.cn', path: '/', expires: -1 },
        { name: 'sid', value: 'dot-jnu', domain: '.jnu.edu.cn', path: '/', expires: -1 }
      ],
      jwxk: { token: 'stale-tok', studentCode: '2026000001' }
    });

    // 1. replaceAll: true (plain auth login) keeps ONLY AUTH_HOST_PATTERN cookies and .jnu.edu.cn CAS cookies,
    // dropping stale service cookies, stale jwxk metadata, and unrelated persistent UI cookies (EMAP_LANG/THEME/amp.locale).
    const replaced = await exportSession(
      {
        storageState: async () => ({
          cookies: [
            { name: 'CASTGC', value: 'TGT-fresh', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
            { name: 'PHPSESSID', value: 'a4-sess', domain: 'auth4.jnu.edu.cn', path: '/', expires: -1 },
            { name: 'iPlanetDirectoryPro', value: 'idp-tok', domain: '.jnu.edu.cn', path: '/', expires: -1 },
            { name: 'EMAP_LANG', value: 'zh', domain: 'jw.jnu.edu.cn', path: '/', expires: Math.floor(Date.now() / 1000) + 86400 },
            { name: 'THEME', value: 'cherry', domain: 'jw.jnu.edu.cn', path: '/', expires: Math.floor(Date.now() / 1000) + 86400 },
            { name: 'amp.locale', value: 'zh', domain: '.jnu.edu.cn', path: '/', expires: Math.floor(Date.now() / 1000) + 86400 },
            { name: 'other', value: 'x', domain: 'google.com', path: '/', expires: -1 }
          ]
        })
      },
      'edge',
      { replaceAll: true, persist: false }
    );
    assert.deepEqual(
      replaced.cookies.map((c) => `${c.domain}:${c.name}`).sort(),
      ['.jnu.edu.cn:iPlanetDirectoryPro', 'auth4.jnu.edu.cn:PHPSESSID', 'icas.jnu.edu.cn:CASTGC']
    );
    assert.equal(replaced.state.jwxk, undefined);

    // 2. replaceAll: false replaces only targetHost cookies while keeping other services and both host-only + leading-dot keys.
    const merged = await exportSession(
      {
        storageState: async () => ({
          cookies: [
            { name: 'JSESSIONID', value: 'fresh-jwxt', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }
          ]
        })
      },
      'chrome',
      { service: 'jwxt', targetHost: 'jw.jnu.edu.cn', replaceAll: false, persist: false }
    );
    assert.equal(merged.cookies.find((c) => c.domain === 'jw.jnu.edu.cn')?.value, 'fresh-jwxt');
    assert.equal(merged.cookies.find((c) => c.domain === 'ehall.jnu.edu.cn')?.value, 'keep-ehall');
    assert.equal(merged.cookies.find((c) => c.domain === 'jnu.edu.cn')?.value, 'host-jnu');
    assert.equal(merged.cookies.find((c) => c.domain === '.jnu.edu.cn')?.value, 'dot-jnu');
    assert.deepEqual(merged.state.jwxk, { token: 'stale-tok', studentCode: '2026000001' });

    // 3. replaceAll: false with service === 'jwxk' and no new jwxk clears stale jwxk metadata.
    const jwxkCleared = await exportSession(
      { storageState: async () => ({ cookies: [] }) },
      'chrome',
      { service: 'jwxk', targetHost: 'jwxk.jnu.edu.cn', replaceAll: false, persist: false }
    );
    assert.equal(jwxkCleared.state.jwxk, undefined);
  });
});

test('silentBrowserSso respects mock/disable flags, invalid service, and missing CASTGC without launching browser', async () => {
  await withEnv({ JNU_BACKEND: 'mock' }, async () => {
    const res = await silentBrowserSso({ service: 'fee', state: { cookies: [] } });
    assert.deepEqual(res, { ok: false, reason: 'browser-sso-disabled' });
  });

  await withEnv({ JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: '1' }, async () => {
    const res = await silentBrowserSso({ service: 'fee', state: { cookies: [] } });
    assert.deepEqual(res, { ok: false, reason: 'browser-sso-disabled' });
  });

  await withEnv({ JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: undefined }, async () => {
    // JWXT defaults to CAS-protected EMAP wdkb entry URL instead of guest /new/index.html portal.
    assert.deepEqual(resolveBrowserSsoEntryUrl('jwxt'), {
      ok: true,
      targetUrl: 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
      targetHostname: 'jw.jnu.edu.cn',
      normalizedService: 'jwxt'
    });
    assert.deepEqual(
      resolveBrowserSsoEntryUrl('jwxt', 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do'),
      {
        ok: true,
        targetUrl: 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
        targetHostname: 'jw.jnu.edu.cn',
        normalizedService: 'jwxt'
      }
    );

    const invalid = await silentBrowserSso({ service: 'nonexistent', state: { cookies: [] } });
    assert.deepEqual(invalid, { ok: false, reason: 'invalid-service' });

    // entryUrl override rejects wrong host or http: protocol before checking cookies or launching browser.
    const wrongHost = await silentBrowserSso({
      service: 'jwxt',
      entryUrl: 'https://evil.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
      state: { cookies: [] }
    });
    assert.deepEqual(wrongHost, { ok: false, reason: 'invalid-entry-url' });

    const httpEntry = await silentBrowserSso({
      service: 'jwxt',
      entryUrl: 'http://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do',
      state: { cookies: [] }
    });
    assert.deepEqual(httpEntry, { ok: false, reason: 'invalid-entry-url' });

    // Valid same-host https entryUrl proceeds past URL validation to no-cas-session check.
    const validOverrideNoCas = await silentBrowserSso({
      service: 'jwxt',
      entryUrl: 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
      state: { cookies: [] }
    });
    assert.deepEqual(validOverrideNoCas, { ok: false, reason: 'no-cas-session' });

    const noCas = await silentBrowserSso({
      service: 'fee',
      state: { cookies: [{ name: 'JSESSIONID', value: 'x', domain: 'cw.jnu.edu.cn', path: '/' }] }
    });
    assert.deepEqual(noCas, { ok: false, reason: 'no-cas-session' });

    // JWXT silentBrowserSso fails fast on HTTP 502 from page.goto() without spinning waitForSession.
    let closed502 = false;
    let polled502 = 0;
    const goto502 = await silentBrowserSso({
      service: 'jwxt',
      entryUrl: 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
      timeoutMs: 15000,
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-502', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      persist: false,
      launchProfileImpl: async () => ({
        browser: { id: 'mock' },
        context: {
          clearCookies: async () => {},
          addCookies: async () => {},
          once: () => {},
          close: async () => { closed502 = true; },
          request: {
            get: async () => {
              polled502 += 1;
              return { ok: () => false, status: () => 502 };
            }
          },
          pages: () => [{
            isClosed: () => false,
            url: () => 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do;jsessionid=SECRET?ticket=ST-1',
            goto: async () => ({ status: () => 502 })
          }]
        }
      })
    });
    assert.deepEqual(goto502, {
      ok: false,
      reason: 'upstream-error',
      status: 502,
      finalHost: 'jw.jnu.edu.cn',
      finalPath: '/jwapp/sys/xjxxbg/*default/index.do'
    });
    assert.equal(closed502, true);
    assert.equal(polled502, 0);

    // waitForSession for jwxt fails fast with 'upstream-error' after 2 consecutive HTTP 5xx from userDesktopInfo.json.
    let jwxtPollCount = 0;
    const waitDiag = {};
    const jwxt502Outcome = await waitForSession(
      {
        once: () => {},
        request: {
          get: async () => {
            jwxtPollCount += 1;
            return {
              ok: () => false,
              status: () => (jwxtPollCount === 1 ? 200 : 502),
              json: async () => ({ hasLogin: false })
            };
          }
        }
      },
      {
        isClosed: () => false,
        url: () => 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do'
      },
      {
        targetUrl: 'https://jw.jnu.edu.cn/jwapp/sys/xjxxbg/*default/index.do',
        timeoutMs: 10000,
        failFastOnLoginForm: true,
        diagnostics: waitDiag
      }
    );
    assert.equal(jwxt502Outcome, 'upstream-error');
    assert.equal(waitDiag.status, 502);
    assert.equal(jwxtPollCount, 3);
  });
});

// ---------------------------------------------------------------------------
// src/lib/http-session.js
// ---------------------------------------------------------------------------

test('withServiceSession supports isAuthExpiredJson retry, browserSsoImpl fallback, rollback on afterCasExchange failure, and includeMeta', async () => {
  const casCookie = { name: 'CASTGC', value: 'TGT-http', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 };
  const staleCookie = { name: 'JSESSIONID', value: 'stale', domain: 'ehall.jnu.edu.cn', path: '/', expires: -1 };

  // 1. isAuthExpiredJson triggers one-shot CAS retry + includeMeta returns { data, headers, status }.
  let apiCalls = 0;
  const metaResult = await withServiceSession(
    {
      host: 'ehall.jnu.edu.cn',
      entryUrl: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index',
      service: 'ehall',
      paceKey: 'test-ehall',
      paceMs: 0,
      loginHint: 'login',
      state: { cookies: [casCookie, staleCookie] },
      persist: false,
      isAuthExpiredJson: (payload) => payload?.errno === 401,
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        const cookie = String(init.headers?.Cookie ?? '');
        if (u.endsWith('/taskcenter/api/me/apps')) {
          apiCalls += 1;
          if (!cookie.includes('JSESSIONID=fresh-ehall')) {
            return new Response(JSON.stringify({ success: false, errno: 401 }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          return new Response(JSON.stringify({ success: true, errno: 0, entities: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'x-custom-meta': 'meta-val' }
          });
        }
        if (u.startsWith('https://ehall.jnu.edu.cn/taskcenter/workflow/index')) {
          if (u.includes('ticket=ST-ehall')) {
            return new Response('<html>ok</html>', {
              status: 200,
              headers: { 'content-type': 'text/html', 'set-cookie': 'JSESSIONID=fresh-ehall; Path=/; HttpOnly' }
            });
          }
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fehall.jnu.edu.cn%2Ftaskcenter%2Fworkflow%2Findex' }
          });
        }
        if (u.startsWith('https://icas.jnu.edu.cn/cas/login')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://ehall.jnu.edu.cn/taskcenter/workflow/index?ticket=ST-ehall' }
          });
        }
        return new Response('missing', { status: 404 });
      }
    },
    ({ requestJson }) => requestJson('POST', '/taskcenter/api/me/apps', { includeMeta: true })
  );
  assert.equal(apiCalls, 2);
  assert.equal(metaResult.status, 200);
  assert.equal(metaResult.data.errno, 0);
  assert.equal(metaResult.headers.get('x-custom-meta'), 'meta-val');

  // 2. Pure-HTTP CAS fails (no-cas-redirect) -> browserSsoImpl fallback succeeds and updates cookies + jwxk + afterCasExchange(viaBrowser: true).
  const viaBrowserFlags = [];
  const fallbackRes = await withServiceSession(
    {
      host: 'jwxk.jnu.edu.cn',
      entryUrl: 'https://jwxk.jnu.edu.cn/',
      service: 'jwxk',
      paceKey: 'test-jwxk',
      paceMs: 0,
      loginHint: 'login',
      state: { cookies: [casCookie] },
      persist: false,
      afterCasExchange: async ({ viaBrowser }) => {
        viaBrowserFlags.push(viaBrowser);
      },
      fetchImpl: async (url, init = {}) => {
        if (String(url) === 'https://jwxk.jnu.edu.cn/') {
          return new Response('<html>SPA shell</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        assert.match(String(init.headers?.Cookie ?? ''), /WEU=browser-weu/);
        return new Response(JSON.stringify({ code: '1', ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      },
      browserSsoImpl: async ({ service }) => {
        assert.equal(service, 'jwxk');
        return {
          ok: true,
          cookies: [casCookie, { name: 'WEU', value: 'browser-weu', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }],
          jwxk: { token: 'tok-from-browser', studentCode: '2026000001' }
        };
      }
    },
    async ({ requestJson, state }) => {
      assert.equal(state.jwxk.token, 'tok-from-browser');
      return requestJson('GET', '/xsxkapp/api/test');
    }
  );
  assert.equal(fallbackRes.ok, true);
  assert.deepEqual(viaBrowserFlags, [true]);

  // 3. afterCasExchange throws LOGIN_REQUIRED (and no browser SSO fallback) -> jar & state rolled back, NOT persisted!
  await withEnv({ JNU_CLI_HOME: HOME, JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: '1' }, async () => {
    await saveState({ cookies: [casCookie], savedAt: '2026-10-26T00:00:00.000Z' });
    await assert.rejects(
      () => withServiceSession(
        {
          host: 'mynet.jnu.edu.cn',
          entryUrl: 'https://mynet.jnu.edu.cn',
          service: 'mynet',
          paceKey: 'test-mynet-rollback',
          paceMs: 0,
          loginHint: 'login',
          browserSsoImpl: null,
          afterCasExchange: async ({ updateState }) => {
            updateState({ poisoned: true });
            throw new CliError('LOGIN_REQUIRED', 'bootstrap failed');
          },
          fetchImpl: async (url) => {
            const u = String(url);
            if (u === 'https://mynet.jnu.edu.cn/') {
              return new Response(null, {
                status: 302,
                headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fmynet.jnu.edu.cn%2F' }
              });
            }
            if (u.startsWith('https://icas.jnu.edu.cn/')) {
              return new Response(null, {
                status: 302,
                headers: { location: 'https://mynet.jnu.edu.cn/?ticket=ST-mynet' }
              });
            }
            return new Response('<html>mynet</html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'set-cookie': 'JSESSIONID=half-baked; Path=/; HttpOnly'
              }
            });
          }
        },
        async () => {
          assert.fail('fn should not run when afterCasExchange fails');
        }
      ),
      (err) => err.code === 'LOGIN_REQUIRED'
    );

    const persisted = await loadState();
    assert.equal(persisted.poisoned, undefined);
    assert.equal(
      persisted.cookies.some((c) => c.domain === 'mynet.jnu.edu.cn'),
      false,
      'half-bootstrapped host cookies must NOT be persisted when afterCasExchange fails'
    );
  });

  // 4. Pre-flight CAS succeeds and fn throws -> refreshed host cookies ARE persisted inside try/finally.
  await withEnv({ JNU_CLI_HOME: HOME, JNU_BACKEND: undefined, JNU_DISABLE_BROWSER_SSO: '1' }, async () => {
    await saveState({ cookies: [casCookie], savedAt: '2026-10-26T00:00:00.000Z' });
    await assert.rejects(
      () => withServiceSession(
        {
          host: 'www.jnu.edu.cn',
          entryUrl: 'https://www.jnu.edu.cn/tz/list.psp',
          service: 'notice',
          paceKey: 'test-notice-persist',
          paceMs: 0,
          loginHint: 'login',
          browserSsoImpl: null,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u === 'https://www.jnu.edu.cn/tz/list.psp') {
              return new Response(null, {
                status: 302,
                headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
              });
            }
            if (u.startsWith('https://icas.jnu.edu.cn/')) {
              return new Response(null, {
                status: 302,
                headers: { location: 'https://www.jnu.edu.cn/tz/list.psp?ticket=ST-notice' }
              });
            }
            return new Response('<html><div class="xnReportContent"></div></html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'set-cookie': 'JSESSIONID=persisted-notice; Path=/; HttpOnly'
              }
            });
          }
        },
        async () => {
          throw new CliError('UPSTREAM_ERROR', 'simulated downstream error');
        }
      ),
      (err) => err.code === 'UPSTREAM_ERROR'
    );

    const saved = JSON.parse(readFileSync(join(HOME, 'session.json'), 'utf8'));
    assert.equal(saved.cookies.find((c) => c.domain === 'www.jnu.edu.cn')?.value, 'persisted-notice');
  });

  // 5. afterCasExchange throws LOGIN_REQUIRED -> falls back cleanly to browserSsoImpl with clean pre-exchange cookies!
  let browserSawHalfBaked = false;
  const afterFailFallback = await withServiceSession(
    {
      host: 'mynet.jnu.edu.cn',
      entryUrl: 'https://mynet.jnu.edu.cn',
      service: 'mynet',
      paceKey: 'test-mynet-fallback',
      paceMs: 0,
      loginHint: 'login',
      state: { cookies: [casCookie] },
      persist: false,
      afterCasExchange: async ({ viaBrowser }) => {
        if (!viaBrowser) {
          throw new CliError('LOGIN_REQUIRED', 'HTTP shiro bootstrap failed');
        }
      },
      browserSsoImpl: async ({ state }) => {
        browserSawHalfBaked = state.cookies.some((c) => c.value === 'half-baked-2');
        return {
          ok: true,
          cookies: [casCookie, { name: 'JSESSIONID', value: 'browser-mynet', domain: 'mynet.jnu.edu.cn', path: '/' }]
        };
      },
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (u === 'https://mynet.jnu.edu.cn/') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fmynet.jnu.edu.cn%2F' }
          });
        }
        if (u.startsWith('https://icas.jnu.edu.cn/')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://mynet.jnu.edu.cn/?ticket=ST-mynet-2' }
          });
        }
        if (u.includes('ticket=ST-mynet-2')) {
          return new Response('<html>mynet</html>', {
            status: 200,
            headers: { 'content-type': 'text/html', 'set-cookie': 'JSESSIONID=half-baked-2; Path=/' }
          });
        }
        assert.match(String(init.headers?.Cookie ?? ''), /JSESSIONID=browser-mynet/);
        return new Response(JSON.stringify({ code: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    },
    ({ requestJson }) => requestJson('GET', '/app/customer/servicerecord/list')
  );
  assert.equal(browserSawHalfBaked, false);
  assert.equal(afterFailFallback.code, 0);

  // 6. requestHtml detects JS relative /cas redirect via isAuthHtmlPage and retries CAS once.
  let htmlAttempts = 0;
  const htmlResult = await withServiceSession(
    {
      host: 'www.jnu.edu.cn',
      entryUrl: 'https://www.jnu.edu.cn/tz/list.psp',
      service: 'notice',
      paceKey: 'test-html-auth',
      paceMs: 0,
      loginHint: 'login',
      state: { cookies: [casCookie, { name: 'JSESSIONID', value: 'old-n', domain: 'www.jnu.edu.cn', path: '/' }] },
      persist: false,
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        const cookie = String(init.headers?.Cookie ?? '');
        if (u === 'https://www.jnu.edu.cn/tz/list2.psp') {
          htmlAttempts += 1;
          if (!cookie.includes('JSESSIONID=new-n')) {
            return new Response('<html><script>location="/cas"</script></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            });
          }
          return new Response('<html><div class="xnReportContent">ok</div></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' }
          });
        }
        if (u === 'https://www.jnu.edu.cn/tz/list.psp') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fwww.jnu.edu.cn%2Ftz%2Flist.psp' }
          });
        }
        if (u.startsWith('https://icas.jnu.edu.cn/')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://www.jnu.edu.cn/tz/list.psp?ticket=ST-n' }
          });
        }
        return new Response('<html>ok</html>', {
          status: 200,
          headers: { 'content-type': 'text/html', 'set-cookie': 'JSESSIONID=new-n; Path=/; HttpOnly' }
        });
      }
    },
    ({ requestHtml }) => requestHtml('/tz/list2.psp')
  );
  assert.equal(htmlAttempts, 2);
  assert.match(htmlResult.html, /xnReportContent/);

  // 7. When BOTH HTTP CAS exchange and browser SSO fallback fail, LOGIN_REQUIRED details include redacted diagnostics
  // (httpReason, httpStatus, httpTrace, browserFinalHost, browserFinalPath) with ZERO cookies/tokens/query strings.
  await assert.rejects(
    () => withServiceSession(
      {
        host: 'cw.jnu.edu.cn',
        entryUrl: 'https://cw.jnu.edu.cn/fee/PayList.html',
        service: 'fee',
        paceKey: 'test-diag-fail',
        paceMs: 0,
        loginHint: 'login',
        state: { cookies: [casCookie] },
        persist: false,
        fetchImpl: async (url) => {
          const u = String(url);
          if (u === 'https://cw.jnu.edu.cn/fee/PayList.html') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://cw.jnu.edu.cn/fee/error;jsessionid=SECRET-MATRIX-1?ticket=SECRET-TICKET-123' }
            });
          }
          return new Response('err', { status: 500 });
        },
        browserSsoImpl: async () => ({
          ok: false,
          reason: 'timeout',
          finalHost: 'cw.jnu.edu.cn',
          finalPath: '/fee/PayList.html;jsessionid=SECRET-MATRIX-2?token=SECRET-TOK#frag'
        })
      },
      async () => {
        assert.fail('fn should not run when both HTTP CAS and browser SSO fail');
      }
    ),
    (err) => {
      assert.equal(err.code, 'LOGIN_REQUIRED');
      assert.equal(err.details.reason, 'timeout');
      assert.equal(err.details.httpReason, 'unexpected-status-500');
      assert.equal(err.details.httpStatus, 500);
      assert.deepEqual(err.details.httpTrace, ['cw.jnu.edu.cn/fee/PayList.html', 'cw.jnu.edu.cn/fee/error']);
      assert.equal(err.details.browserFinalHost, 'cw.jnu.edu.cn');
      assert.equal(err.details.browserFinalPath, '/fee/PayList.html');
      assert.doesNotMatch(JSON.stringify(err.details), /SECRET-TICKET|SECRET-MATRIX|SECRET-TOK|TGT-http|jsessionid|[?#;]/i);
      return true;
    }
  );
});

test('createJwxkSessionObserver, multi-frame storage, DOM /xsxkapp/ follow, and zero-PII failure diagnostics work cleanly', async () => {
  // 1. Passive createJwxkSessionObserver captures token + studentCode from register.do & student/<xh>.do
  //    without touching storage, redacts observedPaths, and detaches cleanly.
  const listeners = new Map();
  const mockContext = {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    once() {},
    pages: () => [],
    cookies: async () => []
  };

  const observer = createJwxkSessionObserver(mockContext);
  mockContext.emit('response', {
    url: () => 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/student/register.do;jsessionid=S1?number=SECRET_ENC',
    status: () => 200,
    json: async () => ({ code: '1', data: { token: 'obs-tok-1', number: '2026000001' } })
  });
  mockContext.emit('request', {
    url: () => 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/student/2026000001.do?timestamp=123',
    headers: () => ({ Token: 'obs-tok-2' })
  });
  mockContext.emit('request', {
    url: () => 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/elective/batch.do?timestamp=124',
    headers: () => ({})
  });
  mockContext.emit('request', {
    url: () => 'https://jw.jnu.edu.cn/xsxkapp/ignored.do',
    headers: () => ({ token: 'wrong-host' })
  });
  await observer.flush();

  assert.deepEqual(observer.getSession(), { token: 'obs-tok-1', studentCode: '2026000001' });
  assert.deepEqual(observer.getObservedPaths(), [
    '/xsxkapp/sys/xsxkapp/student/register.do',
    '/xsxkapp/sys/xsxkapp/student/<id>.do',
    '/xsxkapp/sys/xsxkapp/elective/batch.do'
  ]);
  assert.equal(observer.getObservedPaths().some((p) => p.includes('2026000001') || p.includes('SECRET') || p.includes('?')), false);

  // waitForSession exits immediately using observer session even when page.url() is '/' and storage is empty.
  const emptyRootPage = {
    isClosed: () => false,
    url: () => 'https://jwxk.jnu.edu.cn/',
    evaluate: async () => ({ token: null, studentCode: null, studentInfo: null, entries: [] })
  };
  const observedOutcome = await waitForSession(mockContext, emptyRootPage, {
    targetUrl: 'https://jwxk.jnu.edu.cn',
    timeoutMs: 5000,
    failFastOnLoginForm: true,
    jwxkObserver: observer
  });
  assert.equal(observedOutcome, 'authenticated');

  const extractedFromObserver = await extractJwxkSession(mockContext, { observed: observer.getSession() });
  assert.equal(extractedFromObserver.token, 'obs-tok-1');
  assert.equal(extractedFromObserver.studentCode, '2026000001');

  observer.detach();
  assert.equal(listeners.get('request').size, 0);
  assert.equal(listeners.get('response').size, 0);

  // 2. Multi-frame & flexible readJwxkStorageFromPage scans child iframes and non-exact storage keys/JSON blobs.
  const multiFramePage = {
    url: () => 'https://jwxk.jnu.edu.cn/',
    frames: () => [
      {
        url: () => 'https://jwxk.jnu.edu.cn/',
        evaluate: async () => ({
          token: null,
          studentCode: null,
          studentInfo: null,
          entries: [['unrelated', '{"code":"1","msg":"ok"}']]
        })
      },
      {
        url: () => 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do',
        evaluate: async () => ({
          token: null,
          studentCode: null,
          studentInfo: null,
          entries: [
            ['xsxk_token', 'iframe-tok-99'],
            ['currentUserInfo', JSON.stringify({ data: { number: '2026999888', campusName: '番禺校区' } })]
          ]
        })
      }
    ]
  };
  const multiFrameMeta = await readJwxkStorageFromPage(multiFramePage);
  assert.deepEqual(multiFrameMeta, { token: 'iframe-tok-99', studentCode: '2026999888' });

  // 3. DOM /xsxkapp/ link follow on root '/' after 3 polls navigates once to the live DOM link and authenticates.
  let currentDomUrl = 'https://jwxk.jnu.edu.cn/';
  const navigatedUrls = [];
  const domContext = {
    once: () => {},
    cookies: async () => [{ name: 'WEU', value: 'jwxk-root-cookie', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 }]
  };
  const domPage = {
    isClosed: () => false,
    url: () => currentDomUrl,
    goto: async (url) => {
      navigatedUrls.push(url);
      currentDomUrl = url;
    },
    evaluate: async (fn) => {
      const fnText = String(fn);
      if (fnText.includes('input[type="password"]')) return false;
      if (fnText.includes('a[href*="/xsxkapp/"]')) return '/xsxkapp/sys/xsxkapp/*default/index.do';
      if (currentDomUrl.includes('/xsxkapp/')) {
        return { token: 'dom-follow-tok', studentCode: '2026111222', studentInfo: null, entries: [] };
      }
      return { token: null, studentCode: null, studentInfo: null, entries: [] };
    }
  };
  const domOutcome = await waitForSession(domContext, domPage, {
    targetUrl: 'https://jwxk.jnu.edu.cn',
    timeoutMs: 10000,
    failFastOnLoginForm: true
  });
  assert.equal(domOutcome, 'authenticated');
  assert.deepEqual(navigatedUrls, ['https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/index.do']);

  // 4. Zero-PII collectJwxkFailureDiagnostics + withServiceSession propagation expose ONLY names & redacted paths (zero values!).
  const diagContext = {
    cookies: async () => [
      { name: 'WEU', value: 'SECRET_COOKIE_VAL', domain: 'jwxk.jnu.edu.cn', path: '/', expires: -1 },
      { name: 'CASTGC', value: 'SECRET_TGT', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }
    ]
  };
  const diagPage = {
    url: () => 'https://jwxk.jnu.edu.cn/',
    evaluate: async () => ['customTokenKey', 'userProfileKey']
  };
  const diag = await collectJwxkFailureDiagnostics(diagContext, diagPage, observer);
  assert.deepEqual(diag, {
    cookieNames: ['WEU'],
    storageKeys: ['customTokenKey', 'userProfileKey'],
    observedPaths: [
      '/xsxkapp/sys/xsxkapp/student/register.do',
      '/xsxkapp/sys/xsxkapp/student/<id>.do',
      '/xsxkapp/sys/xsxkapp/elective/batch.do'
    ]
  });
  assert.doesNotMatch(JSON.stringify(diag), /SECRET_COOKIE_VAL|SECRET_TGT|2026000001|obs-tok/);

  // Verify withServiceSession propagates browserCookieNames, browserStorageKeys, browserObservedPaths safely.
  const casCookie = { name: 'CASTGC', value: 'TGT-jwxk-diag', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 };
  await assert.rejects(
    () => withServiceSession(
      {
        host: 'jwxk.jnu.edu.cn',
        entryUrl: 'https://jwxk.jnu.edu.cn/',
        service: 'jwxk',
        paceKey: 'test-jwxk-diag',
        paceMs: 0,
        loginHint: 'login',
        state: { cookies: [casCookie] },
        persist: false,
        afterCasExchange: async ({ viaBrowser }) => {
          if (!viaBrowser) {
            throw new CliError('LOGIN_REQUIRED', 'bootstrap missing token');
          }
        },
        fetchImpl: async (url) => {
          const u = String(url);
          if (u === 'https://jwxk.jnu.edu.cn/') {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fjwxk.jnu.edu.cn%2F' }
            });
          }
          if (u.startsWith('https://icas.jnu.edu.cn/')) {
            return new Response(null, {
              status: 302,
              headers: { location: 'https://jwxk.jnu.edu.cn/?ticket=ST-jwxk-diag' }
            });
          }
          return new Response('<html>portal</html>', {
            status: 200,
            headers: { 'content-type': 'text/html', 'set-cookie': 'WEU=tmp; Path=/' }
          });
        },
        browserSsoImpl: async () => ({
          ok: false,
          reason: 'timeout',
          finalHost: 'jwxk.jnu.edu.cn',
          finalPath: '/',
          cookieNames: ['WEU', 'JSESSIONID'],
          storageKeys: ['customTokenKey'],
          observedPaths: ['/xsxkapp/sys/xsxkapp/student/2026000001.do?token=SECRET']
        })
      },
      async () => {
        assert.fail('fn should not run when afterCasExchange + browserSsoImpl both fail');
      }
    ),
    (err) => {
      assert.equal(err.code, 'LOGIN_REQUIRED');
      assert.equal(err.details.reason, 'timeout');
      assert.equal(err.details.httpReason, 'after-cas-exchange-failed');
      assert.equal(err.details.browserFinalHost, 'jwxk.jnu.edu.cn');
      assert.equal(err.details.browserFinalPath, '/');
      assert.deepEqual(err.details.browserCookieNames, ['WEU', 'JSESSIONID']);
      assert.deepEqual(err.details.browserStorageKeys, ['customTokenKey']);
      assert.deepEqual(err.details.browserObservedPaths, ['/xsxkapp/sys/xsxkapp/student/<id>.do']);
      assert.doesNotMatch(JSON.stringify(err.details), /2026000001|SECRET|TGT-jwxk-diag/);
      return true;
    }
  );
});
