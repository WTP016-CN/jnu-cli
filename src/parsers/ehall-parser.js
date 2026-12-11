export function parseEhallServices(payload) {
  const rows = extractArray(payload);
  return rows
    .filter((row) =>
      row?.studentVisible !== false
      && row?.available !== false
      && row?.visible !== false
      && row?.ready !== false
      && row?.release !== false
    )
    .map((row) => {
      const category = textOrNull(row?.category ?? row?.tags ?? row?.groupName ?? row?.typeName ?? row?.FLMC);
      const tags = parseTags(row?.tags ?? category);
      return {
        serviceId: textOrNull(row?.serviceId ?? row?.appId ?? row?.id ?? row?.APPID),
        code: textOrNull(row?.code ?? row?.appCode ?? row?.serviceCode),
        name: textOrNull(row?.name ?? row?.serviceName ?? row?.appName ?? row?.APPNAME),
        category,
        tags,
        department: textOrNull(row?.department ?? row?.deptName ?? row?.orgName ?? row?.DWMC),
        url: textOrNull(row?.url ?? row?.uri ?? row?.serviceUrl ?? row?.appUrl ?? row?.URL),
        description: textOrNull(row?.description ?? row?.summary ?? row?.JJ),
        icon: textOrNull(row?.icon ?? row?.apiIcon ?? row?.iconUrl ?? row?.TB),
        favorite: Boolean(row?.favorite),
        rating: numberOrNull(row?.rating),
        rated: numberOrNull(row?.rated)
      };
    });
}

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.entities)) return payload.entities;
  if (Array.isArray(payload?.services)) return payload.services;
  if (Array.isArray(payload?.apps)) return payload.apps;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function parseTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => textOrNull(item)).filter(Boolean);
  }
  const text = textOrNull(raw);
  if (!text) return [];
  return text.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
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
