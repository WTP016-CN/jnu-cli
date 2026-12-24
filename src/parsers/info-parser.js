import crypto from 'node:crypto';

import { invalidArgument, upstreamChanged } from '../lib/errors.js';

export const INFO_ORIGIN = 'https://info.jnu.edu.cn';

export const INFO_NEWS_COLUMNS = Object.freeze({
  schoolNotice: 2619,
  weeklyMeeting: 2620,
  schoolNews: 2618,
  academic: 2622,
  officialDocument: null
});

export const INFO_NEWS_CATEGORIES = Object.freeze([
  'schoolNotice',
  'schoolNews',
  'academic',
  'weeklyMeeting',
  'officialDocument'
]);

export const INFO_CATEGORY_SECTIONS = Object.freeze(['types', 'topics', 'units']);

const ALWAYS_REDACTED_KEYS = new Set([
  'userId',
  'userName',
  'mobile',
  'phone',
  'avatar',
  'position',
  'positionId',
  'offName',
  'offId',
  'userDep',
  'maintainer',
  'reviewer',
  'contactInformation',
  'userIds',
  'userScores',
  'secretValue',
  'secretKey',
  'ip'
]);

const BARE_HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:[/?#].*)?$/i;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const DATA_URI_BASE64_PATTERN = /^data:[^;,]+;base64,/i;
const RAW_BASE64_BLOB_PATTERN = /^[A-Za-z0-9+/=\r\n]+$/;

function deriveDesEde3Key(secretValue) {
  if (typeof secretValue !== 'string' || secretValue.trim().length === 0) {
    throw upstreamChanged('Missing secretValue header required to decrypt info.jnu.edu.cn response.');
  }
  const key8 = Buffer.alloc(8);
  Buffer.from(secretValue, 'utf8').copy(key8, 0, 0, 8);
  return Buffer.concat([key8, key8, key8]);
}

export function encryptInfoData(value, secretValue) {
  const key24 = deriveDesEde3Key(secretValue);
  try {
    const plaintext = JSON.stringify(value);
    const cipher = crypto.createCipheriv('des-ede3-ecb', key24, null);
    cipher.setAutoPadding(true);
    return Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
  } catch {
    throw upstreamChanged('Failed to encrypt info.jnu.edu.cn payload.');
  }
}

export function decryptInfoData(encryptedBase64, secretValue) {
  if (typeof encryptedBase64 !== 'string' || encryptedBase64.trim().length === 0) {
    throw upstreamChanged('Expected non-empty encrypted payload from info.jnu.edu.cn.');
  }
  const key24 = deriveDesEde3Key(secretValue);
  const cleaned = encryptedBase64.replace(/\s+/g, '');
  if (!BASE64_PATTERN.test(cleaned) || cleaned.length % 4 !== 0) {
    throw upstreamChanged('Malformed base64 encrypted payload from info.jnu.edu.cn.');
  }
  const ciphertext = Buffer.from(cleaned, 'base64');
  if (ciphertext.length === 0 || ciphertext.length % 8 !== 0) {
    throw upstreamChanged('Invalid DES ciphertext block length from info.jnu.edu.cn.');
  }

  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('des-ede3-ecb', key24, null);
    decipher.setAutoPadding(true);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw upstreamChanged('Failed to decrypt info.jnu.edu.cn response payload.');
  }

  try {
    return JSON.parse(plaintext);
  } catch {
    throw upstreamChanged('Decrypted info.jnu.edu.cn response payload is not valid JSON.');
  }
}

export function buildInfoPortalUrl(appCode) {
  const code = textOrNull(appCode);
  return code ? `${INFO_ORIGIN}/app/${encodeURIComponent(code)}` : null;
}

export function buildInfoDetailUrl(appCode) {
  const code = textOrNull(appCode);
  return code ? `${INFO_ORIGIN}/details/${encodeURIComponent(code)}` : null;
}

