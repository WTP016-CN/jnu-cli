---
name: jnu-cli-skill
description: Query and interact with Jinan University (JNU / 暨南大学) campus services via the local `jnu-cli` tool: unified auth (`icas.jnu.edu.cn`), academic services (`jw.jnu.edu.cn`, `jwxk.jnu.edu.cn`), service hall (`ehall.jnu.edu.cn`), unified portal (`info.jnu.edu.cn`), campus notices (`www.jnu.edu.cn`), holiday duty schedules (`webapi4.jnu.edu.cn/jqzb/`), student payment (`cw.jnu.edu.cn/fee/PayList.html`), campus network (`mynet.jnu.edu.cn`), Panyu Campus utility fee query (`pysd.jnu.edu.cn`), off-campus electronic resource remote access (`webvpn.jnu.edu.cn`), library discovery & OPAC (`lib.jnu.edu.cn` / `libjz.jnu.edu.cn`), and laboratory safety (`silab.jnu.edu.cn`). Reuses browser login sessions without handling passwords and strictly prohibits high-frequency access.
version: 0.3.0
license: MIT
---

# JNU Campus Services Skill (`jnu-cli`)

`jnu-cli` is the single source of truth. This skill tells the agent which command to run, how to handle its JSON output, and what safety/rate-limit rules must never be violated.

## Strict Anti-High-Frequency & Rate-Limit Rules (严禁高频访问限制)

- **严禁高频访问、轮询与抢课（NO High-Frequency Polling, Sniping, or Burst Loops）**：
  - 绝不允许通过 `while`/`for` 循环、定时脚本、后台高频轮询或并发请求连续调用任何 `jnu-cli` 命令（包括但不限于 `jwxk` 选课轮询/刷课、持续监控、自动重试、批量爬取图书馆或全校开课目录，或短时间内重复创建 `mynet pay` 缴费订单）。
  - 每次用户对话回合中，针对同一资源的查询最多执行 **1 次**；如需分页或跟进查询，单回合内总调用次数不得超过 **3 次**。
- **遇到限流立即熔断**：一旦任何命令返回 `error.code === "RATE_LIMITED"` 或 WAF 拦截提示，必须立即停止所有后续调用，不得重试。

## Security & Privacy Rules

- **Never** ask for the user's JNUID / unified-auth password, verification code, or cookie files.
- **Never** bypass unified authentication, CAPTCHA/slider verification, WAF, QR confirmation, rate limits, or campus-network access controls.
- Fail closed when a real upstream interface has not been verified through captured traffic; return `UPSTREAM_NOT_CAPTURED` instead of guessing endpoints or parameters.
- Run **one** browser login command (`auth login`, `silab login`) at a time.
- Every command outputs JSON `{ ok, command, data | error }`. Parse JSON; do not scrape prose.
- Treat grades, GPA, rank, student identifiers, and wallet balances as private: report only what the user asked for.

## Readiness & Login Flow

