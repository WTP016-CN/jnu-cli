import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exitCodeFor, toErrorPayload } from '../src/lib/errors.js';
import { JwxtClient } from '../src/lib/jwxt.js';
import { notCaptured } from '../src/lib/not-captured.js';
import { run } from '../src/main.js';
import { captureDomSnapshot, decodeTextBuffer, recordResponse } from '../src/modules/dev.js';
import { creditSummary } from '../src/modules/grade.js';

async function invoke(args, env = {}) {
  const previous = {};
  const merged = {
    JNU_BACKEND: 'mock',
    JNU_CLI_HOME: tempHome,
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

const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-phase2-'));
const harFile = join(tempHome, 'jnu.har');
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

test('notCaptured returns the deterministic JNU capture guard error', () => {
  const error = notCaptured('course', 'Use an authenticated recording.');

  assert.equal(error.code, 'UPSTREAM_NOT_CAPTURED');
  assert.equal(exitCodeFor(error.code), 4);
  assert.match(error.message, /real JNU interface for "course" has not been captured/i);
  assert.match(error.hint, /jnu-cli dev capture/);
  assert.match(error.hint, /jnu-cli dev import-har --file <path>/);
  assert.match(error.hint, /Do not bypass JNU unified authentication or campus-network access controls/);
  assert.match(error.hint, /Use an authenticated recording/);
});

test('uncaptured JWXT modules fail closed before touching fetch in real mode', async () => {
  let networkCalls = 0;
  const client = new JwxtClient({
    state: {
      cookies: [{ name: 'JSESSIONID', value: 'mock', domain: 'jw.jnu.edu.cn', path: '/', expires: -1 }]
    },
    persist: false,
    fetchImpl: async () => {
      networkCalls += 1;
      throw new Error('uncaptured real mode touched fetch');
    }
  });

  for (const operation of [
    () => creditSummary(client)
  ]) {
    await assert.rejects(operation, (error) => {
      const payload = toErrorPayload(error);
      assert.equal(payload.code, 'UPSTREAM_NOT_CAPTURED');
      assert.equal(exitCodeFor(payload.code), 4);
      assert.match(payload.hint, /jnu-cli dev capture/);
      assert.match(payload.hint, /jnu-cli dev import-har --file <path>/);
      return true;
    });
  }
  assert.equal(networkCalls, 0);
});

test('exam commands retain structured fixture-backed output in mock mode', async () => {
  const weeks = await invoke(['exam', 'weeks', '--term', '2026-1'], { JNU_MOCK_FILE: FIXTURE });
  assert.equal(weeks.code, 0);
  assert.equal(weeks.body.ok, true);
  assert.equal(weeks.body.data.count, 1);
  assert.equal(weeks.body.data.examWeeks[0].examWeekId, 'EXAM-2026-1-FINAL');
  assert.equal(weeks.body.data.examWeeks[0].examWeekName, '(本)2026-2027学年 第1学期 期末考试');
  assert.equal(weeks.body.data.examWeeks[0].startDate, '2027-01-11');
  assert.equal(weeks.body.data.examWeeks[0].endDate, '2027-01-19');
  assert.equal(weeks.body.data.examWeeks[0].examCount, 3);

  const exams = await invoke(
    ['exam', 'list', '--term', '2026-1', '--week-id', 'EXAM-2026-1-FINAL', '--raw'],
    { JNU_MOCK_FILE: FIXTURE }
  );
  assert.equal(exams.code, 0);
  assert.equal(exams.body.ok, true);
  assert.equal(exams.body.data.count, 3);
  assert.equal(exams.body.data.exams[0].courseName, '高等数学Ⅰ');
  assert.equal(exams.body.data.exams[0].location, '番禺校区教学楼502室');
  assert.equal(Object.hasOwn(exams.body.data.exams[0], 'XH'), false);
  assert.equal(exams.body.data.raw[0].KCM, '数据结构与算法');

  const invalidType = await invoke(['exam', 'list', '--term', '2026-1', '--type', '不存在类型'], {
    JNU_MOCK_FILE: FIXTURE
  });
  assert.equal(invalidType.code, 2);
  assert.equal(invalidType.body.ok, false);
  assert.equal(invalidType.body.error.code, 'INVALID_ARGUMENT');
});

test('uncaptured real-mode modules fail closed with UPSTREAM_NOT_CAPTURED', async () => {
  const realEnv = { JNU_BACKEND: undefined, JNU_MOCK_FILE: undefined };

  const libraryHoldings = await invoke(['library', 'holdings', '--doc', '001011438'], realEnv);
  assert.equal(libraryHoldings.code, 4);
  assert.equal(libraryHoldings.body.error.code, 'UPSTREAM_NOT_CAPTURED');

  const compCourses = await invoke(['completion', 'courses'], realEnv);
  assert.equal(compCourses.code, 4);
  assert.equal(compCourses.body.error.code, 'UPSTREAM_NOT_CAPTURED');

  for (const args of [
    ['notice', 'list'],
    ['notice', 'view', '--id', '2026/1023/c2619a100001'],
    ['duty', 'list'],
    ['duty', 'view', '--id', '157'],
    ['jwxk', 'rounds'],
    ['jwxk', 'selected'],
    ['jwxk', 'courses'],
    ['jwxk', 'detail', '--class-id', '2627200001'],
    ['ehall', 'services'],
    ['fee', 'unpaid'],
    ['fee', 'paid'],
    ['fee', 'orders'],
    ['mynet', 'status'],
    ['mynet', 'pay'],
    ['mynet', 'pay', '--months', '1', '--quote'],
    ['webvpn', 'status'],
    ['webvpn', 'resources'],
    ['info', 'home'],
    ['info', 'categories'],
    ['info', 'apps'],
    ['info', 'detail', '--id', 'a516b5f1-ac18'],
    ['info', 'nav'],
    ['info', 'news']
  ]) {
    const res = await invoke(args, realEnv);
    assert.equal(res.code, 3, `${args.join(' ')} must require login when logged out in real mode`);
    assert.equal(res.body.error.code, 'LOGIN_REQUIRED');
  }
});

test('dev capture is a structured no-op in mock mode and defaults to JNU JWXT', async () => {
  const result = await invoke(['dev', 'capture']);

  assert.equal(result.code, 0);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.data.backend, 'mock');
  assert.equal(result.body.data.startUrl, 'https://jw.jnu.edu.cn/');
  assert.equal(result.body.data.includeHtml, false);
  assert.equal(result.body.data.written, false);
  assert.equal(result.body.data.count, 0);

  const portalResult = await invoke(['dev', 'capture', '--service', 'notice', '--include-html']);
  assert.equal(portalResult.code, 0);
  assert.equal(portalResult.body.data.startUrl, 'https://www.jnu.edu.cn/tz/list.psp');
  assert.equal(portalResult.body.data.includeHtml, true);

  const autoNotice = await invoke(['dev', 'capture', '--service', 'notice']);
  assert.equal(autoNotice.code, 0);
  assert.equal(autoNotice.body.data.startUrl, 'https://www.jnu.edu.cn/tz/list.psp');
  assert.equal(autoNotice.body.data.includeHtml, true);

  const autoDuty = await invoke(['dev', 'capture', '--service', 'duty']);
  assert.equal(autoDuty.code, 0);
  assert.equal(autoDuty.body.data.startUrl, 'https://webapi4.jnu.edu.cn/jqzb/');
  assert.equal(autoDuty.body.data.includeHtml, true);

  const autoDutyUrl = await invoke(['dev', 'capture', '--url', 'https://webapi4.jnu.edu.cn/jqzb/']);
  assert.equal(autoDutyUrl.code, 0);
  assert.equal(autoDutyUrl.body.data.includeHtml, true);

  const autoPortalUrl = await invoke(['dev', 'capture', '--url', 'https://www.jnu.edu.cn/tz/list.psp']);
  assert.equal(autoPortalUrl.code, 0);
  assert.equal(autoPortalUrl.body.data.includeHtml, true);

  const autoOpacUrl = await invoke(['dev', 'capture', '--url', 'https://libjz.jnu.edu.cn/opac/search']);
  assert.equal(autoOpacUrl.code, 0);
  assert.equal(autoOpacUrl.body.data.includeHtml, true);

  const conflict = await invoke(['dev', 'capture', '--url', 'https://jw.jnu.edu.cn', '--service', 'notice']);
  assert.equal(conflict.code, 2);
  assert.equal(conflict.body.error.code, 'INVALID_ARGUMENT');
});

test('dev import-har extracts only JSON XHR/fetch responses and redacts secrets', async () => {
  const har = {
    log: {
      version: '1.2',
      entries: [
        {
          startedDateTime: '2026-10-26T02:00:00.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'GET',
            url: 'https://jw.jnu.edu.cn/api/courses?term=2026-1&ticket=secret&_t=123',
            headers: [{ name: 'menuid', value: 'course-menu' }]
          },
          response: {
            status: 200,
            headers: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
            content: {
              mimeType: 'application/json',
              text: '{"data":[{"name":"数据库"}]}'
            }
          }
        },
        {
          startedDateTime: '2026-10-26T02:00:01.000Z',
          _resourceType: 'fetch',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/api/status',
            headers: []
          },
          response: {
            status: 200,
            headers: [],
            content: {
              mimeType: 'application/problem+json',
              encoding: 'base64',
              text: Buffer.from('{"status":"ok"}').toString('base64')
            }
          }
        },
        {
          startedDateTime: '2026-10-26T02:00:02.000Z',
          _resourceType: 'document',
          request: { method: 'GET', url: 'https://jw.jnu.edu.cn/', headers: [] },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"ignored":true}' }
          }
        },
        {
          startedDateTime: '2026-10-26T02:00:03.000Z',
          _resourceType: 'xhr',
          request: { method: 'GET', url: 'https://jw.jnu.edu.cn/api/html', headers: [] },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'text/html' }],
            content: { text: '<html></html>' }
          }
        }
      ]
    }
  };
  await writeFile(harFile, JSON.stringify(har), 'utf8');

  const result = await invoke(['dev', 'import-har', '--file', harFile]);

  assert.equal(result.code, 0);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.data.input, harFile);
  assert.equal(result.body.data.count, 2);
  assert.equal(result.body.data.skippedCount, 2);
  assert.match(result.body.data.file, /captures[\\/]capture-\d{8}-\d{6}\.json$/);

  const capture = JSON.parse(readFileSync(result.body.data.file, 'utf8'));
  assert.equal(capture.version, 1);
  assert.equal(capture.source, 'har');
  assert.equal(capture.entries.length, 2);
  assert.equal(capture.entries[0].method, 'GET');
  assert.equal(capture.entries[0].menuid, 'course-menu');
  assert.equal(capture.entries[0].body.data[0].name, '数据库');
  assert.equal(capture.entries[0].bodyTruncated, false);
  assert.doesNotMatch(capture.entries[0].url, /secret/);
  assert.doesNotMatch(capture.entries[0].url, /_t=/);
  assert.match(capture.entries[0].url, /ticket=%3Credacted%3E/);
  assert.deepEqual(capture.entries[1].body, { status: 'ok' });
});