export function normalizeInfoAppUrl(rawUrl) {
  const value = textOrNull(rawUrl);
  if (!value) return null;
  if (/^(?:javascript|vbscript|data):/i.test(value)) return null;

  try {
    if (/^https?:\/\//i.test(value)) {
      return new URL(value).href;
    }
    if (value.startsWith('//')) {
      return new URL(`https:${value}`).href;
    }
    if (value.startsWith('/') || value.startsWith('#')) {
      return new URL(value, INFO_ORIGIN).href;
    }
    if (BARE_HOST_PATTERN.test(value)) {
      return new URL(`https://${value}`).href;
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeInfoAssetUrl(rawPath) {
  const value = textOrNull(rawPath);
  if (!value) return null;
  if (/^(?:javascript|vbscript|data):/i.test(value)) return null;
  try {
    if (/^https?:\/\//i.test(value)) {
      return new URL(value).href;
    }
    if (value.startsWith('//')) {
      return new URL(`https:${value}`).href;
    }
    if (value.startsWith('/')) {
      return new URL(value, INFO_ORIGIN).href;
    }
    return new URL(`/file/show/${value.replace(/^\/+/, '')}`, INFO_ORIGIN).href;
  } catch {
    return null;
  }
}

export function sanitizeInfoRaw(value, { inUnitDirectory = false } = {}) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeInfoRaw(item, { inUnitDirectory }));
  }
  if (typeof value === 'string') {
    if (DATA_URI_BASE64_PATTERN.test(value) && value.length > 128) {
      return '<omitted>';
    }
    if (value.length > 512 && RAW_BASE64_BLOB_PATTERN.test(value)) {
      return '<omitted>';
    }
    return value;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (ALWAYS_REDACTED_KEYS.has(key)) {
      out[key] = redactValue(entryValue);
      continue;
    }
    if (key === 'email' && !inUnitDirectory) {
      out[key] = redactValue(entryValue);
      continue;
    }
    const nextInUnitDirectory = inUnitDirectory || key === '服务单位';
    out[key] = sanitizeInfoRaw(entryValue, { inUnitDirectory: nextInUnitDirectory });
  }
  return out;
}

