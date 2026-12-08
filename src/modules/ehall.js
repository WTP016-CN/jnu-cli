import { isMockMode, readMockRoute } from '../lib/mock.js';
import { notCaptured } from '../lib/not-captured.js';
import { parseEhallServices } from '../parsers/ehall-parser.js';

export const EHALL_URL = 'https://ehall.jnu.edu.cn';

export async function listEhallServices({ category, search, limit = 50, raw = false } = {}) {
  if (!isMockMode()) {
    throw notCaptured(
      'ehall.jnu.edu.cn online service hall',
      'Open https://ehall.jnu.edu.cn directly (auto-redirects to unified auth) and capture the student service catalog endpoint with `dev capture --service ehall`.'
    );
  }

  const payload = await readMockRoute('EHALL GET /student/services', {
    loginHint: `Open ${EHALL_URL} directly or run \`jnu-cli auth login\` first.`
  });
  const parsed = parseEhallServices(payload);

  const categoryFilter = category ? String(category).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.filter((service) => {
    if (categoryFilter && !String(service.category ?? '').toLowerCase().includes(categoryFilter)) return false;
    if (keyword) {
      const haystack = `${service.name ?? ''} ${service.category ?? ''} ${service.department ?? ''} ${service.description ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = filtered.slice(0, limit);
  return {
    entryUrl: EHALL_URL,
    ...(category ? { category } : {}),
    ...(keyword ? { search } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    services: sliced,
    ...(raw ? { raw: payload } : {})
  };
}