test('dev import-har honors --out and rejects overwriting the input HAR', async () => {
  const outputFile = join(tempHome, 'custom', 'capture.json');
  const custom = await invoke(['dev', 'import-har', '--file', harFile, '--out', outputFile]);

  assert.equal(custom.code, 0);
  assert.equal(custom.body.data.file, outputFile);
  assert.equal(JSON.parse(readFileSync(outputFile, 'utf8')).entries.length, 2);

  const overwrite = await invoke(['dev', 'import-har', '--file', harFile, '--out', harFile]);
  assert.equal(overwrite.code, 2);
  assert.equal(overwrite.body.error.code, 'INVALID_ARGUMENT');
});

test('dev import-har truncates oversized JSON bodies without emitting invalid mock data', async () => {
  const largeHarFile = join(tempHome, 'large.har');
  const largeText = JSON.stringify({ data: 'x'.repeat(2_000_001) });
  writeFileSync(largeHarFile, JSON.stringify({
    log: {
      entries: [{
        startedDateTime: '2026-10-26T03:00:00.000Z',
        _resourceType: 'fetch',
        request: {
          method: 'GET',
          url: 'https://jw.jnu.edu.cn/api/large',
          headers: []
        },
        response: {
          status: 200,
          headers: [{ name: 'content-type', value: 'application/json' }],
          content: { text: largeText }
        }
      }]
    }
  }), 'utf8');

  const result = await invoke(['dev', 'import-har', '--file', largeHarFile]);
  const capture = JSON.parse(readFileSync(result.body.data.file, 'utf8'));

  assert.equal(result.code, 0);
  assert.equal(capture.entries[0].bodyTruncated, true);
  assert.equal(capture.entries[0].body.truncated, true);
  assert.equal(capture.entries[0].body.preview, largeText.slice(0, 1000));
});