export function parseInfoHome(payload) {
  if (!isPlainObject(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn /init response shape.');
  }
  const hasKnownShape =
    isPlainObject(payload.user) ||
    Array.isArray(payload.most) ||
    Array.isArray(payload.recent) ||
    payload.total !== undefined ||
    payload.today !== undefined;
  if (!hasKnownShape) {
    throw upstreamChanged('info.jnu.edu.cn /init response is missing expected home fields.');
  }
  if (payload.user !== undefined && payload.user !== null && !isPlainObject(payload.user)) {
    throw upstreamChanged('info.jnu.edu.cn /init user field has unexpected type.');
  }
  if (payload.most !== undefined && payload.most !== null && !Array.isArray(payload.most)) {
    throw upstreamChanged('info.jnu.edu.cn /init most field must be an array.');
  }
  if (payload.recent !== undefined && payload.recent !== null && !Array.isArray(payload.recent)) {
    throw upstreamChanged('info.jnu.edu.cn /init recent field must be an array.');
  }
  if (payload.ad !== undefined && payload.ad !== null && !Array.isArray(payload.ad)) {
    throw upstreamChanged('info.jnu.edu.cn /init ad field must be an array.');
  }

  const user = isPlainObject(payload.user) ? payload.user : {};
  const most = (payload.most ?? []).filter(isPlainObject).map(normalizeQuickApp);
  const recent = (payload.recent ?? []).filter(isPlainObject).map(normalizeQuickApp);
  const banners = (payload.ad ?? [])
    .filter(isPlainObject)
    .map((item) => ({
      imgUrl: normalizeInfoAssetUrl(item.imgPath),
      url: normalizeInfoAppUrl(item.adUrl)
    }))
    .filter((banner) => banner.imgUrl || banner.url);

  return {
    roleTag: textOrNull(user.userTag ?? user.userTagValue),
    isCas: Boolean(user.cas),
    isAdmin: Boolean(user.admin || user.superAdmin),
    stats: {
      totalVisits: numberOrNull(payload.total),
      todayVisits: numberOrNull(payload.today)
    },
    most,
    recent,
    banners
  };
}

export function parseInfoCategories(payload, { section, search } = {}) {
  if (!isPlainObject(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn /findList response shape.');
  }

  const sectionFilter = textOrNull(section);
  if (sectionFilter && !INFO_CATEGORY_SECTIONS.includes(sectionFilter)) {
    throw invalidArgument(
      `Invalid --section "${sectionFilter}". Use one of: ${INFO_CATEGORY_SECTIONS.join(', ')}.`
    );
  }

  const rawTypes = payload['服务类型'];
  const rawTopics = payload['服务主题'];
  const rawUnits = payload['服务单位'];

  if (
    (rawTypes !== undefined && rawTypes !== null && !Array.isArray(rawTypes)) ||
    (rawTopics !== undefined && rawTopics !== null && !Array.isArray(rawTopics)) ||
    (rawUnits !== undefined && rawUnits !== null && !Array.isArray(rawUnits))
  ) {
    throw upstreamChanged('info.jnu.edu.cn /findList taxonomy sections must be arrays.');
  }

  if (!Array.isArray(rawTypes) && !Array.isArray(rawTopics) && !Array.isArray(rawUnits)) {
    throw upstreamChanged('info.jnu.edu.cn /findList response is missing 服务类型/服务主题/服务单位 arrays.');
  }

  let types = (rawTypes ?? []).filter(isPlainObject).map(normalizeCategoryNode);
  let topics = (rawTopics ?? []).filter(isPlainObject).map(normalizeCategoryNode);
  let unitGroups = (rawUnits ?? []).filter(isPlainObject).map(normalizeUnitGroup);

  const keyword = textOrNull(search)?.toLowerCase() ?? null;
  if (keyword) {
    types = filterCategoryNodes(types, keyword);
    topics = filterCategoryNodes(topics, keyword);
    unitGroups = filterUnitGroups(unitGroups, keyword);
  }

  if (sectionFilter === 'types') {
    topics = [];
    unitGroups = [];
  } else if (sectionFilter === 'topics') {
    types = [];
    unitGroups = [];
  } else if (sectionFilter === 'units') {
    types = [];
    topics = [];
  }

  return {
    types,
    topics,
    unitGroups,
    counts: {
      types: types.length,
      topics: topics.length,
      unitGroups: unitGroups.length,
      units: unitGroups.reduce((sum, group) => sum + group.units.length, 0)
    }
  };
}

export function parseInfoApps(payload) {
  if (!isPlainObject(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn app search response shape.');
  }

  const rawSortList = Array.isArray(payload.sortList) ? payload.sortList.map((k) => String(k)) : [];
  const allKeys = Object.keys(payload).filter((key) => key !== 'sortList');

  for (const key of allKeys) {
    if (!Array.isArray(payload[key])) {
      throw upstreamChanged(`info.jnu.edu.cn app group "${key}" must be an array.`);
    }
  }

  const orderedKeys = [
    ...rawSortList.filter((key) => key !== 'sortList' && Object.hasOwn(payload, key)),
    ...allKeys.filter((key) => !rawSortList.includes(key))
  ];

  const groups = [];
  const apps = [];

  for (const groupType of orderedKeys) {
    const rawList = payload[groupType];
    const normalizedApps = rawList
      .filter(isPlainObject)
      .map((item) => normalizeAppSummary(item, groupType));
    groups.push({
      type: groupType,
      count: normalizedApps.length,
      apps: normalizedApps
    });
    apps.push(...normalizedApps);
  }

  return {
    groupCount: groups.length,
    count: apps.length,
    groups,
    apps
  };
}

export function parseInfoDetail(payload) {
  if (!isPlainObject(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn /getAppFromESById response shape.');
  }

  const id = textOrNull(payload.id);
  const appCode = textOrNull(payload.appCode);
  const appName = textOrNull(payload.appName);
  if (!id && !appCode && !appName) {
    throw upstreamChanged('info.jnu.edu.cn /getAppFromESById response is missing app identifiers.');
  }

  return {
    id,
    appCode,
    appName,
    shortName: textOrNull(payload.shortName),
    typeName: textOrNull(payload.typeName),
    depName: textOrNull(payload.depName),
    appUrl: normalizeInfoAppUrl(payload.appUrl),
    portalUrl: buildInfoPortalUrl(appCode),
    detailUrl: buildInfoDetailUrl(appCode),
    appIcon: normalizeInfoAssetUrl(payload.appIcon),
    visits: numberOrNull(payload.appVisits),
    score: numberOrNull(payload.appScore),
    isTop: toBooleanFlag(payload.isTop),
    topics: stringArray(payload.topicNames),
    identities: stringArray(payload.identity),
    scope: stringArray(payload.appScope),
    serviceTime: textOrNull(payload.serviceTime),
    serviceIntroduction: textOrNull(payload.serviceIntroduction),
    serviceContent: textOrNull(payload.serviceContent),
    serviceProcess: textOrNull(payload.serviceProcess),
    guideItems: parseGuideItems(payload.baseItemList, payload.customItemList),
    createTime: textOrNull(payload.createTime),
    updateTime: textOrNull(payload.updateTime),
    reviewTime: textOrNull(payload.reviewTime)
  };
}

export function parseInfoNav(payload) {
  if (!Array.isArray(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn /dm/nav/list response shape.');
  }

  const items = payload.filter(isPlainObject).map((item) => ({
    id: textOrNull(item.id),
    type: numberOrNull(item.type) ?? textOrNull(item.type),
    title: textOrNull(item.title),
    url: normalizeInfoAppUrl(item.url),
    urlType: numberOrNull(item.urlType) ?? textOrNull(item.urlType),
    sort: numberOrNull(item.sort),
    activeKey: textOrNull(item.activeKey)
  }));

  return {
    count: items.length,
    items
  };
}

export function parseInfoNews(payload, { category, limit } = {}) {
  if (payload !== null && payload !== undefined && !Array.isArray(payload)) {
    throw upstreamChanged('Unexpected info.jnu.edu.cn /news response shape.');
  }

  const rawItems = Array.isArray(payload) ? payload : [];
  const columnId = category ? (INFO_NEWS_COLUMNS[category] ?? null) : null;

  const allItems = rawItems.filter(isPlainObject).map((item) => {
    const id = textOrNull(item.id);
    const title = textOrNull(item.title);
    const time = textOrNull(item.time);
    const directUrl = normalizeInfoAppUrl(
      item.portalUrl ?? item.sourceUrl ?? item.url ?? item.linkUrl
    );
    const url = directUrl ?? buildFallbackNewsUrl(id, time, columnId);
    return {
      id,
      title,
      time,
      url
    };
  });

  const sliced =
    Number.isInteger(limit) && limit >= 0 ? allItems.slice(0, limit) : allItems;

  return {
    category: category ?? null,
    total: allItems.length,
    count: sliced.length,
    items: sliced
  };
}

function buildFallbackNewsUrl(id, time, columnId) {
  if (!id || columnId === null || columnId === undefined || !time) return null;
  const match = String(time).match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!match) return null;
  const yyyy = match[1];
  const mmdd = `${match[2].padStart(2, '0')}${match[3].padStart(2, '0')}`;
  return `https://www.jnu.edu.cn/${yyyy}/${mmdd}/c${columnId}a${encodeURIComponent(id)}/page.htm`;
}

function normalizeQuickApp(item) {
  const appCode = textOrNull(item.appCode);
  return {
    id: textOrNull(item.id),
    appCode,
    appName: textOrNull(item.appName),
    shortName: textOrNull(item.shortName),
    type: textOrNull(item.type ?? item.typeName),
    appIcon: normalizeInfoAssetUrl(item.appIcon),
    portalUrl: buildInfoPortalUrl(appCode),
    detailUrl: buildInfoDetailUrl(appCode),
    sort: numberOrNull(item.sort),
    recommend: item.recommend === undefined || item.recommend === null ? null : toBooleanFlag(item.recommend),
    score: numberOrNull(item.averageScore ?? item.appScore),
    accessTime: textOrNull(item.accessTime)
  };
}

function normalizeCategoryNode(item) {
  const rawSubs = Array.isArray(item.subCategories) ? item.subCategories : [];
  return {
    id: numberOrNull(item.cId ?? item.id),
    name: textOrNull(item.cName ?? item.cname ?? item.name),
    parentId: numberOrNull(item.fatherId),
    sort: numberOrNull(item.sort),
    subCategories: rawSubs.filter(isPlainObject).map((sub) => ({
      id: numberOrNull(sub.cId ?? sub.id),
      name: textOrNull(sub.cName ?? sub.cname ?? sub.name),
      parentId: numberOrNull(sub.fatherId),
      sort: numberOrNull(sub.sort)
    }))
  };
}

function normalizeUnitGroup(group) {
  const rawUnits = Array.isArray(group.units) ? group.units : [];
  const units = rawUnits.filter(isPlainObject).map((unit) => ({
    id: textOrNull(unit.id ?? unit.value),
    name: textOrNull(unit.unitName ?? unit.name),
    address: textOrNull(unit.address),
    officePhone: textOrNull(unit.officePhone),
    email: textOrNull(unit.email),
    website: normalizeInfoAppUrl(unit.officialWebsite ?? unit.host),
    wechat: textOrNull(unit.officialWechat),
    introduction: textOrNull(unit.introduction),
    sort: numberOrNull(unit.sort)
  }));

  return {
    name: textOrNull(group.untisName ?? group.unitsName ?? group.name),
    count: units.length,
    units
  };
}

function filterCategoryNodes(nodes, keyword) {
  const filtered = [];
  for (const node of nodes) {
    const nameMatches = String(node.name ?? '').toLowerCase().includes(keyword);
    const matchingSubs = node.subCategories.filter((sub) =>
      String(sub.name ?? '').toLowerCase().includes(keyword)
    );
    if (nameMatches) {
      filtered.push(node);
    } else if (matchingSubs.length > 0) {
      filtered.push({ ...node, subCategories: matchingSubs });
    }
  }
  return filtered;
}

function filterUnitGroups(groups, keyword) {
  const filtered = [];
  for (const group of groups) {
    const groupMatches = String(group.name ?? '').toLowerCase().includes(keyword);
    if (groupMatches) {
      filtered.push(group);
      continue;
    }
    const matchingUnits = group.units.filter((unit) => {
      const haystack = `${unit.name ?? ''} ${unit.address ?? ''} ${unit.officePhone ?? ''} ${unit.website ?? ''} ${unit.introduction ?? ''}`.toLowerCase();
      return haystack.includes(keyword);
    });
    if (matchingUnits.length > 0) {
      filtered.push({
        ...group,
        count: matchingUnits.length,
        units: matchingUnits
      });
    }
  }
  return filtered;
}

function normalizeAppSummary(item, groupType) {
  const appCode = textOrNull(item.appCode);
  return {
    id: textOrNull(item.id ?? item.appId),
    appId: textOrNull(item.appId ?? item.id),
    appCode,
    appName: textOrNull(item.appName),
    shortName: textOrNull(item.shortName),
    typeName: textOrNull(item.typeName) ?? textOrNull(groupType),
    depName: textOrNull(item.depName),
    unitType: textOrNull(item.unitType),
    appUrl: normalizeInfoAppUrl(item.appUrl),
    portalUrl: buildInfoPortalUrl(appCode),
    detailUrl: buildInfoDetailUrl(appCode),
    appIcon: normalizeInfoAssetUrl(item.appIcon),
    topics: stringArray(item.topicNames),
    identities: stringArray(item.identity),
    serviceTime: textOrNull(item.serviceTime),
    serviceIntroduction: textOrNull(item.serviceIntroduction),
    serviceContent: textOrNull(item.serviceContent),
    serviceProcess: textOrNull(item.serviceProcess),
    visits: numberOrNull(item.appVisits),
    score: numberOrNull(item.appScore),
    isTop: toBooleanFlag(item.isTop),
    customTag: textOrNull(item.customTag)
  };
}

function parseGuideItems(baseItems, customItems) {
  const result = [];
  for (const [source, list] of [
    ['base', baseItems],
    ['custom', customItems]
  ]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const entries = Array.isArray(item.text)
        ? item.text
            .filter(isPlainObject)
            .map((entry) => ({
              id: textOrNull(entry.id),
              content1: textOrNull(entry.content1),
              content2: textOrNull(entry.content2),
              content3: textOrNull(entry.content3),
              orderId: numberOrNull(entry.orderId)
            }))
            .filter((entry) => entry.content1 || entry.content2 || entry.content3)
        : [];
      const name = textOrNull(item.itemName);
      const textContent = textOrNull(item.textContent);
      if (!name && !textContent && entries.length === 0) continue;
      result.push({
        id: textOrNull(item.id),
        source,
        name,
        itemType: textOrNull(item.itemType),
        orderId: numberOrNull(item.orderId),
        textContent,
        entries
      });
    }
  }
  return result;
}

function redactValue(value) {
  if (value === null || value === undefined || value === '') return value;
  if (Array.isArray(value)) return value.length > 0 ? '<redacted>' : [];
  if (typeof value === 'object') return Object.keys(value).length > 0 ? '<redacted>' : {};
  return String(value).trim() !== '' ? '<redacted>' : value;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text || null;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toBooleanFlag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value ?? '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes';
}

function stringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => textOrNull(item)).filter(Boolean);
}
