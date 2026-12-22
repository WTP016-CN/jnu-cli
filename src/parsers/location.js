const TRAILING_ANNOTATION_RE = /^(.+?)([（(][^（）()]+[）)])$/;
const MULTI_LOCATION_SPLIT_RE = /([,，;；\r\n]+)/;
const BARE_ROOM_RE = /^\d+(?:-\d+)?[A-Za-z]?室?$/;

const CORE_RULES = [
  // 番禺校区
  {
    pattern: /^番禺教学大楼\s*(.+?)室$/,
    replace: (match) => `番禺校区教学楼${match[1].trim()}室`
  },
  {
    pattern: /^知识产权楼\s*(.+?)室$/,
    replace: (match) => `番禺校区知识产权楼${match[1].trim()}室`
  },
  // 石牌校区
  {
    pattern: /^校本部教学大楼\s*(.+?)室$/,
    replace: (match) => `石牌校区教学楼${match[1].trim()}室`
  },
  // 深圳校区 (checked before 珠海校区 `教xxx` so `教学楼xxx` never falls through to `教xxx`)
  {
    pattern: /^教学楼\s*(?!室$)(.+?)室?$/,
    replace: (match) => `深圳校区教学楼${match[1].trim()}室`
  },
  {
    pattern: /^体育场\s*(.+)$/,
    replace: (match) => `深圳校区体育场${match[1].trim()}`
  },
  {
    pattern: /^四楼报告厅$/,
    replace: () => '深圳校区报告厅'
  },
  // 广园东校区（华文学院）
  {
    pattern: /^华文办\s*(?!公楼)(.+?)室$/,
    replace: (match) => `广园东校区办公楼${match[1].trim()}室`
  },
  {
    pattern: /^华文第?([0-9A-Za-z一二三四五六七八九十]+)教楼\s*(?!室$)(.+?)室?$/,
    replace: (match) => `广园东校区第${match[1]}教学楼${match[2].trim()}室`
  },
  {
    pattern: /^华文运动场第?\s*(.+)$/,
    replace: (match) => `广园东校区第${match[1].trim()}运动场`
  },
  // 珠海校区
  {
    pattern: /^珠\s*(?!海)(.+)$/,
    replace: (match) => `珠海校区${match[1].trim()}`
  },
  {
    pattern: /^教\s*(?!学|师|工|室|研|务|育|练|官)(?!室$)(.+?)室?$/,
    replace: (match) => `珠海校区教学楼${match[1].trim()}室`
  },
  {
    pattern: /^阶梯\s*(?!教室)(?!室$)(.+?)室?$/,
    replace: (match) => `珠海校区阶梯${match[1].trim()}室`
  },
  {
    pattern: /^实\s*([A-Za-z])[-－\s]?(\d+(?:-\d+)?)室?$/,
    replace: (match) => `珠海校区实验楼${match[1].toUpperCase()}区${match[2]}室`
  }
];

const BEIJING_HUAWEN_RE = /^[（(]北京华文[）)]\s*(.+)$/;

function mapSingleLocation(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;

  // （北京华文）xxx → 北京华文学院xxx (handled before trailing-annotation split because it starts with parens)
  const bjMatch = trimmed.match(BEIJING_HUAWEN_RE);
  if (bjMatch) {
    return `北京华文学院${bjMatch[1].trim()}`;
  }

  const annotationMatch = trimmed.match(TRAILING_ANNOTATION_RE);
  const core = annotationMatch ? annotationMatch[1].trim() : trimmed;
  const suffix = annotationMatch ? annotationMatch[2] : '';

  for (const rule of CORE_RULES) {
    const match = core.match(rule.pattern);
    if (match) {
      return `${rule.replace(match)}${suffix}`;
    }
  }

  return trimmed;
}

/**
 * Normalize raw JNU JWXT classroom/venue names into full campus-prefixed names.
 * Leaves already-normalized or unrecognized locations unchanged.
 */
export function normalizeJnuLocation(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const parts = trimmed.split(MULTI_LOCATION_SPLIT_RE);
  if (parts.length > 1) {
    const nonSeparators = parts.filter((_, idx) => idx % 2 === 0).map((part) => part.trim()).filter(Boolean);
    const hasBareRoomContinuation = nonSeparators.slice(1).some((part) => BARE_ROOM_RE.test(part));
    if (!hasBareRoomContinuation) {
      return parts
        .map((part, idx) => {
          if (idx % 2 === 1) return part;
          const leading = part.match(/^\s*/)[0];
          const trailing = part.match(/\s*$/)[0];
          const mapped = mapSingleLocation(part);
          return mapped ? `${leading}${mapped}${trailing}` : part;
        })
        .join('');
    }
  }

  return mapSingleLocation(trimmed);
}

/**
 * Normalize JNU classroom/venue tokens embedded inside schedule text strings
 * such as `YPSJDD` ("1-16周 星期一 第1节-第2节 番禺教学大楼201室").
 */
export function normalizeJnuScheduleText(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  return trimmed
    .split(/([,，;；\r\n]+)/)
    .map((segment, segIdx) => {
      if (segIdx % 2 === 1) return segment;
      return segment
        .replace(/([（(]北京华文[）)])\s+(?=\S)/g, '$1')
        .split(/(\s+)/)
        .map((token, tokIdx) => {
          if (tokIdx % 2 === 1 || !token) return token;
          return mapSingleLocation(token) ?? token;
        })
        .join('');
    })
    .join('');
}
