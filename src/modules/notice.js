import { mkdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { CliError, invalidArgument } from '../lib/errors.js';
import { withServiceSession } from '../lib/http-session.js';
import { isMockMode, readMockRoute } from '../lib/mock.js';
import {
  NOTICE_DEPARTMENTS,
  NOTICE_LIST_URL,
  buildNoticeListUrl,
  parseNoticeDetailHtml,
  parseNoticeListPage,
  resolveNoticeAttachmentUrl,
  resolveNoticeDepartment,
  resolveNoticeDetailTarget,
  sanitizeDownloadFilename
} from '../parsers/notice-parser.js';

export const NOTICE_HOST = 'www.jnu.edu.cn';
export { NOTICE_DEPARTMENTS, NOTICE_LIST_URL };

const LOGIN_HINT =
  'Run `jnu-cli auth refresh` or `jnu-cli auth login` first (if www.jnu.edu.cn still requires interactive login, run `jnu-cli auth login --service notice`).';

export async function listNotices({
  department,
  search,
  page = 1,
  limit = 20,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist = true
} = {}) {
  const matchedDepartment = department ? resolveNoticeDepartment(department) : null;
  const targetUrl = buildNoticeListUrl({
    departmentCode: matchedDepartment?.code ?? null,
    page
  });
  const targetPath = new URL(targetUrl).pathname;

  let html;
  let sourceUrl = targetUrl;
  let usedDepartmentRoute = Boolean(matchedDepartment);
  let usedServerPaging = true;
  const useMock = isMockMode() && !fetchImpl;

  if (useMock) {
    const loaded = await loadMockNoticeList(targetPath, targetUrl);
    html = loaded.html;
    sourceUrl = loaded.sourceUrl;
    if (loaded.fellBackToMain) {
      usedDepartmentRoute = false;
      usedServerPaging = false;
    }
  } else {
    const fetched = await withServiceSession(
      {
        service: 'notice',
        host: NOTICE_HOST,
        entryUrl: NOTICE_LIST_URL,
        paceKey: 'portal',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      ({ requestHtml }) => requestHtml(targetUrl, { referer: NOTICE_LIST_URL })
    );
    html = fetched.html;
    sourceUrl = fetched.url;
  }

  const parsed = parseNoticeListPage(html, { baseUrl: sourceUrl });
  if (
    !useMock
    && parsed.notices.length === 0
    && !parsed.pagination
    && !/xnReportContent|wp_news_w|webplus-list/i.test(html)
  ) {
    throw new CliError('UPSTREAM_CHANGED', 'www.jnu.edu.cn returned an unexpected notice list HTML structure.', {
      hint: 'Capture current traffic with `jnu-cli dev capture --service notice` and update the parser.'
    });
  }

  const deptFilter = !usedDepartmentRoute && department ? String(department).trim().toLowerCase() : null;
  const keyword = search ? String(search).trim().toLowerCase() : null;
  const filtered = parsed.notices.filter((item) => {
    if (deptFilter) {
      const deptHaystack = `${item.department ?? ''} ${item.departmentCode ?? ''}`.toLowerCase();
      if (!deptHaystack.includes(deptFilter)) return false;
    }
    if (keyword) {
      const haystack = `${item.title ?? ''} ${item.department ?? ''} ${item.departmentCode ?? ''}`.toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const sliced = usedServerPaging
    ? filtered.slice(0, limit)
    : filtered.slice((page - 1) * limit, (page - 1) * limit + limit);

  return {
    sourceUrl,
    page,
    ...(department ? { department } : {}),
    ...(matchedDepartment ? { resolvedDepartment: matchedDepartment } : {}),
    ...(keyword ? { search } : {}),
    ...(parsed.pagination ? { pagination: parsed.pagination } : {}),
    totalMatched: filtered.length,
    count: sliced.length,
    notices: sliced,
    ...(raw ? { raw: html } : {})
  };
}

export async function viewNotice({
  id,
  url,
  raw = false,
  state,
  fetchImpl,
  browserSsoImpl,
  persist = true
} = {}) {
  const target = resolveNoticeDetailTarget({ id, url });

  let html;
  let sourceUrl = target.fetchUrl;

  if (isMockMode() && !fetchImpl) {
    const rawEntry = await readMockRoute(`PORTAL GET ${target.pathname}`, {
      loginHint: LOGIN_HINT
    });
    html = typeof rawEntry === 'string' ? rawEntry : String(rawEntry?.html ?? '');
  } else {
    const fetched = await withServiceSession(
      {
        service: 'notice',
        host: NOTICE_HOST,
        entryUrl: NOTICE_LIST_URL,
        paceKey: 'portal',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      ({ requestHtml }) => requestHtml(target.fetchUrl, { referer: NOTICE_LIST_URL })
    );
    html = fetched.html;
    sourceUrl = fetched.url;
  }

  const detail = parseNoticeDetailHtml(html, { url: sourceUrl });
  if (!detail.title && !detail.content) {
    throw new CliError('UPSTREAM_CHANGED', 'Could not parse notice title or body from www.jnu.edu.cn page.', {
      hint: 'Verify the notice id/url or capture current traffic with `jnu-cli dev capture --service notice`.'
    });
  }

  return {
    sourceUrl,
    ...detail,
    id: detail.id ?? target.id,
    attachmentCount: detail.attachments.length,
    imageCount: detail.images.length,
    ...(raw ? { raw: html } : {})
  };
}

export async function downloadNoticeAttachment({
  id,
  url,
  index = 1,
  out,
  state,
  fetchImpl,
  browserSsoImpl,
  persist = true
} = {}) {
  const outText = out === undefined || out === null ? '' : String(out).trim();
  if (!outText) {
    throw invalidArgument('Missing --out <file-or-dir> for `jnu-cli notice download`.');
  }

  const hasId = id !== undefined && id !== null && String(id).trim() !== '';
  const hasUrl = url !== undefined && url !== null && String(url).trim() !== '';
  if (hasId && hasUrl) {
    throw invalidArgument('Pass either --id or --url, not both.', {
      hint: 'Use `--id <noticeId> [--index N] --out <path>` or `--url <attachmentUrl> --out <path>`.'
    });
  }
  if (!hasId && !hasUrl) {
    throw invalidArgument('Provide --id or --url to download a campus notice attachment.', {
      hint: 'Run `jnu-cli notice view --id <id>` first to inspect available attachments.'
    });
  }

  const attachmentIndex = Number(index ?? 1);
  if (!Number.isInteger(attachmentIndex) || attachmentIndex < 1) {
    throw invalidArgument(`Invalid --index "${index}". Pass a 1-based attachment index.`);
  }

  const detailTarget = hasId ? resolveNoticeDetailTarget({ id }) : null;
  const directTarget = hasUrl ? resolveNoticeAttachmentUrl(url) : null;

  let noticeMeta = null;
  let suggestedName = directTarget?.defaultName ?? null;
  let downloaded;

  const resolveAttachmentFromDetailHtml = (html, detailUrl) => {
    const detail = parseNoticeDetailHtml(html, { url: detailUrl });
    if (!detail.title && !detail.content) {
      throw new CliError('UPSTREAM_CHANGED', 'Could not parse notice title or body from www.jnu.edu.cn page.', {
        hint: 'Verify the notice id/url or capture current traffic with `jnu-cli dev capture --service notice`.'
      });
    }
    if (detail.attachments.length === 0) {
      throw new CliError('UPSTREAM_ERROR', 'This campus notice has no downloadable attachments.', {
        hint: detail.images.length > 0
          ? 'This notice has embedded images; run `jnu-cli notice view` and pass an image URL via `--url` if needed.'
          : 'Run `jnu-cli notice view` to inspect the notice content.',
        details: {
          id: detail.id ?? detailTarget.id,
          title: detail.title,
          imageCount: detail.images.length
        }
      });
    }
    if (attachmentIndex > detail.attachments.length) {
      throw invalidArgument(
        `Attachment --index ${attachmentIndex} is out of range (this notice has ${detail.attachments.length} attachment(s)).`,
        {
          attachments: detail.attachments.map((item, i) => ({ index: i + 1, name: item.name, url: item.url }))
        }
      );
    }
    const chosen = detail.attachments[attachmentIndex - 1];
    noticeMeta = {
      noticeId: detail.id ?? detailTarget.id,
      noticeTitle: detail.title,
      attachmentIndex,
      attachmentName: chosen.name
    };
    const attachmentTarget = resolveNoticeAttachmentUrl(chosen.url);
    suggestedName = chosen.name || attachmentTarget.defaultName;
    return { attachmentTarget, referer: detailUrl };
  };

  if (isMockMode() && !fetchImpl) {
    let target = directTarget;
    if (detailTarget) {
      const rawDetail = await readMockRoute(`PORTAL GET ${detailTarget.pathname}`, { loginHint: LOGIN_HINT });
      const html = typeof rawDetail === 'string' ? rawDetail : String(rawDetail?.html ?? '');
      ({ attachmentTarget: target } = resolveAttachmentFromDetailHtml(html, detailTarget.fetchUrl));
    }
    const rawFile = await readMockRoute(`PORTAL FILE ${target.pathname}`, { loginHint: LOGIN_HINT });
    downloaded = decodeMockFile(rawFile, target.fetchUrl);
  } else {
    downloaded = await withServiceSession(
      {
        service: 'notice',
        host: NOTICE_HOST,
        entryUrl: NOTICE_LIST_URL,
        paceKey: 'portal',
        paceMs: 400,
        loginHint: LOGIN_HINT,
        exactHostCookie: true,
        emptyBodyMeansAuthExpired: true,
        state,
        fetchImpl,
        browserSsoImpl,
        persist
      },
      async ({ requestHtml, requestBinary }) => {
        let target = directTarget;
        let referer = NOTICE_LIST_URL;
        if (detailTarget) {
          const fetchedDetail = await requestHtml(detailTarget.fetchUrl, { referer: NOTICE_LIST_URL });
          ({ attachmentTarget: target, referer } = resolveAttachmentFromDetailHtml(
            fetchedDetail.html,
            fetchedDetail.url
          ));
        }
        return requestBinary(target.fetchUrl, { referer });
      }
    );
  }

  const destPath = await resolveDownloadDestination(outText, {
    suggestedName,
    responseFileName: downloaded.fileName,
    sourceUrl: downloaded.url
  });
  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, downloaded.buffer);

  return {
    ...(noticeMeta ?? {}),
    sourceUrl: downloaded.url,
    file: destPath,
    fileName: basename(destPath),
    contentType: downloaded.contentType ?? null,
    bytes: downloaded.buffer.length
  };
}

function decodeMockFile(entry, url) {
  if (typeof entry === 'string') {
    return {
      buffer: Buffer.from(entry, 'utf8'),
      url,
      contentType: 'application/octet-stream',
      fileName: null
    };
  }
  const encoding = String(entry?.encoding ?? 'utf8').toLowerCase();
  const data = String(entry?.data ?? '');
  const buffer = encoding === 'base64' ? Buffer.from(data, 'base64') : Buffer.from(data, 'utf8');
  return {
    buffer,
    url,
    contentType: entry?.contentType ?? 'application/octet-stream',
    fileName: entry?.fileName ?? null
  };
}

async function resolveDownloadDestination(outText, { suggestedName, responseFileName, sourceUrl }) {
  const resolvedOut = resolve(outText);
  const trailingSlash = /[\\/]$/.test(outText);
  let isExistingDir = false;
  if (!trailingSlash) {
    try {
      isExistingDir = (await stat(resolvedOut)).isDirectory();
    } catch {
      isExistingDir = false;
    }
  }
  if (!trailingSlash && !isExistingDir) {
    return resolvedOut;
  }

  let urlBasename = '';
  try {
    urlBasename = decodeURIComponent(new URL(sourceUrl).pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    urlBasename = '';
  }
  const safeName = sanitizeDownloadFilename(suggestedName || responseFileName || urlBasename, {
    fallbackName: responseFileName || urlBasename || 'attachment',
    extensionSource: responseFileName || urlBasename
  });
  return join(resolvedOut, safeName);
}

async function loadMockNoticeList(targetPath, targetUrl) {
  try {
    const entry = await readMockRoute(`PORTAL GET ${targetPath}`, { loginHint: LOGIN_HINT });
    return {
      html: typeof entry === 'string' ? entry : String(entry?.html ?? ''),
      sourceUrl: targetUrl,
      fellBackToMain: false
    };
  } catch (error) {
    if (error?.code === 'UPSTREAM_ERROR' && targetPath !== '/tz/list.psp') {
      const entry = await readMockRoute('PORTAL GET /tz/list.psp', { loginHint: LOGIN_HINT });
      return {
        html: typeof entry === 'string' ? entry : String(entry?.html ?? ''),
        sourceUrl: NOTICE_LIST_URL,
        fellBackToMain: true
      };
    }
    throw error;
  }
}