test('dev import-har captures sanitized referer, requestContentType, and postData across formats', async () => {
  const metadataHarFile = join(tempHome, 'metadata.har');
  const querySetting = JSON.stringify([
    { name: 'XNXQDM', value: '2026-1', linkOpt: 'and', builder: 'm_value_equal' }
  ]);
  const formBody = new URLSearchParams({
    querySetting,
    code: 'jwxsd_ksxxck',
    password: 'my-secret-password',
    csrfToken: 'csrf-123'
  }).toString() + '&tag=a&tag=b';

  const har = {
    log: {
      version: '1.2',
      entries: [
        {
          startedDateTime: '2026-10-26T04:00:00.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/modules/ksap/cxxsksap.do',
            headers: [
              { name: 'Referer', value: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/*default/index.do?_t=999&ticket=ST-secret#/ksap' },
              { name: 'Content-Type', value: 'application/x-www-form-urlencoded; charset=UTF-8' }
            ],
            postData: {
              mimeType: 'application/x-www-form-urlencoded; charset=UTF-8',
              text: formBody
            }
          },
          response: {
            status: 200,
            headers: [{ name: 'Content-Type', value: 'application/json' }],
            content: { text: '{"code":"0","datas":{"rows":[]}}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:01.000Z',
          _resourceType: 'fetch',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/api/query.do',
            headers: [
              { name: 'content-type', value: 'application/json;charset=UTF-8' }
            ],
            postData: {
              mimeType: 'application/json',
              text: JSON.stringify({
                acadYear: '2026-1',
                code: 'exam',
                nested: { token: 'bearer-xyz', access_token: 'tok-1', keep: true }
              })
            }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"ok":true}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:02.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/params.do',
            headers: [],
            postData: {
              mimeType: 'application/x-www-form-urlencoded',
              params: [
                { name: 'XNXQDM', value: '2026-1' },
                { name: 'secretKey', value: 'top-secret' }
              ]
            }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"ok":true}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:03.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://icas.jnu.edu.cn/authserver/login',
            headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }],
            postData: { text: 'username=20260001&lt=LT-1&execution=e1s1' }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"result":"ok"}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:04.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://auth4.jnu.edu.cn/api/verify',
            headers: [{ name: 'Content-Type', value: 'application/json' }],
            postData: { text: '{"username":"u","pwd":"p"}' }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"result":"ok"}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:05.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/jwapp/sys/upload.do',
            headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=----WebKitFormBoundary' }],
            postData: { text: '------WebKitFormBoundary\r\nContent-Disposition: form-data; name="file"\r\n' }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"uploaded":true}' }
          }
        },
        {
          startedDateTime: '2026-10-26T04:00:06.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://jw.jnu.edu.cn/jwapp/sys/oversized.do',
            headers: [{ name: 'Content-Type', value: 'application/json' }],
            postData: { text: JSON.stringify({ data: 'a'.repeat(100_005) }) }
          },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'application/json' }],
            content: { text: '{"ok":true}' }
          }
        }
      ]
    }
  };
  await writeFile(metadataHarFile, JSON.stringify(har), 'utf8');

  const result = await invoke(['dev', 'import-har', '--file', metadataHarFile]);
  assert.equal(result.code, 0);

  const capture = JSON.parse(readFileSync(result.body.data.file, 'utf8'));
  assert.equal(capture.entries.length, 7);

  const [formEntry, jsonEntry, paramsEntry, icasEntry, auth4Entry, multipartEntry, oversizedEntry] = capture.entries;

  assert.equal(
    formEntry.referer,
    'https://jw.jnu.edu.cn/jwapp/sys/ksap/*default/index.do?ticket=%3Credacted%3E#/ksap'
  );
  assert.equal(formEntry.requestContentType, 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(formEntry.postDataTruncated, false);
  assert.deepEqual(formEntry.postData, {
    querySetting,
    code: 'jwxsd_ksxxck',
    password: '<redacted>',
    csrfToken: '<redacted>',
    tag: ['a', 'b']
  });

  assert.equal(jsonEntry.referer, null);
  assert.equal(jsonEntry.requestContentType, 'application/json;charset=UTF-8');
  assert.equal(jsonEntry.postDataTruncated, false);
  assert.deepEqual(jsonEntry.postData, {
    acadYear: '2026-1',
    code: 'exam',
    nested: { token: '<redacted>', access_token: '<redacted>', keep: true }
  });

  assert.equal(paramsEntry.requestContentType, 'application/x-www-form-urlencoded');
  assert.deepEqual(paramsEntry.postData, {
    XNXQDM: '2026-1',
    secretKey: '<redacted>'
  });

  assert.equal(icasEntry.postData, '<redacted>');
  assert.equal(icasEntry.postDataTruncated, false);
  assert.equal(auth4Entry.postData, '<redacted>');
  assert.equal(auth4Entry.postDataTruncated, false);

  assert.equal(multipartEntry.postData, '<redacted:multipart>');
  assert.equal(multipartEntry.postDataTruncated, false);

  assert.equal(oversizedEntry.postDataTruncated, true);
  assert.equal(oversizedEntry.postData.truncated, true);
  assert.ok(oversizedEntry.postData.length > 100_000);
});

test('recordResponse captures referer, requestContentType, and sanitized postData for dev capture', async () => {
  const mockResponse = ({
    method = 'POST',
    url,
    requestUrl,
    headers = {},
    postData = null,
    responseBody = '{"code":"0"}'
  }) => ({
    url: () => url,
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json; charset=utf-8' }),
    text: async () => responseBody,
    request: () => ({
      method: () => method,
      url: () => requestUrl ?? url,
      resourceType: () => 'xhr',
      headers: () => headers,
      postData: () => postData
    })
  });

  const formEntry = await recordResponse(mockResponse({
    url: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/modules/ksap/cxxsksap.do?_t=123',
    headers: {
      referer: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/*default/index.do?token=secret&_t=1#/ksap',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      menuid: 'ksap'
    },
    postData: 'XNXQDM=2026-1&code=ksap_query&pwd=hidden'
  }));
  assert.equal(formEntry.referer, 'https://jw.jnu.edu.cn/jwapp/sys/ksap/*default/index.do?token=%3Credacted%3E#/ksap');
  assert.equal(formEntry.requestContentType, 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(formEntry.menuid, 'ksap');
  assert.equal(formEntry.postDataTruncated, false);
  assert.deepEqual(formEntry.postData, {
    XNXQDM: '2026-1',
    code: 'ksap_query',
    pwd: '<redacted>'
  });

  const jsonEntry = await recordResponse(mockResponse({
    url: 'https://jw.jnu.edu.cn/jwapp/sys/ksap/api/detail.do',
    headers: { 'content-type': 'application/json' },
    postData: JSON.stringify({ weekId: 'W1', sessionKey: 's-123' })
  }));
  assert.deepEqual(jsonEntry.postData, { weekId: 'W1', sessionKey: '<redacted>' });
  assert.equal(jsonEntry.postDataTruncated, false);

  const authEntry = await recordResponse(mockResponse({
    url: 'https://icas.jnu.edu.cn/authserver/check',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    postData: 'username=20260001&password=secret'
  }));
  assert.equal(authEntry.postData, '<redacted>');
  assert.equal(authEntry.postDataTruncated, false);

  const getEntry = await recordResponse(mockResponse({
    method: 'GET',
    url: 'https://jw.jnu.edu.cn/jsonp/userDesktopInfo.json?type=',
    headers: { referer: 'https://jw.jnu.edu.cn/new/index.html' },
    postData: null
  }));
  assert.equal(getEntry.referer, 'https://jw.jnu.edu.cn/new/index.html');
  assert.equal(getEntry.requestContentType, null);
  assert.equal(getEntry.postData, null);
  assert.equal(getEntry.postDataTruncated, false);
});

test('dev capture and dev import-har support opt-in --include-html for non-auth JNU HTML pages only', async () => {
  const makeHtmlResponse = ({ url, status = 200, html }) => ({
    url: () => url,
    status: () => status,
    headers: () => ({ 'content-type': 'text/html; charset=utf-8' }),
    text: async () => html,
    request: () => ({
      method: () => 'GET',
      url: () => url,
      resourceType: () => 'document',
      headers: () => ({}),
      postData: () => null
    })
  });

  const portalRes = makeHtmlResponse({
    url: 'https://www.jnu.edu.cn/tz/list.psp?token=secret',
    html: '<html><input type="hidden" name="csrftoken" value="secret-csrf"><ul><li>通知</li></ul></html>'
  });
  assert.equal(await recordResponse(portalRes), null);

  const capturedPortal = await recordResponse(portalRes, { includeHtml: true });
  assert.equal(capturedPortal.resourceType, 'document');
  assert.equal(capturedPortal.url, 'https://www.jnu.edu.cn/tz/list.psp?token=%3Credacted%3E');
  assert.match(capturedPortal.body, /value="<redacted>"/);
  assert.match(capturedPortal.body, /<ul><li>通知<\/li><\/ul>/);

  const authHtml = await recordResponse(
    makeHtmlResponse({ url: 'https://icas.jnu.edu.cn/cas/login', html: '<form></form>' }),
    { includeHtml: true }
  );
  assert.equal(authHtml, null);

  const externalHtml = await recordResponse(
    makeHtmlResponse({ url: 'https://evil.example.com/page', html: '<html>bad</html>' }),
    { includeHtml: true }
  );
  assert.equal(externalHtml, null);

  const htmlHar = {
    log: {
      version: '1.2',
      entries: [
        {
          startedDateTime: '2026-10-26T02:00:00.000Z',
          _resourceType: 'document',
          request: { method: 'GET', url: 'https://www.jnu.edu.cn/2017sjgdwzbhz/list.psp', headers: [] },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
            content: { text: '<table><tr><td>值班表</td></tr></table>' }
          }
        },
        {
          startedDateTime: '2026-10-26T02:00:01.000Z',
          _resourceType: 'document',
          request: { method: 'GET', url: 'https://icas.jnu.edu.cn/cas/login', headers: [] },
          response: {
            status: 200,
            headers: [{ name: 'content-type', value: 'text/html' }],
            content: { text: '<form>login</form>' }
          }
        }
      ]
    }
  };
  const htmlHarPath = join(tempHome, 'portal.har');
  const defaultOut = join(tempHome, 'portal-default.json');
  const htmlOut = join(tempHome, 'portal-html.json');
  writeFileSync(htmlHarPath, JSON.stringify(htmlHar), 'utf8');

  const withoutFlag = await invoke(['dev', 'import-har', '--file', htmlHarPath, '--out', defaultOut]);
  assert.equal(withoutFlag.code, 0);
  assert.equal(withoutFlag.body.data.count, 0);

  const withFlag = await invoke(['dev', 'import-har', '--file', htmlHarPath, '--out', htmlOut, '--include-html']);
  assert.equal(withFlag.code, 0);
  assert.equal(withFlag.body.data.includeHtml, true);
  assert.equal(withFlag.body.data.count, 1);
  const saved = JSON.parse(readFileSync(htmlOut, 'utf8'));
  assert.equal(saved.includeHtml, true);
  assert.equal(saved.entries[0].url, 'https://www.jnu.edu.cn/2017sjgdwzbhz/list.psp');
});

test('dev capture handles 304 cached HTML, allHeaders fallback, GBK decoding, and DOM snapshot fallback', async () => {
  const gbkBytes = Buffer.from([0x3c, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e, 0xcd, 0xa8, 0xd6, 0xaa, 0x3c, 0x2f, 0x74, 0x69, 0x74, 0x6c, 0x65, 0x3e]);
  assert.equal(decodeTextBuffer(gbkBytes, 'text/html; charset=gb2312'), '<title>通知</title>');
  const metaGbkBytes = Buffer.concat([
    Buffer.from('<meta charset="gbk">', 'latin1'),
    gbkBytes
  ]);
  assert.equal(decodeTextBuffer(metaGbkBytes, 'text/html'), '<meta charset="gbk"><title>通知</title>');

  const cached304 = await recordResponse({
    url: () => 'https://www.jnu.edu.cn/tz/list.psp',
    status: () => 304,
    headers: () => ({}),
    allHeaders: async () => ({ 'content-type': 'text/html; charset=gbk' }),
    body: async () => gbkBytes,
    request: () => ({
      method: () => 'GET',
      url: () => 'https://www.jnu.edu.cn/tz/list.psp',
      resourceType: () => 'document',
      headers: () => ({}),
      postData: () => null
    })
  }, { includeHtml: true });
  assert.equal(cached304.status, 304);
  assert.equal(cached304.redirectLocation, undefined);
  assert.equal(cached304.body, '<title>通知</title>');

  const redirectViaAllHeaders = await recordResponse({
    url: () => 'https://www.jnu.edu.cn/tz/list.psp',
    status: () => 302,
    headers: () => ({}),
    allHeaders: async () => ({ location: 'https://icas.jnu.edu.cn/cas/login?ticket=ST-secret' }),
    request: () => ({
      method: () => 'GET',
      url: () => 'https://www.jnu.edu.cn/tz/list.psp',
      resourceType: () => 'document',
      headers: () => ({}),
      postData: () => null
    })
  }, { includeHtml: true });
  assert.equal(redirectViaAllHeaders.status, 302);
  assert.equal(redirectViaAllHeaders.redirectLocation, 'https://icas.jnu.edu.cn/cas/login?ticket=%3Credacted%3E');

  const xmlXhr = await recordResponse({
    url: () => 'https://www.jnu.edu.cn/_wp/notices.xml',
    status: () => 200,
    headers: () => ({ 'content-type': 'application/xml; charset=utf-8' }),
    text: async () => '<items><item>校内通知</item></items>',
    request: () => ({
      method: () => 'GET',
      url: () => 'https://www.jnu.edu.cn/_wp/notices.xml',
      resourceType: () => 'xhr',
      headers: () => ({}),
      postData: () => null
    })
  }, { includeHtml: true });
  assert.equal(xmlXhr.body, '<items><item>校内通知</item></items>');

  const mockPage = ({ url, html, closed = false }) => ({
    isClosed: () => closed,
    url: () => url,
    content: async () => html
  });

  const snap = await captureDomSnapshot(
    mockPage({
      url: 'https://www.jnu.edu.cn/tz/list.psp?token=secret',
      html: '<html><input type="hidden" name="csrf" value="tok"><ul><li>测试通知</li></ul></html>'
    }),
    [{ resourceType: 'document', url: 'https://www.jnu.edu.cn/tz/list.psp?token=%3Credacted%3E', body: null, bodyUnavailable: true }]
  );
  assert.equal(snap.domSnapshot, true);
  assert.equal(snap.url, 'https://www.jnu.edu.cn/tz/list.psp?token=%3Credacted%3E');
  assert.match(snap.body, /value="<redacted>"/);
  assert.match(snap.body, /测试通知/);

  const skippedDuplicate = await captureDomSnapshot(
    mockPage({ url: 'https://www.jnu.edu.cn/tz/list.psp', html: '<html>ok</html>' }),
    [{ resourceType: 'document', url: 'https://www.jnu.edu.cn/tz/list.psp', body: '<html>raw</html>' }]
  );
  assert.equal(skippedDuplicate, null);

  assert.equal(
    await captureDomSnapshot(mockPage({ url: 'https://icas.jnu.edu.cn/cas/login', html: '<form/>' }), []),
    null
  );
  assert.equal(
    await captureDomSnapshot(mockPage({ url: 'https://evil.example.com/', html: '<html/>' }), []),
    null
  );
});

test('silab login/status use JNU naming and an isolated mock/real cookie state', async () => {
  const initial = await invoke(['silab', 'status']);
  assert.equal(initial.code, 0);
  assert.equal(initial.body.data.status, 'empty');
  assert.equal(initial.body.data.hasCookies, false);

  const login = await invoke(['silab', 'login']);
  assert.equal(login.code, 0);
  assert.equal(login.body.data.saved, true);
  assert.equal(login.body.data.entryUrl, 'https://silab.jnu.edu.cn');
  assert.equal(login.body.data.backend, 'mock');
  assert.equal(login.body.data.statePath, join(tempHome, 'silab-session.json'));
  assert.equal(login.body.data.cookieCount, 1);

  await mkdir(tempHome, { recursive: true });
  await writeFile(
    join(tempHome, 'silab-session.json'),
    JSON.stringify({
      version: 1,
      savedAt: '2026-10-26T00:00:00.000Z',
      browser: 'mock',
      cookies: [{ name: 'JSESSIONID', value: 'redacted', domain: 'silab.jnu.edu.cn', path: '/' }]
    }),
    'utf8'
  );
  const mockSaved = await invoke(['silab', 'status']);
  assert.equal(mockSaved.code, 0);
  assert.equal(mockSaved.body.data.status, 'saved');
  assert.equal(mockSaved.body.data.hasCookies, true);
  assert.equal(mockSaved.body.data.cookieCount, 1);

  rmSync(join(tempHome, 'silab-session.json'), { force: true });
  const realEmpty = await invoke(['silab', 'status'], { JNU_BACKEND: undefined });
  assert.equal(realEmpty.code, 0);
  assert.equal(realEmpty.body.data.status, 'empty');
  assert.equal(realEmpty.body.data.statePath, join(tempHome, 'silab-session.json'));

  await writeFile(
    join(tempHome, 'silab-session.json'),
    JSON.stringify({
      version: 1,
      savedAt: '2026-10-26T00:00:00.000Z',
      browser: 'chrome',
      cookies: [{ name: 'JSESSIONID', value: 'redacted', domain: 'silab.jnu.edu.cn', path: '/' }]
    }),
    'utf8'
  );

  const realSaved = await invoke(['silab', 'status'], { JNU_BACKEND: undefined });
  assert.equal(realSaved.code, 0);
  assert.equal(realSaved.body.data.status, 'saved');
  assert.equal(realSaved.body.data.cookieCount, 1);
  assert.equal(realSaved.body.data.savedAt, '2026-10-26T00:00:00.000Z');
});

test('silab status and doctor recognize unified session.json CASTGC, auth login --service silab cookies, and filter expired cookies', async () => {
  const silabHome = mkdtempSync(join(tmpdir(), 'jnu-cli-silab-unified-'));
  const env = { JNU_CLI_HOME: silabHome, JNU_BACKEND: undefined };
  try {
    // 1. Plain `auth login` saved CASTGC in session.json (no silab-session.json).
    await writeFile(
      join(silabHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-12-24T00:00:00.000Z',
        browser: 'chrome',
        cookies: [{ name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      }),
      'utf8'
    );
    const casOnly = await invoke(['silab', 'status'], env);
    assert.equal(casOnly.code, 0);
    assert.equal(casOnly.body.data.status, 'icas-session-saved');
    assert.equal(casOnly.body.data.casSession, true);
    assert.equal(casOnly.body.data.hasCookies, false);

    const docCas = await invoke(['doctor', '--offline'], env);
    assert.equal(docCas.code, 0);
    assert.equal(docCas.body.data.checks.session.ok, true);
    assert.equal(docCas.body.data.checks.session.casSession, true);
    assert.equal(docCas.body.data.checks.session.validCookieCount, 1);

    // 2. `auth login --service silab` saved exact-host silab.jnu.edu.cn cookie + CASTGC in session.json.
    await writeFile(
      join(silabHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-12-24T01:00:00.000Z',
        browser: 'chrome',
        cookies: [
          { name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
          { name: 'JSESSIONID', value: 'silab-ok', domain: 'silab.jnu.edu.cn', path: '/', expires: -1 }
        ]
      }),
      'utf8'
    );
    const unifiedSilab = await invoke(['silab', 'status'], env);
    assert.equal(unifiedSilab.code, 0);
    assert.equal(unifiedSilab.body.data.status, 'saved');
    assert.equal(unifiedSilab.body.data.hasCookies, true);
    assert.equal(unifiedSilab.body.data.cookieCount, 1);
    assert.equal(unifiedSilab.body.data.casSession, true);
    assert.equal(unifiedSilab.body.data.statePath, join(silabHome, 'session.json'));

    // 3. Expired silab cookies + non-CAS wildcard .jnu.edu.cn cookies are filtered out.
    await writeFile(
      join(silabHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-01-01T00:00:00.000Z',
        browser: 'chrome',
        cookies: [
          { name: 'CASTGC', value: 'TGT-expired', domain: 'icas.jnu.edu.cn', path: '/cas', expires: 1 },
          { name: 'JSESSIONID', value: 'silab-expired', domain: 'silab.jnu.edu.cn', path: '/', expires: 1 },
          { name: 'MOD_AMP_AUTH', value: 'jwxt-wildcard', domain: '.jnu.edu.cn', path: '/', expires: -1 }
        ]
      }),
      'utf8'
    );
    await writeFile(
      join(silabHome, 'silab-session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-01-01T00:00:00.000Z',
        browser: 'chrome',
        cookies: [{ name: 'JSESSIONID', value: 'legacy-expired', domain: 'silab.jnu.edu.cn', path: '/', expires: 1 }]
      }),
      'utf8'
    );
    const expiredSilab = await invoke(['silab', 'status'], env);
    assert.equal(expiredSilab.code, 0);
    assert.equal(expiredSilab.body.data.status, 'empty');
    assert.equal(expiredSilab.body.data.hasCookies, false);
    assert.equal(expiredSilab.body.data.cookieCount, 0);
    assert.equal(expiredSilab.body.data.casSession, false);

    // Doctor with only expired cookies in session.json reports ok: false, casSession: false.
    await writeFile(
      join(silabHome, 'session.json'),
      JSON.stringify({
        version: 1,
        cookies: [{ name: 'CASTGC', value: 'TGT-expired', domain: 'icas.jnu.edu.cn', path: '/cas', expires: 1 }]
      }),
      'utf8'
    );
    const docExpired = await invoke(['doctor', '--offline'], env);
    assert.equal(docExpired.code, 0);
    assert.equal(docExpired.body.data.checks.session.ok, false);
    assert.equal(docExpired.body.data.checks.session.casSession, false);
    assert.equal(docExpired.body.data.checks.session.validCookieCount, 0);
  } finally {
    rmSync(silabHome, { recursive: true, force: true });
  }
});

test('silab status and doctor recognize unified session.json CASTGC, silab cookies, and filter expired cookies', async () => {
  const isoHome = mkdtempSync(join(tmpdir(), 'jnu-cli-silab-unified-'));
  try {
    const realEnv = { JNU_BACKEND: undefined, JNU_CLI_HOME: isoHome };

    // 1. Plain `auth login` saved CASTGC in session.json -> silab status reports icas-session-saved; doctor reports casSession: true.
    await writeFile(
      join(isoHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-12-24T00:00:00.000Z',
        browser: 'chrome',
        cookies: [
          { name: 'CASTGC', value: 'TGT-mock-unified', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }
        ]
      }),
      'utf8'
    );

    const casOnlySilab = await invoke(['silab', 'status'], realEnv);
    assert.equal(casOnlySilab.code, 0);
    assert.equal(casOnlySilab.body.data.status, 'icas-session-saved');
    assert.equal(casOnlySilab.body.data.hasCookies, false);
    assert.equal(casOnlySilab.body.data.casSession, true);
    assert.equal(casOnlySilab.body.data.statePath, join(isoHome, 'session.json'));

    const docCas = await invoke(['doctor', '--offline'], realEnv);
    assert.equal(docCas.code, 0);
    assert.equal(docCas.body.data.checks.session.ok, true);
    assert.equal(docCas.body.data.checks.session.casSession, true);
    assert.equal(docCas.body.data.checks.session.validCookieCount, 1);

    // 2. `auth login --service silab` saved exact-host silab.jnu.edu.cn cookies in session.json -> silab status reports saved.
    await writeFile(
      join(isoHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-12-24T01:00:00.000Z',
        browser: 'chrome',
        cookies: [
          { name: 'CASTGC', value: 'TGT-mock-unified', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
          { name: 'JSESSIONID', value: 'silab-sess', domain: 'silab.jnu.edu.cn', path: '/', expires: -1 }
        ]
      }),
      'utf8'
    );

    const serviceSilab = await invoke(['silab', 'status'], realEnv);
    assert.equal(serviceSilab.code, 0);
    assert.equal(serviceSilab.body.data.status, 'saved');
    assert.equal(serviceSilab.body.data.hasCookies, true);
    assert.equal(serviceSilab.body.data.cookieCount, 1);
    assert.equal(serviceSilab.body.data.casSession, true);
    assert.equal(serviceSilab.body.data.statePath, join(isoHome, 'session.json'));

    // 3. Expired cookies and unrelated wildcard .jnu.edu.cn cookies are filtered out.
    await writeFile(
      join(isoHome, 'session.json'),
      JSON.stringify({
        version: 1,
        savedAt: '2026-01-01T00:00:00.000Z',
        cookies: [
          { name: 'CASTGC', value: 'TGT-expired', domain: 'icas.jnu.edu.cn', path: '/cas', expires: 1 },
          { name: 'JSESSIONID', value: 'silab-expired', domain: 'silab.jnu.edu.cn', path: '/', expires: 1 },
          { name: 'amp.locale', value: 'zh', domain: '.jnu.edu.cn', path: '/', expires: -1 }
        ]
      }),
      'utf8'
    );

    const expiredSilab = await invoke(['silab', 'status'], realEnv);
    assert.equal(expiredSilab.code, 0);
    assert.equal(expiredSilab.body.data.status, 'empty');
    assert.equal(expiredSilab.body.data.hasCookies, false);
    assert.equal(expiredSilab.body.data.cookieCount, 0);
    assert.equal(expiredSilab.body.data.casSession, false);

    const docNoCas = await invoke(['doctor', '--offline'], realEnv);
    assert.equal(docNoCas.code, 0);
    assert.equal(docNoCas.body.data.checks.session.casSession, false);
    assert.equal(docNoCas.body.data.checks.session.validCookieCount, 1);

    // 4. All expired cookies -> doctor reports session.ok: false.
    await writeFile(
      join(isoHome, 'session.json'),
      JSON.stringify({
        version: 1,
        cookies: [
          { name: 'CASTGC', value: 'TGT-expired', domain: 'icas.jnu.edu.cn', path: '/cas', expires: 1 }
        ]
      }),
      'utf8'
    );
    const docExpired = await invoke(['doctor', '--offline'], realEnv);
    assert.equal(docExpired.code, 0);
    assert.equal(docExpired.body.data.checks.session.ok, false);
    assert.equal(docExpired.body.data.checks.session.validCookieCount, 0);
  } finally {
    rmSync(isoHome, { recursive: true, force: true });
  }
});
