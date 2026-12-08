export function parseEhallServices(payload) {
  const rows = extractArray(payload);
  return rows
    .filter((row) => row?.studentVisible !== false && row?.available !== false)
    .map((row) => ({
      serviceId: textOrNull(row?.serviceId ?? row?.appId ?? row?.id ?? row?.APPID),
      name: textOrNull(row?.name ?? row?.serviceName ?? row?.appName ?? row?.APPNAME),
      category: textOrNull(row?.category ?? row?.groupName ?? row?.typeName ?? row?.FLMC),
      department: textOrNull(row?.department ?? row?.deptName ?? row?.orgName ?? row?.DWMC),
      url: textOrNull(row?.url ?? row?.serviceUrl ?? row?.appUrl ?? row?.URL),
      description: textOrNull(row?.description ?? row?.summary ?? row?.JJ),
      icon: textOrNull(row?.icon ?? row?.iconUrl ?? row?.TB)
    }));
}

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.services)) return payload.services;
  if (Array.isArray(payload?.apps)) return payload.apps;
  if (Array.isArray(payload?.rows)) return payload.rows;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function textOrNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text || null;
}