1. **Unified Auth & Automatic Single-Login SSO (`icas.jnu.edu.cn` -> all campus services)**:
   - Check status: `jnu-cli auth status`
   - If `loggedIn: false`, try `jnu-cli auth refresh` once; if it still returns `LOGIN_REQUIRED`, run `jnu-cli auth login` (opens `https://icas.jnu.edu.cn/cas/login`) and ask the user to complete login once in the opened browser window.
   - **Sandbox & Interactive Window Requirement (关键)**: `jnu-cli auth login`, `jnu-cli auth refresh`, `jnu-cli silab login`, and `jnu-cli dev capture` require network access to `*.jnu.edu.cn`, write access to `~/.jnu-cli/` (`profiles/` & `session.json`), and (for interactive login) a visible desktop Chrome/Edge window. Inside a restricted Agent sandbox, Chrome cannot lock `~/.jnu-cli/profiles/<browser>` and will fail immediately without opening a window (`PERMISSION_DENIED`). **Always run interactive login commands outside the sandbox** (requesting unsandboxed execution approval when supported, and waiting long enough for the user to finish signing in rather than killing the process on a short timeout); if the Agent environment cannot leave the sandbox or has no desktop GUI, ask the user to run `jnu-cli auth login` directly in their own local terminal and report back once done.
   - A single `jnu-cli auth login` grants automatic SSO across `jwxt`, `jwxk`, `ehall`, `info`, `fee`, `mynet`, `pysd`, `webvpn`, `notice`, `duty`, and `silab`: daily queries perform pure-HTTP CAS ticket exchange first, and for JS-only SPA services fall back once to silent headless SSO using the saved `CASTGC` (failing closed immediately if ICAS requires login, never bypassing auth/CAPTCHA, and caching host cookies/tokens in `session.json` so subsequent calls remain pure HTTP). Passing `--service <name>` to `auth login`/`auth refresh` is only needed as an optional override/fallback.
   - Verified/adapted query commands use captured endpoints (`term`, `course`, `grade list`, `exam`, `eval`, `jwxk rounds/selected/courses/detail` [strictly read-only], `notice list`, `notice view`, `notice download`, `duty list`, `duty view`, `profile`, `catalog`, `program`, `completion summary`, `ehall services`, `info home/categories/apps/detail/nav/news`, `fee unpaid/paid/orders`, `mynet status`, `mynet pay`, `pysd status/bill/trend/recharges` [strictly read-only], `webvpn status`, `webvpn resources`, `library search`), while uncaptured commands (`grade credits`, `completion courses`, `library holdings`) fail closed with `UPSTREAM_NOT_CAPTURED`.
2. **Course Selection (`jwxk.jnu.edu.cn`, Strictly Read-Only)**:
   - Adapted from captured Wisedu `xsxkapp` endpoints (`student/register.do`, `student/{xh}.do`, `elective/batch.do`, `student/xkxf.do`, `elective/volunteerResult.do`, `elective/courseResult.do`, `elective/publicCourse.do`, `elective/recommendedCourse.do`, `elective/programCourse.do`, `publicinfo/queryjxb.do`); awaiting real-mode verification.
   - Supports `auth login --service jwxk` (persists `jwxk` `token`/`studentCode` metadata in `session.json` without printing them) and direct-CAS pure-HTTP `student/register.do` token bootstrap, redacts student PII/tokens (`sanitizeJwxkRaw`), and enforces 500ms pacing (`paceKey: 'jwxk'`).
   - **Strictly read-only**: `jnu-cli` exposes ZERO course-selection/add/drop/volunteer mutation commands. NEVER poll, loop, or scrape `jwxk` endpoints.
3. **Unified Portal (`info.jnu.edu.cn`, 融合门户 / 统一门户)**:
   - Adapted from captured portal endpoints (`GET /init`, `GET /findList`, `POST /searchNew`, `POST /morePage`, `POST /getAppFromESById`, `GET /dm/nav/list`, `GET /news?key=...`); awaiting real-mode verification.
   - Supports direct CAS login (`jnu-cli auth login --service info` / `jnu-cli auth refresh --service info`) and automatic `CASTGC` ticket exchange with exact-host `SESSION` cookies, per-response `secretValue` DES-ECB payload decryption, `code === 101` -> `LOGIN_REQUIRED` mapping, pacing, and strict PII redaction. Example lookup flow: `jnu-cli info apps --keyword 教务` -> `jnu-cli info detail --id <appCode>`.
4. **Library Discovery & OPAC (图书馆检索)**:
   - No login is required. `jnu-cli library search` uses the captured `lib.jnu.edu.cn`「四海搜索」unified discovery endpoint (`POST /gateway/articlesearch/api/search/asset-search@4`). `jnu-cli library holdings` (`libjz.jnu.edu.cn/opac/search`) still requires captured OPAC traffic and fails closed in real mode.
