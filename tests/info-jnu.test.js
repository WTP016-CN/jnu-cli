import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exitCodeFor } from '../src/lib/errors.js';
import { run } from '../src/main.js';
import {
  INFO_ENTRY_URL,
  INFO_ORIGIN,
  getInfoDetail,
  getInfoHome,
  listInfoApps,
  listInfoCategories,
  listInfoNav,
  listInfoNews,
  unwrapInfoResponse
} from '../src/modules/info.js';
import {
  decryptInfoData,
  encryptInfoData,
  normalizeInfoAppUrl,
  parseInfoApps,
  parseInfoCategories,
  parseInfoDetail,
  parseInfoHome,
  parseInfoNav,
  parseInfoNews,
  sanitizeInfoRaw
} from '../src/parsers/info-parser.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'jwxt.json');
const tempHome = mkdtempSync(join(tmpdir(), 'jnu-cli-info-'));

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

async function invoke(args, env = {}) {
  const previous = {};
  const merged = {
    JNU_BACKEND: 'mock',
    JNU_MOCK_FILE: FIXTURE,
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

test('DES-ECB (des-ede3-ecb K||K||K) round-trips UTF-8 Chinese JSON with 36-char UUID secretValue and fails closed without leaking secrets', () => {
  const secretValue = '7f3a9c12-4b8e-4d1f-9a2b-6c5d8e0f1a23';
  const payload = {
    '服务类型': [{ cId: 1, cName: '信息系统' }],
    apps: [{ appName: '本科教务系统', visits: 12345, ok: true, empty: null }]
  };

  const encrypted = encryptInfoData(payload, secretValue);
  assert.equal(typeof encrypted, 'string');
  assert.ok(encrypted.length > 0);
  assert.deepEqual(decryptInfoData(encrypted, secretValue), payload);

  // Only first 8 UTF-8 bytes of secretValue affect the key (Java DESKeySpec semantics).
  const samePrefixSecret = '7f3a9c12-ffff-ffff-ffff-ffffffffffff';
  assert.deepEqual(decryptInfoData(encrypted, samePrefixSecret), payload);

  // Plaintext passthrough in unwrapInfoResponse.
  assert.deepEqual(unwrapInfoResponse({ code: 0, msg: 'ok', data: payload }, null), payload);
  assert.equal(unwrapInfoResponse({ code: 0, msg: 'ok', data: null }, null), null);

  // Encrypted unwrap via Headers instance.
  const headers = new Headers({ secretValue });
  assert.deepEqual(unwrapInfoResponse({ code: 0, msg: 'ok', data: encrypted }, headers), payload);

  // Missing secretValue -> UPSTREAM_CHANGED.
  assert.throws(
    () => decryptInfoData(encrypted, ''),
    (err) => err.code === 'UPSTREAM_CHANGED'
  );
  assert.throws(
    () => unwrapInfoResponse({ code: 0, data: encrypted }, new Headers()),
    (err) => err.code === 'UPSTREAM_CHANGED'
  );

  // Wrong key -> UPSTREAM_CHANGED and NEVER leaks secretValue.
  const wrongSecret = 'zzzzzzzz-0000-0000-0000-000000000000';
  assert.throws(
    () => decryptInfoData(encrypted, wrongSecret),
    (err) => {
      assert.equal(err.code, 'UPSTREAM_CHANGED');
      assert.equal(err.message.includes(wrongSecret), false);
      return true;
    }
  );

  // Malformed base64 / invalid block length -> UPSTREAM_CHANGED.
  assert.throws(() => decryptInfoData('not-valid-base64!!!', secretValue), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => decryptInfoData(Buffer.from('12345').toString('base64'), secretValue), {
    code: 'UPSTREAM_CHANGED'
  });

  // Non-JSON decrypted bytes -> UPSTREAM_CHANGED.
  const key8 = Buffer.alloc(8);
  Buffer.from(secretValue, 'utf8').copy(key8, 0, 0, 8);
  const cipher = crypto.createCipheriv('des-ede3-ecb', Buffer.concat([key8, key8, key8]), null);
  const nonJsonCipher = Buffer.concat([cipher.update('not-valid-json{{{', 'utf8'), cipher.final()]).toString('base64');
  assert.throws(() => decryptInfoData(nonJsonCipher, secretValue), { code: 'UPSTREAM_CHANGED' });
});

test('info-parser parses home, categories, apps, detail, nav, and news while enforcing strict PII omission and sanitization', () => {
  // 1. parseInfoHome
  const homeRaw = {
    user: {
      userId: '2026000001',
      userName: '示例同学',
      userTag: '学生',
      userDep: '信息科学技术学院',
      mobile: '13800000000',
      email: 'student@example.invalid',
      avatar: 'data:image/png;base64,' + 'A'.repeat(200),
      position: '本科生',
      offName: '番禺校区',
      cas: true,
      admin: false
    },
    most: [{ id: '1', appName: ' 本科教务系统\t', shortName: '教务 ', appCode: 'a516b5f1-ac18', appIcon: 'jw.png', sort: 1, recommend: 1, averageScore: 4.9 }],
    recent: [{ id: '2', appName: '财务系统', shortName: '财务', appCode: 'a2f6ced3-b37a', appIcon: '/file/show/cw.png', sort: 2, recommend: 0 }],
    ad: [{ imgPath: '/file/show/ad1.png', adUrl: '/details/a516b5f1-ac18' }],
    total: 99999,
    today: 123
  };
  const home = parseInfoHome(homeRaw);
  assert.equal(home.roleTag, '学生');
  assert.equal(home.isCas, true);
  assert.equal(home.isAdmin, false);
  assert.deepEqual(home.stats, { totalVisits: 99999, todayVisits: 123 });
  assert.equal(home.most[0].appName, '本科教务系统');
  assert.equal(home.most[0].portalUrl, 'https://info.jnu.edu.cn/app/a516b5f1-ac18');
  assert.equal(home.most[0].detailUrl, 'https://info.jnu.edu.cn/details/a516b5f1-ac18');
  assert.equal(home.most[0].appIcon, 'https://info.jnu.edu.cn/file/show/jw.png');
  assert.equal(home.recent[0].appIcon, 'https://info.jnu.edu.cn/file/show/cw.png');
  assert.equal(home.banners[0].url, 'https://info.jnu.edu.cn/details/a516b5f1-ac18');
  const homeJson = JSON.stringify(home);
  for (const leak of ['2026000001', '示例同学', '13800000000', 'student@example.invalid', '番禺校区', '信息科学技术学院']) {
    assert.equal(homeJson.includes(leak), false, `parseInfoHome must not leak ${leak}`);
  }
  assert.throws(() => parseInfoHome({}), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parseInfoHome('bad'), { code: 'UPSTREAM_CHANGED' });

  // 2. parseInfoCategories (cName + cname + untisName typo + section/search filters)
  const categoriesRaw = {
    '服务类型': [
      { cId: 1, cName: '信息系统', fatherId: 0, sort: 1, subCategories: [] },
      { cId: 2, cname: '数字资源', fatherId: 0, sort: 2, subCategories: [] }
    ],
    '服务主题': [
      {
        cId: 10,
        cName: '教务/教学',
        fatherId: 0,
        sort: 1,
        subCategories: [{ cId: 101, cname: '选课与课表', fatherId: 10, sort: 1 }]
      }
    ],
    '服务单位': [
      {
        untisName: '机关部处',
        units: [
          {
            id: 'u1',
            unitName: '本科生院',
            officePhone: '020-85220001',
            email: 'jwc@jnu.edu.cn',
            officialWebsite: 'jwc.jnu.edu.cn',
            address: '行政楼201'
          }
        ]
      },
      {
        unitsName: '直属单位',
        units: [
          {
            id: 'u2',
            unitName: '图书馆',
            officePhone: '020-85220003',
            email: 'lib@jnu.edu.cn',
            officialWebsite: 'https://lib.jnu.edu.cn/'
          }
        ]
      }
    ]
  };
  const catsAll = parseInfoCategories(categoriesRaw);
  assert.equal(catsAll.types[0].name, '信息系统');
  assert.equal(catsAll.types[1].name, '数字资源');
  assert.equal(catsAll.topics[0].subCategories[0].name, '选课与课表');
  assert.equal(catsAll.unitGroups[0].name, '机关部处');
  assert.equal(catsAll.unitGroups[0].units[0].website, 'https://jwc.jnu.edu.cn/');
  assert.equal(catsAll.unitGroups[0].units[0].officePhone, '020-85220001');
  assert.equal(catsAll.unitGroups[1].name, '直属单位');
  assert.deepEqual(catsAll.counts, { types: 2, topics: 1, unitGroups: 2, units: 2 });

  const catsSection = parseInfoCategories(categoriesRaw, { section: 'units', search: '图书' });
  assert.equal(catsSection.types.length, 0);
  assert.equal(catsSection.topics.length, 0);
  assert.equal(catsSection.unitGroups.length, 1);
  assert.equal(catsSection.unitGroups[0].units[0].name, '图书馆');

  const catsSubSearch = parseInfoCategories(categoriesRaw, { section: 'topics', search: '课表' });
  assert.equal(catsSubSearch.topics.length, 1);
  assert.equal(catsSubSearch.topics[0].subCategories.length, 1);

  assert.throws(() => parseInfoCategories(categoriesRaw, { section: 'bogus' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => parseInfoCategories({ unrelated: [] }), { code: 'UPSTREAM_CHANGED' });

  // 3. parseInfoApps (sortList stripping/ordering, URL normalization, trimming, PII omission)
  const appsRaw = {
    sortList: ['数字资源', '信息系统'],
    '信息系统': [
      {
        id: '1',
        appCode: 'a516b5f1-ac18',
        appName: '财务与国有资产管理处\t',
        shortName: '财务\t',
        depName: ' 财务处 ',
        appUrl: 'jw.jnu.edu.cn',
        appVisits: 100,
        appScore: 4.8,
        isTop: 1,
        contactInformation: '张老师 13800001111'
      }
    ],
    '数字资源': [
      {
        id: '2',
        appCode: 'ac9fc3d3-6591',
        appName: '中国知网',
        appUrl: '/app/ac9fc3d3-6591'
      }
    ]
  };
  const apps = parseInfoApps(appsRaw);
  assert.equal(apps.groupCount, 2);
  assert.equal(apps.count, 2);
  assert.equal(apps.groups[0].type, '数字资源');
  assert.equal(apps.groups[1].type, '信息系统');
  assert.equal(apps.groups[0].apps[0].appUrl, 'https://info.jnu.edu.cn/app/ac9fc3d3-6591');
  assert.equal(apps.groups[1].apps[0].appName, '财务与国有资产管理处');
  assert.equal(apps.groups[1].apps[0].depName, '财务处');
  assert.equal(apps.groups[1].apps[0].appUrl, 'https://jw.jnu.edu.cn/');
  assert.equal(apps.groups[1].apps[0].portalUrl, 'https://info.jnu.edu.cn/app/a516b5f1-ac18');
  assert.equal(apps.groups[1].apps[0].detailUrl, 'https://info.jnu.edu.cn/details/a516b5f1-ac18');
  assert.equal(Object.hasOwn(apps.groups[1].apps[0], 'contactInformation'), false);
  assert.equal(normalizeInfoAppUrl('javascript:alert(1)'), null);
  assert.throws(() => parseInfoApps({ '信息系统': 'not-array' }), { code: 'UPSTREAM_CHANGED' });
  assert.throws(() => parseInfoApps([]), { code: 'UPSTREAM_CHANGED' });

  // 4. parseInfoDetail
  const detailRaw = {
    id: 'es-1',
    appCode: 'a516b5f1-ac18',
    appName: '本科教务系统 ',
    shortName: '教务系统',
    typeName: '信息系统',
    depName: '本科生院',
    appUrl: '/app/a516b5f1-ac18',
    appIcon: '/file/show/jw.png',
    appVisits: 5000,
    appScore: 4.9,
    isTop: 1,
    topicNames: ['教务/教学'],
    identity: ['学生'],
    appScope: ['番禺校区'],
    serviceTime: '全天',
    serviceIntroduction: '简介',
    serviceContent: '内容',
    serviceProcess: '流程',
    maintainer: '张运维',
    reviewer: '李审核',
    contactInformation: '13800003333',
    userIds: ['2026000001'],
    userScores: [{ userId: '2026000001', score: 5 }],
    qrCode: 'data:image/png;base64,' + 'B'.repeat(200),
    baseItemList: [{ id: 'b1', itemName: '受理条件', itemType: 'text', orderId: 1, textContent: '全日制学生', text: [] }],
    customItemList: [{ id: 'c1', itemName: 'FAQ', itemType: 'list', orderId: 2, text: [{ id: 't1', content1: 'Q1', content2: 'A1', orderId: 1 }] }],
    createTime: '2024-01-01',
    updateTime: '2026-01-01',
    reviewTime: '2026-01-02'
  };
  const detail = parseInfoDetail(detailRaw);
  assert.equal(detail.appName, '本科教务系统');
  assert.equal(detail.appUrl, 'https://info.jnu.edu.cn/app/a516b5f1-ac18');
  assert.equal(detail.guideItems.length, 2);
  assert.equal(detail.guideItems[0].source, 'base');
  assert.equal(detail.guideItems[1].source, 'custom');
  assert.equal(detail.guideItems[1].entries[0].content2, 'A1');
  for (const forbidden of ['maintainer', 'reviewer', 'contactInformation', 'userIds', 'userScores', 'qrCode']) {
    assert.equal(Object.hasOwn(detail, forbidden), false, `parseInfoDetail must omit ${forbidden}`);
  }
  assert.throws(() => parseInfoDetail({}), { code: 'UPSTREAM_CHANGED' });

  // 5. parseInfoNav
  const nav = parseInfoNav([{ id: 'n1', type: 0, title: '首页', url: '/', urlType: 1, sort: 1, activeKey: 'home' }]);
  assert.equal(nav.count, 1);
  assert.equal(nav.items[0].url, 'https://info.jnu.edu.cn/');
  assert.throws(() => parseInfoNav({}), { code: 'UPSTREAM_CHANGED' });

  // 6. parseInfoNews (null -> [], fallback URL columns, limit)
  assert.deepEqual(parseInfoNews(null, { category: 'officialDocument' }), {
    category: 'officialDocument',
    total: 0,
    count: 0,
    items: []
  });
  const news = parseInfoNews(
    [
      { id: '11', title: '有链接', time: '2026-10-23', portalUrl: 'https://www.jnu.edu.cn/custom' },
      { id: '22', title: '无链接', time: '2026-09-05 10:00:00' }
    ],
    { category: 'schoolNotice', limit: 2 }
  );
  assert.equal(news.items[0].url, 'https://www.jnu.edu.cn/custom');
  assert.equal(news.items[1].url, 'https://www.jnu.edu.cn/2026/0905/c2619a22/page.htm');
  assert.equal(
    parseInfoNews([{ id: '33', title: '学术', time: '2026-11-12' }], { category: 'academic' }).items[0].url,
    'https://www.jnu.edu.cn/2026/1112/c2622a33/page.htm'
  );
  assert.equal(
    parseInfoNews([{ id: '44', title: '公文', time: '2026-11-12' }], { category: 'officialDocument' }).items[0].url,
    null
  );
  assert.equal(
    parseInfoNews(
      [{ id: '1', title: 'A', time: '2026-10-01' }, { id: '2', title: 'B', time: '2026-10-02' }],
      { category: 'schoolNews', limit: 1 }
    ).count,
    1
  );
  assert.throws(() => parseInfoNews({ bad: true }), { code: 'UPSTREAM_CHANGED' });

  // 7. sanitizeInfoRaw (PII redaction, institutional directory preservation, base64 omission)
  const sanitized = sanitizeInfoRaw({
    user: {
      userId: '2026000001',
      userName: '示例同学',
      mobile: '13800000000',
      phone: '13800000001',
      email: 'personal@example.invalid',
      avatar: 'data:image/png;base64,' + 'A'.repeat(200),
      position: '本科生',
      offName: '番禺校区',
      userDep: '信息学院'
    },
    maintainer: '张运维',
    reviewer: '李审核',
    contactInformation: '13800003333',
    userIds: ['2026000001'],
    userScores: [{ score: 5 }],
    secretValue: 'secret-uuid',
    secretKey: 'secret-key',
    ip: '10.0.0.1',
    qrCode: 'data:image/png;base64,' + 'B'.repeat(200),
    rawBlob: 'C'.repeat(600),
    '服务单位': [
      {
        untisName: '机关部处',
        units: [{ unitName: '本科生院', officePhone: '020-85220001', email: 'jwc@jnu.edu.cn' }]
      }
    ]
  });
  assert.equal(sanitized.user.userId, '<redacted>');
  assert.equal(sanitized.user.userName, '<redacted>');
  assert.equal(sanitized.user.mobile, '<redacted>');
  assert.equal(sanitized.user.phone, '<redacted>');
  assert.equal(sanitized.user.email, '<redacted>');
  assert.equal(sanitized.user.avatar, '<redacted>');
  assert.equal(sanitized.user.position, '<redacted>');
  assert.equal(sanitized.user.offName, '<redacted>');
  assert.equal(sanitized.user.userDep, '<redacted>');
  assert.equal(sanitized.maintainer, '<redacted>');
  assert.equal(sanitized.reviewer, '<redacted>');
  assert.equal(sanitized.contactInformation, '<redacted>');
  assert.equal(sanitized.userIds, '<redacted>');
  assert.equal(sanitized.userScores, '<redacted>');
  assert.equal(sanitized.secretValue, '<redacted>');
  assert.equal(sanitized.secretKey, '<redacted>');
  assert.equal(sanitized.ip, '<redacted>');
  assert.equal(sanitized.qrCode, '<omitted>');
  assert.equal(sanitized.rawBlob, '<omitted>');
  assert.equal(sanitized['服务单位'][0].units[0].officePhone, '020-85220001');
  assert.equal(sanitized['服务单位'][0].units[0].email, 'jwc@jnu.edu.cn');
});

test('info real-mode replay handles direct CAS exchange, secretValue header DES decryption, searchNew vs morePage, and error mapping', async () => {
  const prevEnv = process.env.JNU_BACKEND;
  delete process.env.JNU_BACKEND;

  const secretValue = '11223344-5566-7788-99aa-bbccddeeff00';
  const encryptedJsonResponse = (dataObj) =>
    new Response(
      JSON.stringify({ code: 0, msg: 'success', data: encryptInfoData(dataObj, secretValue) }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json;charset=UTF-8',
          secretValue
        }
      }
    );

  try {
    // 1. Direct CAS ticket exchange via CASTGC (no manual ?service= URL) -> encrypted GET /init
    const casRequests = [];
    const casFetch = async (url, init = {}) => {
      casRequests.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {} });
      if (casRequests.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=v1' }
        });
      }
      if (casRequests.length === 2) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fauth4.jnu.edu.cn%2Fcas_auth%2Fpublic%2FcasLogin%3FverifyID%3Dv1'
          }
        });
      }
      if (casRequests.length === 3) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://info.jnu.edu.cn/cas/callback?ticket=ST-mock' }
        });
      }
      if (casRequests.length === 4) {
        return new Response('<html>ok</html>', {
          status: 200,
          headers: { 'set-cookie': 'SESSION=info-session-ok; Path=/; HttpOnly' }
        });
      }
      return encryptedJsonResponse({
        user: { userId: '2026000001', userName: '示例', userTag: '学生', cas: true, admin: false },
        most: [{ id: '1', appCode: 'a516b5f1-ac18', appName: '本科教务系统' }],
        recent: [],
        ad: [],
        total: 5000,
        today: 88
      });
    };

    const home = await getInfoHome({
      state: {
        cookies: [{ name: 'CASTGC', value: 'TGT-mock', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 }]
      },
      fetchImpl: casFetch,
      persist: false
    });
    assert.equal(casRequests[0].url, INFO_ENTRY_URL);
    assert.equal(casRequests[0].url.includes('icas.jnu.edu.cn'), false);
    assert.match(casRequests[4].url, /^https:\/\/info\.jnu\.edu\.cn\/init\?_=\d+$/);
    assert.equal(casRequests[4].headers['X-Requested-With'], 'XMLHttpRequest');
    assert.equal(casRequests[4].headers.Referer, INFO_ENTRY_URL);
    assert.equal(home.roleTag, '学生');
    assert.equal(home.most[0].appCode, 'a516b5f1-ac18');

    // 2. Active SESSION cookie: /searchNew (0-indexed) vs /morePage (1-indexed), /getAppFromESById, /dm/nav/list, /news
    const activeState = {
      cookies: [{ name: 'SESSION', value: 'info-session-ok', domain: 'info.jnu.edu.cn', path: '/', expires: -1 }]
    };
    const seen = [];
    const apiFetch = async (url, init = {}) => {
      const target = new URL(String(url));
      const bodyParams = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : null;
      seen.push({ method: init.method ?? 'GET', path: target.pathname + target.search, body: bodyParams });

      if (target.pathname === '/searchNew') {
        return encryptedJsonResponse({
          '信息系统': [{ id: '1', appCode: 'a516b5f1-ac18', appName: '本科教务系统', appUrl: 'jw.jnu.edu.cn' }]
        });
      }
      if (target.pathname === '/morePage') {
        return encryptedJsonResponse({
          '信息系统': [{ id: '2', appCode: 'ehall-0001', appName: '网上办事大厅', appUrl: 'https://ehall.jnu.edu.cn/' }]
        });
      }
      if (target.pathname === '/getAppFromESById') {
        return encryptedJsonResponse({
          id: '1',
          appCode: 'a516b5f1-ac18',
          appName: '本科教务系统',
          appUrl: '/app/a516b5f1-ac18',
          maintainer: '内部人员'
        });
      }
      if (target.pathname === '/dm/nav/list') {
        return encryptedJsonResponse([{ id: 'n1', type: 1, title: '个人中心', url: '/personal', sort: 1 }]);
      }
      if (target.pathname === '/news') {
        return new Response(JSON.stringify({ code: 0, msg: 'success', data: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (target.pathname === '/findList') {
        return encryptedJsonResponse({
          '服务类型': [{ cId: 1, cName: '信息系统' }],
          '服务主题': [],
          '服务单位': []
        });
      }
      return new Response('', { status: 404 });
    };

    const page1 = await listInfoApps({
      keyword: '教务',
      type: '信息系统',
      topic: '教务/教学',
      dep: '本科生院',
      page: 1,
      limit: 10,
      state: activeState,
      fetchImpl: apiFetch,
      persist: false
    });
    assert.equal(seen[0].path, '/searchNew');
    assert.deepEqual(seen[0].body, {
      currentPage: '0',
      pageSize: '10',
      typeName: '信息系统',
      keyword: '教务',
      topicName: '教务/教学',
      depName: '本科生院'
    });
    assert.equal(page1.endpoint, '/searchNew');
    assert.equal(page1.apps[0].appUrl, 'https://jw.jnu.edu.cn/');

    const page2 = await listInfoApps({
      keyword: '大厅',
      type: '信息系统',
      page: 2,
      limit: 5,
      state: activeState,
      fetchImpl: apiFetch,
      persist: false
    });
    assert.equal(seen[1].path, '/morePage');
    assert.deepEqual(seen[1].body, {
      currentPage: '2',
      pageSize: '5',
      typeName: '信息系统',
      appName: '大厅',
      topicName: '',
      depName: ''
    });
    assert.equal(page2.endpoint, '/morePage');
    assert.equal(page2.apps[0].appCode, 'ehall-0001');

    const detail = await getInfoDetail({ id: 'a516b5f1-ac18', state: activeState, fetchImpl: apiFetch, persist: false });
    assert.equal(seen[2].path, '/getAppFromESById');
    assert.deepEqual(seen[2].body, { id: 'a516b5f1-ac18' });
    assert.equal(detail.appCode, 'a516b5f1-ac18');
    assert.equal(Object.hasOwn(detail, 'maintainer'), false);

    const nav = await listInfoNav({ type: 'personal', state: activeState, fetchImpl: apiFetch, persist: false });
    assert.equal(seen[3].path, '/dm/nav/list?type=1');
    assert.equal(nav.items[0].url, `${INFO_ORIGIN}/personal`);

    const newsNull = await listInfoNews({ category: 'officialDocument', state: activeState, fetchImpl: apiFetch, persist: false });
    assert.equal(seen[4].path, '/news?key=officialDocument');
    assert.equal(newsNull.count, 0);
    assert.deepEqual(newsNull.items, []);

    const cats = await listInfoCategories({ state: activeState, fetchImpl: apiFetch, persist: false });
    assert.equal(seen[5].path, '/findList');
    assert.equal(cats.counts.types, 1);

    // 3. Error mapping: 302 / 401 / empty body / code:101 -> LOGIN_REQUIRED (exit 3)
    for (const makeResponse of [
      () => new Response(null, { status: 302, headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin' } }),
      () => new Response('unauthorized', { status: 401 }),
      () => new Response('', { status: 200 }),
      () => new Response(JSON.stringify({ code: 101, msg: '未登录' }), { status: 200, headers: { 'content-type': 'application/json' } })
    ]) {
      await assert.rejects(
        () => getInfoHome({ state: activeState, fetchImpl: async () => makeResponse(), persist: false }),
        (err) => {
          assert.equal(err.code, 'LOGIN_REQUIRED');
          assert.equal(exitCodeFor(err.code), 3);
          return true;
        }
      );
    }

    // 3b. Reactive CAS retry when HTTP 200 { code: 101 } occurs on stale SESSION cookie with valid CASTGC
    const retryCalls = [];
    const retryState = {
      cookies: [
        { name: 'CASTGC', value: 'TGT-valid', domain: 'icas.jnu.edu.cn', path: '/cas', expires: -1 },
        { name: 'SESSION', value: 'stale-session', domain: 'info.jnu.edu.cn', path: '/', expires: -1 }
      ]
    };
    const retryFetch = async (url, init = {}) => {
      retryCalls.push({ url: String(url), method: init.method ?? 'GET' });
      if (retryCalls.length === 1) {
        return new Response(JSON.stringify({ code: 101, msg: '未登录' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (retryCalls.length === 2) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://auth4.jnu.edu.cn/cas_auth/public/casLogin?verifyID=v2' }
        });
      }
      if (retryCalls.length === 3) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://icas.jnu.edu.cn/cas/login?service=https%3A%2F%2Fauth4.jnu.edu.cn%2Fcas_auth%2Fpublic%2FcasLogin%3FverifyID%3Dv2' }
        });
      }
      if (retryCalls.length === 4) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://info.jnu.edu.cn/cas/callback?ticket=ST-fresh' }
        });
      }
      if (retryCalls.length === 5) {
        return new Response('<html>ok</html>', {
          status: 200,
          headers: { 'set-cookie': 'SESSION=fresh-session; Path=/; HttpOnly' }
        });
      }
      return encryptedJsonResponse({
        user: { userId: '2026000001', userTag: '学生', cas: true, admin: false },
        most: [],
        recent: [],
        ad: [],
        total: 100,
        today: 10
      });
    };
    const retriedHome = await getInfoHome({
      state: retryState,
      fetchImpl: retryFetch,
      persist: false
    });
    assert.equal(retryCalls[1].url, INFO_ENTRY_URL);
    assert.equal(retriedHome.roleTag, '学生');
    assert.equal(retriedHome.stats.totalVisits, 100);

    // 4. code: 500 -> UPSTREAM_ERROR (exit 4)
    await assert.rejects(
      () =>
        getInfoHome({
          state: activeState,
          fetchImpl: async () =>
            new Response(JSON.stringify({ code: 500, msg: '系统繁忙' }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            }),
          persist: false
        }),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_ERROR');
        assert.equal(exitCodeFor(err.code), 4);
        return true;
      }
    );

    // 5. HTTP 429 -> RATE_LIMITED (exit 4)
    await assert.rejects(
      () =>
        getInfoHome({
          state: activeState,
          fetchImpl: async () => new Response('too many requests', { status: 429 }),
          persist: false
        }),
      (err) => {
        assert.equal(err.code, 'RATE_LIMITED');
        assert.equal(exitCodeFor(err.code), 4);
        return true;
      }
    );

    // 6. Encrypted data without secretValue header -> UPSTREAM_CHANGED (exit 4)
    await assert.rejects(
      () =>
        getInfoHome({
          state: activeState,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ code: 0, data: encryptInfoData({ total: 1 }, secretValue) }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            ),
          persist: false
        }),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_CHANGED');
        assert.equal(exitCodeFor(err.code), 4);
        return true;
      }
    );
  } finally {
    if (prevEnv !== undefined) process.env.JNU_BACKEND = prevEnv;
  }
});

