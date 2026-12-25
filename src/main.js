import { createRequire } from 'node:module';

import { kebab, parseArgs } from './lib/args.js';
import { SERVICE_NAMES } from './lib/cas.js';
import { CliError, exitCodeFor, toErrorPayload } from './lib/errors.js';
import { withClient } from './lib/jwxt.js';
import * as auth from './modules/auth.js';
import * as catalog from './modules/catalog.js';
import * as completion from './modules/completion.js';
import * as course from './modules/course.js';
import * as dev from './modules/dev.js';
import { doctor } from './modules/doctor.js';
import * as duty from './modules/duty.js';
import * as ehall from './modules/ehall.js';
import * as evaluation from './modules/eval.js';
import * as exam from './modules/exam.js';
import * as fee from './modules/fee.js';
import * as grade from './modules/grade.js';
import * as info from './modules/info.js';
import * as jwxk from './modules/jwxk.js';
import * as library from './modules/library.js';
import * as mynet from './modules/mynet.js';
import * as notice from './modules/notice.js';
import * as profile from './modules/profile.js';
import * as program from './modules/program.js';
import * as pysd from './modules/pysd.js';
import * as silab from './modules/silab.js';
import { getTermInfo } from './modules/term.js';
import * as webvpn from './modules/webvpn.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