5. **SILab (实验室安全管理系统 `silab.jnu.edu.cn`)**:
   - Shares unified `session.json` / `CASTGC`: `jnu-cli silab status` checks both `session.json` and legacy `silab-session.json` (filtering expired cookies and reporting `casSession` + exact-host SILab cookies without making uncaptured network probes).
   - `jnu-cli silab login` (optional fallback) hydrates saved `session.json` cookies before opening `https://silab.jnu.edu.cn` directly and syncs cookies back to `session.json` and `silab-session.json`.
6. **Student Payment & Campus Network (`cw.jnu.edu.cn/fee/...`, `mynet.jnu.edu.cn`, `pay.jnu.edu.cn`)**:
   - `jnu-cli fee unpaid`, `jnu-cli fee paid`, `jnu-cli fee orders`, `jnu-cli mynet status`, and `jnu-cli mynet pay` (both `--quote` and order submission -> `pay.jnu.edu.cn` QR via `renewSaveOrder`) are adapted from captured traffic and auto-exchange CAS tickets when `CASTGC` is saved. `mynet pay` enforces a 3-second cooldown lock (`rate-limit.json`); never invoke `mynet pay` repeatedly in a loop.
7. **Panyu Campus Utility Fee (`pysd.jnu.edu.cn`, 番禺校区新水电费查询系统, Strictly Read-Only)**:
   - Adapted from 10 captured read-only `POST /weoverview/overview/*.do` endpoints (`actInfo.do`, `subsidyInfo.do`, `priceInfo.do`, `billInfo.do`, `billMonthInfo.do`, `billYearTrend.do`, `dailyTrend.do`, `monthlyTrend.do`, `energyTrend.do`, `rechargeInfo.do`); awaiting real-mode verification.
   - Uses unified ICAS SSO via `https://pysd.jnu.edu.cn/weoverview/overview/index.do` (pure-HTTP direct-URL CAS ticket exchange via `withServiceSession` with `isAuthExpiredJson` retry, one-shot `silentBrowserSso` fallback, and `--service pysd` browser probe on `actInfo.do` with `PageTip` guard).
   - **Strictly read-only**: `jnu-cli` exposes ZERO recharge/payment mutations for `pysd`, enforces 350ms pacing, and strips the `rechargeInfo.do` `orderNo` `_<studentId>_<name>` suffix (plus sensitive PII keys) in both parsed output and `--raw` payloads. Note: zone `_2` is hot water and `_3` is cold water (`--type all|electricity|hot-water|cold-water`).
8. **Uncaptured systems**:
   - If any command returns `UPSTREAM_NOT_CAPTURED`, ask the user to run `jnu-cli dev capture` (or export a HAR and run `jnu-cli dev import-har --file <path>`), then adapt the module from the recorded traffic.
   - Never guess endpoints, and never bypass JNU unified authentication or campus-network access controls.

## Command Routing