test('CLI mock contract covers all 6 info commands, PII redaction, missing --id exit 2, and logged-out exit 3', async () => {
  const authInfo = await invoke(['auth', 'login', '--service', 'info']);
  assert.equal(authInfo.code, 0);
  assert.equal(authInfo.body.data.entryUrl, INFO_ENTRY_URL);

  const home = await invoke(['info', 'home', '--raw']);
  assert.equal(home.code, 0);
  assert.equal(home.body.ok, true);
  assert.equal(home.body.command, 'info home');
  assert.equal(home.body.data.roleTag, '学生');
  assert.equal(home.body.data.most[0].appName, '本科教务系统');
  assert.equal(home.body.data.most[0].portalUrl, 'https://info.jnu.edu.cn/app/a516b5f1-ac18');
  assert.equal(home.body.data.raw.user.userId, '<redacted>');
  assert.equal(home.body.data.raw.user.userName, '<redacted>');
  assert.equal(home.body.data.raw.user.mobile, '<redacted>');
  assert.equal(home.body.data.raw.user.email, '<redacted>');
  assert.equal(home.body.data.raw.user.avatar, '<redacted>');

  const categories = await invoke(['info', 'categories', '--section', 'units', '--search', '本科生院', '--raw']);
  assert.equal(categories.code, 0);
  assert.equal(categories.body.data.counts.types, 0);
  assert.equal(categories.body.data.counts.units, 1);
  assert.equal(categories.body.data.unitGroups[0].name, '机关部处');
  assert.equal(categories.body.data.unitGroups[0].units[0].officePhone, '020-85220001');
  assert.equal(categories.body.data.raw['服务单位'][0].units[0].officePhone, '020-85220001');

  const apps = await invoke(['info', 'apps', '--keyword', '教务', '--raw']);
  assert.equal(apps.code, 0);
  assert.equal(apps.body.data.endpoint, '/searchNew');
  assert.equal(apps.body.data.groupCount, 2);
  assert.equal(apps.body.data.count, 3);
  assert.equal(apps.body.data.apps[0].appUrl, 'https://jw.jnu.edu.cn/');
  assert.equal(apps.body.data.apps[1].appName, '财务与国有资产管理处');
  assert.equal(Object.hasOwn(apps.body.data.apps[0], 'contactInformation'), false);
  assert.equal(apps.body.data.raw['信息系统'][0].contactInformation, '<redacted>');

  const appsMore = await invoke(['info', 'apps', '--type', '信息系统', '--page', '2', '--limit', '10']);
  assert.equal(appsMore.code, 0);
  assert.equal(appsMore.body.data.endpoint, '/morePage');
  assert.equal(appsMore.body.data.apps[0].appCode, 'ehall-0001');

  const detail = await invoke(['info', 'detail', '--id', 'a516b5f1-ac18', '--raw']);
  assert.equal(detail.code, 0);
  assert.equal(detail.body.data.appCode, 'a516b5f1-ac18');
  assert.equal(detail.body.data.appName, '本科教务系统');
  assert.equal(detail.body.data.guideItems.length, 2);
  assert.equal(Object.hasOwn(detail.body.data, 'maintainer'), false);
  assert.equal(detail.body.data.raw.maintainer, '<redacted>');
  assert.equal(detail.body.data.raw.reviewer, '<redacted>');
  assert.equal(detail.body.data.raw.contactInformation, '<redacted>');
  assert.equal(detail.body.data.raw.userIds, '<redacted>');
  assert.equal(detail.body.data.raw.userScores, '<redacted>');
  assert.equal(detail.body.data.raw.qrCode, '<omitted>');

  const missingId = await invoke(['info', 'detail']);
  assert.equal(missingId.code, 2);
  assert.equal(missingId.body.ok, false);
  assert.equal(missingId.body.error.code, 'INVALID_ARGUMENT');

  const nav = await invoke(['info', 'nav', '--type', 'top']);
  assert.equal(nav.code, 0);
  assert.equal(nav.body.data.count, 2);
  assert.equal(nav.body.data.items[1].url, 'https://ehall.jnu.edu.cn/taskcenter/workflow/index');

  const news = await invoke(['info', 'news', '--category', 'schoolNotice', '--limit', '2']);
  assert.equal(news.code, 0);
  assert.equal(news.body.data.count, 2);
  assert.equal(news.body.data.items[0].url, 'https://www.jnu.edu.cn/2026/1023/c2619a100001/page.psp');
  assert.equal(news.body.data.items[1].url, 'https://www.jnu.edu.cn/2026/1105/c2619a100002/page.htm');

  for (const args of [
    ['info', 'home'],
    ['info', 'categories'],
    ['info', 'apps'],
    ['info', 'detail', '--id', 'a516b5f1-ac18'],
    ['info', 'nav'],
    ['info', 'news']
  ]) {
    const loggedOut = await invoke(args, { JNU_MOCK_LOGGED_OUT: '1' });
    assert.equal(loggedOut.code, 3, `${args.join(' ')} must exit 3 when JNU_MOCK_LOGGED_OUT=1`);
    assert.equal(loggedOut.body.error.code, 'LOGIN_REQUIRED');
  }
});
