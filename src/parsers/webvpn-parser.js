import { upstreamChanged } from '../lib/errors.js';

export const WEBVPN_URL = 'https://webvpn.jnu.edu.cn';

const REDACTED_KEYS = new Set([
  'username',
  'csrf',
  'vpnParam1',
  'vpnParam2',
  'password',
  'token'
]);

export function resolveWebvpnUrl(rawRedirect) {
  const value = textOrNull(rawRedirect);
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(value, `${WEBVPN_URL}/`);
  } catch {
    throw upstreamChanged(`Invalid webvpn.jnu.edu.cn redirect URL "${value}".`);
  }
  if (parsed.origin !== WEBVPN_URL) {
    throw upstreamChanged(`WebVPN redirect must stay on ${WEBVPN_URL} (got ${parsed.origin}).`, {
      redirect: value
    });
  }
  return parsed.href;
}

export function parseWebvpnStatus(userInfoPayload, configPayload = null) {
  if (!userInfoPayload || typeof userInfoPayload !== 'object') {
    throw upstreamChanged('Unexpected webvpn.jnu.edu.cn /user/info response shape.');
  }
  const configData = configPayload && typeof configPayload === 'object'
    ? (configPayload.data ?? configPayload)
    : null;
  return {
    title: textOrNull(configData?.title) ?? '电子资源远程访问系统',
    loggedIn: Boolean(textOrNull(userInfoPayload.username)),
    userType: textOrNull(userInfoPayload.userType),
    selfAccess: Boolean(userInfoPayload.selfAccess),
    quickAccess: Boolean(configData?.quick_access),
    showQuickAccess: Boolean(configData?.show_quick_access),
    canVisitConnection: Boolean(userInfoPayload.canVisitConnection),
    canVisitProtocol: Array.isArray(userInfoPayload.canVisitProtocol)
      ? userInfoPayload.canVisitProtocol.map((item) => textOrNull(item)).filter(Boolean)
      : []
  };
}

export function parseWebvpnPortalGroups(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw upstreamChanged('Unexpected webvpn.jnu.edu.cn /user/portal_groups response shape.');
  }

  const groups = [];
  const resources = [];

  for (const entry of payload.data) {
    if (!entry || typeof entry !== 'object') continue;
    const groupObj = entry.group && typeof entry.group === 'object' ? entry.group : {};
    const groupId = textOrNull(groupObj.id ?? entry.id);
    const groupName = textOrNull(groupObj.group_name ?? groupObj.name ?? entry.group_name);
    const groupType = textOrNull(groupObj.type ?? entry.type);
    const rawItems = Array.isArray(entry.resource) ? entry.resource : [];

    let groupCount = 0;
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const name = textOrNull(item.name);
      if (!name) continue;
      const vpnUrl = resolveWebvpnUrl(item.redirect);
      resources.push({
        resourceId: textOrNull(item.id),
        groupId: textOrNull(item.group_id) ?? groupId,
        groupName,
        resourceType: textOrNull(item.resource_type),
        name,
        host: textOrNull(item.detail),
        url: textOrNull(item.url),
        vpnUrl
      });
      groupCount += 1;
    }

    groups.push({
      groupId,
      groupName,
      type: groupType,
      count: groupCount
    });
  }

  return {
    groups,
    resources,
    noAllAccess: Boolean(payload.noAllAccess)
  };
}

export function sanitizeWebvpnRaw(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeWebvpnRaw(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const out = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (REDACTED_KEYS.has(key)) {
      out[key] = hasNonEmptyText(entryValue) ? '<redacted>' : entryValue;
      continue;
    }
    out[key] = sanitizeWebvpnRaw(entryValue);
  }
  return out;
}

function hasNonEmptyText(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function textOrNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text || null;
}