const COMMANDS = {
  'doctor': {
    summary: 'Check Node.js, Playwright, saved session, and JWXT reachability.',
    options: { offline: { type: 'boolean' }, json: { type: 'boolean' } },
    run: ({ options }) => doctor(options)
  },
  'auth login': {
    summary: 'Open JNU unified auth (icas.jnu.edu.cn), or open a --service URL directly so it auto-redirects to CAS.',
    options: {
      browser: { type: 'string', choices: ['chrome', 'edge', 'chromium'] },
      service: { type: 'string', choices: SERVICE_NAMES },
      timeout: { type: 'integer', min: 15, max: 900 },
      json: { type: 'boolean' }
    },
    run: ({ options }) => auth.login({
      browser: options.browser,
      service: options.service,
      timeoutMs: options.timeout ? options.timeout * 1000 : undefined
    })
  },
  'auth refresh': {
    summary: 'Silently renew the unified-auth session (or open a --service URL directly) from the saved browser profile.',
    options: {
      browser: { type: 'string', choices: ['chrome', 'edge', 'chromium'] },
      service: { type: 'string', choices: SERVICE_NAMES },
      json: { type: 'boolean' }
    },
    run: ({ options }) => auth.refresh(options)
  },
  'auth status': {
    summary: 'Check whether the saved unified-auth / JWXT session is currently active.',
    options: { json: { type: 'boolean' } },
    run: () => auth.status()
  },
  'auth logout': {
    summary: 'Delete the saved session and local jnu-cli browser profiles.',
    options: { json: { type: 'boolean' } },
    run: () => auth.logout()
  },
  'term current': {
    summary: 'Return the current academic term and teaching week from JWXT.',
    options: { term: { type: 'string' }, json: { type: 'boolean' } },
    run: ({ options }) => withClient((client) => getTermInfo(client, options))
  },
  'course list': {
    summary: 'List timetable courses for a term and teaching week (defaults to current).',
    options: {
      term: { type: 'string' },
      week: { type: 'integer', min: 1, max: 30 },
      weekday: { type: 'integer', min: 1, max: 7 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => course.listCourses(client, options))
  },
  'course today': {
    summary: "List courses on today's date (or --date YYYY-MM-DD) in the current term.",
    options: {
      date: { type: 'date' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => course.coursesOnDate(client, options))
  },
  'course export-ics': {
    summary: 'Export timetable courses for a week or week range as an iCalendar (.ics) file or string using JNU campus bell times.',
    options: {
      term: { type: 'string' },
      week: { type: 'integer', min: 1, max: 30 },
      fromWeek: { type: 'integer', min: 1, max: 30 },
      toWeek: { type: 'integer', min: 1, max: 30 },
      campus: { type: 'string' },
      alarm: { type: 'integer', min: 0, max: 10080 },
      out: { type: 'string' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => course.exportCoursesIcs(client, options))
  },
  'grade list': {
    summary: 'List course grades and computed weighted GPA for a term.',
    options: {
      term: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => grade.listGrades(client, options))
  },
  'grade credits': {
    summary: 'Return credit completion overview and score distribution.',
    options: { json: { type: 'boolean' } },
    run: () => withClient((client) => grade.creditSummary(client), { apps: [], skipBootstrap: true })
  },
  'exam weeks': {
    summary: 'List exam weeks configured for a term.',
    options: { term: { type: 'string' }, json: { type: 'boolean' } },
    run: ({ options }) => withClient((client) => exam.listExamWeeks(client, options), { apps: ['studentWdksapApp'] })
  },
  'exam list': {
    summary: 'List scheduled exams for a term (filterable by --type or --week-id).',
    options: {
      term: { type: 'string' },
      type: { type: 'string' },
      weekId: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => exam.listExams(client, options), { apps: ['studentWdksapApp'] })
  },
  'exam export-ics': {
    summary: 'Export scheduled exams for a term as an iCalendar (.ics) file or string.',
    options: {
      term: { type: 'string' },
      type: { type: 'string' },
      weekId: { type: 'string' },
      alarm: { type: 'integer', min: 0, max: 10080 },
      out: { type: 'string' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => exam.exportExamsIcs(client, options), { apps: ['studentWdksapApp'] })
  },
  'exam deferred': {
    summary: 'List deferred-exam applications (缓考申请记录) and application window config.',
    options: {
      term: { type: 'string' },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => exam.listDeferredExams(client, options), { apps: ['hksq'] })
  },
  'notice list': {
    summary: 'List JNU campus notices from www.jnu.edu.cn/tz/list.psp or a department column (requires unified-auth login).',
    options: {
      department: { type: 'string' },
      search: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 200 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => notice.listNotices(options)
  },
  'notice view': {
    summary: 'View full text, attachments, and image URLs for a JNU campus notice by --id or --url.',
    options: {
      id: { type: 'string' },
      url: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => notice.viewNotice(options)
  },
  'notice download': {
    summary: 'Download an attachment or image from www.jnu.edu.cn using the saved unified-auth session.',
    options: {
      id: { type: 'string' },
      url: { type: 'string' },
      index: { type: 'integer', min: 1, max: 100 },
      out: { type: 'string' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => notice.downloadNoticeAttachment(options)
  },
  'duty list': {
    summary: 'List JNU holiday duty units and upload status from webapi4.jnu.edu.cn/jqzb/ (requires unified-auth login).',
    options: {
      category: { type: 'string' },
      search: { type: 'string' },
      available: { type: 'boolean' },
      page: { type: 'integer', min: 1, max: 100 },
      limit: { type: 'integer', min: 1, max: 200 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => duty.listDutySchedules(options)
  },
  'duty view': {
    summary: 'View holiday duty roster (dates, staff, phones, mobiles, locations, leaders) for a unit by --id or --unit.',
    options: {
      id: { type: 'string' },
      unit: { type: 'string' },
      teacher: { type: 'string' },
      date: { type: 'date' },
      search: { type: 'string' },
      limit: { type: 'integer', min: 1, max: 500 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => duty.viewDutyRoster(options)
  },
  'jwxk rounds': {
    summary: 'List available course selection rounds from jwxk.jnu.edu.cn (read-only).',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => jwxk.listJwxkRounds(options)
  },
  'jwxk selected': {
    summary: 'List currently selected courses in jwxk.jnu.edu.cn (read-only).',
    options: {
      roundId: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => jwxk.listSelectedCourses(options)
  },
  'jwxk courses': {
    summary: 'List selectable courses in jwxk.jnu.edu.cn (read-only).',
    options: {
      roundId: { type: 'string' },
      type: { type: 'string' },
      search: { type: 'string' },
      category: { type: 'string' },
      campus: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 200 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => jwxk.listSelectableCourses(options)
  },
  'jwxk detail': {
    summary: 'View teaching class detail, schedule/exam slots, and enrollment limits in jwxk.jnu.edu.cn (read-only).',
    options: {
      classId: { type: 'string' },
      roundId: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => jwxk.getJwxkClassDetail(options)
  },
  'ehall services': {
    summary: 'List student-facing services from JNU Online Service Hall (ehall.jnu.edu.cn).',
    options: {
      category: { type: 'string' },
      search: { type: 'string' },
      limit: { type: 'integer', min: 1, max: 200 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => ehall.listEhallServices(options)
  },
  'info home': {
    summary: 'Show JNU unified portal home overview (frequent & recent apps, role tag, stats, banners) from info.jnu.edu.cn.',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.getInfoHome(options)
  },
  'info categories': {
    summary: 'List JNU unified portal service types, topics, and unit directory from info.jnu.edu.cn.',
    options: {
      section: { type: 'string', choices: ['types', 'topics', 'units'] },
      search: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.listInfoCategories(options)
  },
  'info apps': {
    summary: 'Search or browse JNU unified portal service & system catalog on info.jnu.edu.cn.',
    options: {
      keyword: { type: 'string' },
      type: { type: 'string' },
      topic: { type: 'string' },
      dep: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 200 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.listInfoApps(options)
  },
  'info detail': {
    summary: 'View service metadata, target URL, and guide items for a portal app by --id on info.jnu.edu.cn.',
    options: {
      id: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.getInfoDetail(options)
  },
  'info nav': {
    summary: 'List top or personal navigation links from JNU unified portal (info.jnu.edu.cn).',
    options: {
      type: { type: 'string', choices: ['top', 'personal'] },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.listInfoNav(options)
  },
  'info news': {
    summary: 'List campus notices, news, academic events, or weekly meetings from info.jnu.edu.cn.',
    options: {
      category: {
        type: 'string',
        choices: ['schoolNotice', 'schoolNews', 'academic', 'weeklyMeeting', 'officialDocument']
      },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => info.listInfoNews(options)
  },
  'completion summary': {
    summary: 'Show graduation credit completion rate and per-category credit breakdown.',
    options: {
      cultureType: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => completion.completionSummary(client, options), { apps: ['xywccx'] })
  },
  'completion courses': {
    summary: 'List courses under the graduation completion audit (filterable by --category or --search).',
    options: {
      cultureType: { type: 'string' },
      category: { type: 'string' },
      search: { type: 'string' },
      limit: { type: 'integer', min: 1, max: 500 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => completion.completionCourses(client, options), { apps: [], skipBootstrap: true })
  },
  'program view': {
    summary: 'View personal training program (个人培养方案) basic info, credit requirements, and course tables.',
    options: {
      programId: { type: 'string' },
      category: { type: 'string' },
      search: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => program.viewProgram(client, options), { apps: [] })
  },
  'program search': {
    summary: 'Search university-wide training programs (全校方案查询).',
    options: {
      name: { type: 'string' },
      grade: { type: 'string' },
      college: { type: 'string' },
      major: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => program.searchPrograms(client, options), { apps: ['qxfacx'] })
  },
  'catalog search': {
    summary: 'Search university-wide course offerings (全校开课课程) for a term.',
    options: {
      term: { type: 'string' },
      name: { type: 'string' },
      code: { type: 'string' },
      teacher: { type: 'string' },
      department: { type: 'string' },
      campus: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => catalog.searchCatalog(client, options), { apps: ['kcbcx'] })
  },
  'profile view': {
    summary: 'View redacted student academic record (我的学籍) from JWXT.',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => profile.viewProfile(client, options), { apps: ['xjxxbg'] })
  },
  'eval status': {
    summary: 'Check student teaching evaluation completion status (网上评教完成情况).',
    options: {
      term: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => evaluation.evalStatus(client, options), { apps: ['wspjyyapp'] })
  },
  'eval list': {
    summary: 'List pending teaching evaluation questionnaires (待评教学问卷).',
    options: {
      term: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => withClient((client) => evaluation.listEvaluations(client, options), { apps: ['wspjyyapp'] })
  },
  'library search': {
    summary: 'Search JNU Library unified discovery (lib.jnu.edu.cn 四海搜索: books, journals, papers, theses) without login.',
    options: {
      query: { type: 'string' },
      field: {
        type: 'string',
        choices: [
          'any',
          'title',
          'keyword',
          'subject',
          'author',
          'abstract',
          'organ',
          'series',
          'journal',
          'publisher',
          'callno',
          'discipline',
          'doi',
          'fund',
          'issn',
          'isbn'
        ]
      },
      lang: { type: 'string', choices: ['zh', 'en'] },
      campus: { type: 'string' },
      page: { type: 'integer', min: 1, max: 1000 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => library.searchLibrary(options)
  },
  'library holdings': {
    summary: 'Check per-copy loan status (on-shelf/due date), campus, shelf location, and call number for a book docNumber.',
    options: {
      doc: { type: 'string' },
      lang: { type: 'string', choices: ['zh', 'en'] },
      campus: { type: 'string' },
      available: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) =>
      library.getLibraryHoldings({
        doc: options.doc,
        lang: options.lang,
        campus: options.campus,
        availableOnly: Boolean(options.available)
      })
  },
  'fee unpaid': {
    summary: 'List fee bills (unpaid by default, or all with --include-paid) from https://cw.jnu.edu.cn/fee/PayList.html.',
    options: {
      includePaid: { type: 'boolean' },
      page: { type: 'integer', min: 1 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => fee.listUnpaidFees(options)
  },
  'fee paid': {
    summary: 'List paid fee records and e-receipt metadata from cw.jnu.edu.cn/fee/PayRecord.html.',
    options: {
      year: { type: 'integer', min: 2000, max: 2100 },
      projectCode: { type: 'string' },
      page: { type: 'integer', min: 1 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => fee.listPaidFees(options)
  },
  'fee orders': {
    summary: 'List student payment order history from cw.jnu.edu.cn/fee/OrderRecord.html.',
    options: {
      status: { type: 'string' },
      page: { type: 'integer', min: 1 },
      limit: { type: 'integer', min: 1, max: 100 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => fee.listFeeOrders(options)
  },
  'mynet status': {
    summary: 'Query campus network account status and expiration date (mynet.jnu.edu.cn).',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => mynet.getMynetStatus(options)
  },
  'mynet pay': {
    summary: 'Preview campus network renewal fee (--quote) or generate a pay.jnu.edu.cn payment order and QR code.',
    options: {
      months: { type: 'integer', min: 1, max: 48 },
      amount: { type: 'string' },
      quote: { type: 'boolean' },
      qrOut: { type: 'string' },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => mynet.createMynetPayment(options)
  },
  'pysd status': {
    summary: 'Query Panyu Campus utility account balance, room subsidy, and unit prices (番禺校区水电费账户余额、补贴与单价) from pysd.jnu.edu.cn.',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => pysd.getPysdStatus(options)
  },
  'pysd bill': {
    summary: 'Query Panyu Campus utility bills (番禺校区水电费账单: current month, --month YYYY-MM, or --year YYYY) from pysd.jnu.edu.cn.',
    options: {
      month: { type: 'string' },
      year: { type: 'string' },
      type: { type: 'string', choices: ['all', 'electricity', 'hot-water', 'cold-water'] },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => pysd.getPysdBill(options)
  },
  'pysd trend': {
    summary: 'Query Panyu Campus utility usage trends (番禺校区水电费用量趋势: daily/monthly or historical --month/--year) from pysd.jnu.edu.cn.',
    options: {
      mode: { type: 'string', choices: ['month', 'year'] },
      month: { type: 'string' },
      year: { type: 'string' },
      type: { type: 'string', choices: ['all', 'electricity', 'hot-water', 'cold-water'] },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => pysd.getPysdTrend(options)
  },
  'pysd recharges': {
    summary: 'List Panyu Campus utility recharge records (番禺校区水电费充值记录) from pysd.jnu.edu.cn.',
    options: {
      limit: { type: 'integer', min: 1, max: 500 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => pysd.listPysdRecharges(options)
  },
  'webvpn status': {
    summary: 'Query off-campus remote access system status and capabilities (webvpn.jnu.edu.cn).',
    options: {
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => webvpn.getWebvpnStatus(options)
  },
  'webvpn resources': {
    summary: 'List off-campus library and database resources available via webvpn.jnu.edu.cn.',
    options: {
      group: { type: 'string' },
      search: { type: 'string' },
      limit: { type: 'integer', min: 1, max: 500 },
      raw: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => webvpn.listWebvpnResources(options)
  },
  'silab login': {
    summary: 'Open silab.jnu.edu.cn directly (auto-redirects to icas.jnu.edu.cn) and save session cookies.',
    options: {
      browser: { type: 'string', choices: ['chrome', 'edge', 'chromium'] },
      timeout: { type: 'integer', min: 15, max: 900 },
      json: { type: 'boolean' }
    },
    run: ({ options }) =>
      silab.login({
        browser: options.browser,
        timeoutMs: options.timeout ? options.timeout * 1000 : undefined
      })
  },
  'silab status': {
    summary: 'Check whether SILab session cookies are saved locally (no network probe).',
    options: { json: { type: 'boolean' } },
    run: () => silab.status()
  },
  'dev capture': {
    summary: 'Open a JNU site (or --service target URL directly) and record JSON traffic (add --include-html for JNU HTML pages; auto-enabled for notice/duty).',
    options: {
      url: { type: 'string' },
      service: { type: 'string', choices: SERVICE_NAMES },
      includeHtml: { type: 'boolean' },
      browser: { type: 'string', choices: ['chrome', 'edge', 'chromium'] },
      json: { type: 'boolean' }
    },
    run: ({ options }) => dev.capture(options)
  },
  'dev import-har': {
    summary: 'Extract JSON XHR/fetch responses (add --include-html for JNU HTML pages) from a browser HAR.',
    options: {
      file: { type: 'string' },
      out: { type: 'string' },
      includeHtml: { type: 'boolean' },
      json: { type: 'boolean' }
    },
    run: ({ options }) => dev.importHar(options)
  }
};

export async function run(argv, { stdout = process.stdout } = {}) {
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    writeJson(stdout, { ok: true, command: 'version', data: { name: pkg.name, version: pkg.version } });
    return 0;
  }
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    const topic = argv.filter((arg) => !arg.startsWith('-') && arg !== 'help').join(' ');
    writeJson(stdout, { ok: true, command: 'help', data: buildHelp(topic) });
    return 0;
  }

  let commandKey = null;
  let rest = [];
  const twoWord = argv.slice(0, 2).join(' ');
  if (Object.hasOwn(COMMANDS, twoWord)) {
    commandKey = twoWord;
    rest = argv.slice(2);
  } else if (Object.hasOwn(COMMANDS, argv[0])) {
    commandKey = argv[0];
    rest = argv.slice(1);
  }

  if (!commandKey) {
    const error = new CliError('UNKNOWN_COMMAND', `Unknown command "${argv.slice(0, 2).join(' ')}".`, {
      hint: 'Run `jnu-cli --help` to see all supported commands.',
      details: { commands: Object.keys(COMMANDS) }
    });
    writeJson(stdout, { ok: false, command: argv.slice(0, 2).join(' ') || null, error: toErrorPayload(error) });
    process.exitCode = exitCodeFor(error.code);
    return process.exitCode;
  }

  const entry = COMMANDS[commandKey];
  try {
    const parsed = parseArgs(rest, entry.options);
    const data = await entry.run(parsed);
    writeJson(stdout, { ok: true, command: commandKey, data });
    return 0;
  } catch (error) {
    const payload = toErrorPayload(error);
    writeJson(stdout, { ok: false, command: commandKey, error: payload });
    process.exitCode = exitCodeFor(payload.code);
    return process.exitCode;
  }
}

function buildHelp(topic) {
  if (topic && COMMANDS[topic]) {
    return {
      command: topic,
      summary: COMMANDS[topic].summary,
      options: formatOptions(COMMANDS[topic].options)
    };
  }
  return {
    name: pkg.name,
    version: pkg.version,
    commands: Object.fromEntries(
      Object.entries(COMMANDS).map(([name, def]) => [name, { summary: def.summary, options: formatOptions(def.options) }])
    )
  };
}

function formatOptions(options = {}) {
  return Object.fromEntries(
    Object.entries(options)
      .filter(([key]) => key !== 'json')
      .map(([key, spec]) => [`--${kebab(key)}`, spec.choices ? `${spec.type} (${spec.choices.join('|')})` : spec.type])
  );
}

function writeJson(stream, payload) {
  stream.write(`${JSON.stringify(payload, null, 2)}\n`);
}
