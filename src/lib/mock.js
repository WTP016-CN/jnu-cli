import { readFile } from 'node:fs/promises';

import { CliError } from './errors.js';

export function isMockMode() {
  return process.env.JNU_BACKEND === 'mock';
}

export async function readMockRoute(routeKey, { loginHint } = {}) {
  if (process.env.JNU_MOCK_LOGGED_OUT === '1') {
    throw new CliError('LOGIN_REQUIRED', 'Mock unified-auth session is logged out.', {
      ...(loginHint ? { hint: loginHint } : {})
    });
  }
  const file = process.env.JNU_MOCK_FILE;
  const table = file ? JSON.parse(await readFile(file, 'utf8')) : {};
  const entry = table?.[routeKey];
  if (entry === undefined) {
    throw new CliError('UPSTREAM_ERROR', `No mock fixture for ${routeKey}`);
  }
  return entry;
}