| User intent | Command |
|---|---|
| Current academic year/semester and teaching week | `jnu-cli term current` |
| This week's timetable / a specific week or weekday | `jnu-cli course list [--term YYYY-N] [--week N] [--weekday 1..7]` |
| Today's or a specific date's classes | `jnu-cli course today [--date YYYY-MM-DD]` |
| Export timetable to `.ics` calendar | `jnu-cli course export-ics [--term YYYY-N] [--week N \| --from-week M --to-week N] [--campus 校区] [--alarm MINUTES] [--out schedule.ics]` |
| Semester grades, weighted GPA, and rank | `jnu-cli grade list [--term YYYY-N]` |
| Credit completion overview & score distribution | `jnu-cli grade credits` |
| Available exam weeks in a term | `jnu-cli exam weeks [--term YYYY-N]` |
| Exam schedule (all or filtered) | `jnu-cli exam list [--term YYYY-N] [--type "期末考试"\|"补考"\|"缓考"] [--week-id ID]` |
| Export exam schedule to `.ics` calendar | `jnu-cli exam export-ics [--term YYYY-N] [--type "期末考试"\|"补考"\|"缓考"] [--week-id ID] [--alarm MINUTES] [--out exams.ics]` |
| Deferred-exam applications (缓考申请) | `jnu-cli exam deferred [--term YYYY-N] [--limit 20]` |
| Campus portal notices list (需认证登录) | `jnu-cli notice list [--department 部门或代码] [--search 关键词] [--page 1] [--limit 20]` |
| Read full campus notice content & attachments | `jnu-cli notice view [--id ID \| --url URL]` |
| Download campus notice attachment or image | `jnu-cli notice download [--id ID [--index N] \| --url URL] --out PATH` |
| Holiday duty units & upload status (`webapi4.jnu.edu.cn/jqzb/`) | `jnu-cli duty list [--category 分类] [--search 关键词] [--available] [--page 1] [--limit 100]` |
| Holiday duty roster (staff, phones, mobiles, locations, leaders) | `jnu-cli duty view [--id 单位ID \| --unit 单位名称] [--teacher 姓名] [--date YYYY-MM-DD] [--search 关键词]` |
| Graduation credit completion audit | `jnu-cli completion summary [--culture-type ID]` / `jnu-cli completion courses [--category 代码] [--search 关键词]` *(course-detail view uncaptured; fails closed in real mode)* |
| Personal training program (个人培养方案) | `jnu-cli program view [--program-id ID] [--category 分组] [--search 关键词]` |
| Search university-wide training programs | `jnu-cli program search [--name 方案名] [--grade 年级] [--college 学院] [--major 专业] [--page 1] [--limit 20]` |
| Search university-wide course offerings | `jnu-cli catalog search [--term YYYY-N] [--name 课程名] [--code 课程代码] [--teacher 教师] [--department 院系] [--campus 校区]` |
| Course selection rounds & available tabs (read-only) | `jnu-cli jwxk rounds` |
| Selected / volunteer courses & credit summary (read-only) | `jnu-cli jwxk selected [--round-id ID]` |
| Search selectable courses by tab/campus/keyword (read-only) | `jnu-cli jwxk courses [--round-id ID] [--type TJKC\|FANKC\|XGXK\|QXKC] [--search 关键词] [--category 类别] [--campus 校区] [--page 1] [--limit 30]` |
| Teaching class detail, exam slots & enrollment limits (read-only) | `jnu-cli jwxk detail --class-id ID [--round-id ID]` |
| Online service hall student catalog (`ehall`) | `jnu-cli ehall services [--category 分类] [--search 关键词] [--limit 50]` |
| Unified portal home overview (`info.jnu.edu.cn`, frequent/recent apps & stats) | `jnu-cli info home` |
| Unified portal catalog taxonomy (service types, topics & unit groups) | `jnu-cli info categories [--section types\|topics\|units] [--search 关键词]` |
| Search/list unified portal systems & services (`info.jnu.edu.cn`) | `jnu-cli info apps [--keyword 关键词] [--type 信息系统] [--topic 教务/教学] [--dep 单位] [--page 1] [--limit 10]` |
| View portal app metadata, target URL & service guide | `jnu-cli info detail --id <appCode>` |
| List portal top or personal navigation links | `jnu-cli info nav [--type top\|personal]` |
| List portal news, notices, meetings & official documents | `jnu-cli info news [--category schoolNotice\|schoolNews\|academic\|weeklyMeeting\|officialDocument] [--limit N]` |
| Student academic record & profile | `jnu-cli profile view` |
| Teaching evaluation completion status | `jnu-cli eval status [--term YYYY-N]` |
| Pending teaching evaluation questionnaires | `jnu-cli eval list [--term YYYY-N]` |
| Search library books, journals & papers (`lib.jnu.edu.cn`) | `jnu-cli library search --query 关键词 [--field any\|title\|keyword\|author\|journal\|publisher\|callno\|doi] [--lang zh\|en] [--campus 校区] [--page 1] [--limit 20]` |
| Check per-copy on-shelf status & shelf location (`libjz.jnu.edu.cn`) | `jnu-cli library holdings --doc 书目号 [--lang zh\|en] [--campus 校区] [--available]` |
| List unpaid / all fee bills (`cw.jnu.edu.cn`) | `jnu-cli fee unpaid [--include-paid] [--page 1] [--limit 20]` |
| List paid fee records & receipts | `jnu-cli fee paid [--year YYYY] [--project-code 代码] [--page 1] [--limit 20]` |
| List fee payment order history | `jnu-cli fee orders [--status 状态] [--page 1] [--limit 20]` |
| Campus network status & expiration (`mynet`) | `jnu-cli mynet status` |
| Preview renewal fee or create payment QR | `jnu-cli mynet pay [--months 1..48] [--quote] [--qr-out path.svg]` |
| Panyu Campus utility balance, room subsidy & unit prices (`pysd.jnu.edu.cn`, read-only) | `jnu-cli pysd status` |
| Panyu Campus utility bill (current, historical month, or yearly breakdown, read-only) | `jnu-cli pysd bill [--month YYYY-MM \| --year YYYY] [--type all\|electricity\|hot-water\|cold-water]` |
| Panyu Campus utility usage trends (daily/monthly or historical month/year, read-only) | `jnu-cli pysd trend [--mode month\|year] [--month YYYY-MM \| --year YYYY] [--type all\|electricity\|hot-water\|cold-water]` |
| Panyu Campus utility recharge records (`pysd.jnu.edu.cn`, read-only, PII redacted) | `jnu-cli pysd recharges [--limit N]` |
| Off-campus remote access status (`webvpn.jnu.edu.cn`) | `jnu-cli webvpn status` |
| Search off-campus library & database links (`webvpn`) | `jnu-cli webvpn resources [--group 分组] [--search 关键词] [--limit 50]` |
| Authenticate with SILab | `jnu-cli silab login` |
| Check SILab session state | `jnu-cli silab status` |
| Record JNU endpoints / HTML / 3xx redirects | `jnu-cli dev capture [--url URL \| --service NAME] [--include-html]` |
| Convert a browser HAR into a capture file | `jnu-cli dev import-har --file <HAR> [--out <capture.json>] [--include-html]` |
| Environment / network diagnosis | `jnu-cli doctor` |
| Disconnect & wipe local session | `jnu-cli auth logout` |

