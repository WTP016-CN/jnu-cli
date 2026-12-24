import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

import { hasCasSession } from '../lib/cas.js';
import { JWXT_STATUS_PATH, JWXT_USER_INFO_PATH } from '../lib/jwxt.js';
import { cliHome, statePath } from '../lib/paths.js';
import { loadState } from '../lib/state.js';

const require = createRequire(import.meta.url);

export async function doctor({ offline = false } = {}) {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const checks = {
    node: { ok: nodeMajor >= 20, version: process.versions.node, required: '>=20' },
    playwright: checkPlaywright(),
    session: await checkSession(),
    home: cliHome()
  };
  if (!offline && process.env.JNU_BACKEND !== 'mock') {
    checks.network = await checkNetwork();
  }
  const ready = checks.node.ok && checks.playwright.ok && (checks.network?.ok ?? true);
  const next = [];
  if (!checks.playwright.ok) next.push('Reinstall jnu-cli so the playwright dependency is available.');
  if (checks.network && !checks.network.ok) next.push('Check your network connection (campus network access may be required), then rerun `jnu-cli doctor`.');
  if (!checks.session.ok) {
    next.push('Run `jnu-cli auth login`.');
  } else if (!checks.session.casSession) {
    next.push('No unified ICAS (CASTGC) cookie was found in session.json; run `jnu-cli auth login` for automatic single-login SSO across campus services.');
  }
  return { ready, checks, next };
}

async function checkSession() {
  const path = statePath();
  const exists = existsSync(path);
  if (!exists) {
    return {
      ok: false,
      exists: false,
      casSession: false,
      validCookieCount: 0,
      path
    };
  }
  const state = await loadState();
  const nowSeconds = Date.now() / 1000;
  const validCookies = (state?.cookies ?? []).filter(
    (cookie) =>
      cookie
      && typeof cookie.name === 'string'
      && typeof cookie.domain === 'string'
      && String(cookie.value ?? '').trim().length > 0
      && !(typeof cookie.expires === 'number' && cookie.expires >= 0 && cookie.expires <= nowSeconds)
  );
  const casSession = hasCasSession(validCookies);
  return {
    ok: casSession || validCookies.length > 0,
    exists: true,
    casSession,
    validCookieCount: validCookies.length,
    ...(state?.savedAt ? { savedAt: state.savedAt } : {}),
    path
  };
}

function checkPlaywright() {
  try {
    const pkg = require('playwright/package.json');
    let bundledChromium = false;
    try {
      bundledChromium = existsSync(require('playwright').chromium.executablePath());
    } catch {
      bundledChromium = false;
    }
    return { ok: true, version: pkg.version, bundledChromium };
  } catch {
    return { ok: false };
  }
}

async function checkNetwork() {
  const started = Date.now();
  try {
    const response = await fetch(`https://jw.jnu.edu.cn${JWXT_USER_INFO_PATH}?type=&_t=${Date.now()}`, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://jw.jnu.edu.cn/new/index.html',
        'X-Requested-With': 'XMLHttpRequest'
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    });
    const chain = [JWXT_STATUS_PATH, JWXT_USER_INFO_PATH];
    return {
      ok: response.status < 500,
      status: response.status,
      endpoint: JWXT_USER_INFO_PATH,
      verifiedEndpoints: chain,
      latencyMs: Date.now() - started
    };
  } catch (error) {
    return { ok: false, error: String(error?.cause?.code ?? error?.message ?? error) };
  }
}