Term format is `YYYY-N` where `YYYY` is the start year of the academic year (for example, `2026-1` means the first semester of 2026–2027; `2026-2027-1` is also accepted). Omit `--term` to query the current term.

## Error Handling (`error.code`)

- `LOGIN_REQUIRED` → run `jnu-cli auth refresh` / `jnu-cli auth login` (outside any restricted sandbox so Chrome can write `~/.jnu-cli` and open a login window; pass `--service <name>` or `jnu-cli silab login` only as a fallback if a specific service still asks for interactive login) and wait for the user.
- `PERMISSION_DENIED` → if triggered by `auth login`/`auth refresh`/`silab login`/`dev capture` on `~/.jnu-cli/profiles/...`, the command is likely running inside a restricted Agent sandbox; retry outside the sandbox (with user approval) or ask the user to run `jnu-cli auth login` in their local terminal. If triggered by an upstream HTTP 403, the account lacks permission or campus-network access for that endpoint.
- `UPSTREAM_NOT_CAPTURED` → the real JNU endpoint is not recorded yet; use `dev capture` or `dev import-har` with the user, and do not guess the API.
- `RATE_LIMITED` → **stop immediately**; do not retry or loop.
- `BROWSER_UNAVAILABLE` → tell the user to install Chrome/Edge or run `npx playwright install chromium`.
- `BROWSER_BUSY` → another `jnu-cli` browser window is open; wait or ask the user to close it.
- `NETWORK_ERROR` → remind the user to check network connectivity to JNU services (some services require the campus network).
- `UPSTREAM_CHANGED` → re-run once with `--raw` to inspect the raw payload, or use `jnu-cli dev capture` with the user to inspect current endpoints.
