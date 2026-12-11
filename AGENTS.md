# jnu-cli Agent & Contributor Guide

`jnu-cli` is an agent-friendly CLI for Jinan University campus services (`icas.jnu.edu.cn` unified auth, `jw.jnu.edu.cn`, `jwxk.jnu.edu.cn`, `ehall.jnu.edu.cn`, `www.jnu.edu.cn` portal pages, `cw.jnu.edu.cn/fee/PayList.html`, `mynet.jnu.edu.cn`, `webvpn.jnu.edu.cn` off-campus electronic resource remote access, `lib.jnu.edu.cn` library discovery / `libjz.jnu.edu.cn` OPAC, and `silab.jnu.edu.cn`).

## Current Progress

- Captured and verified JWXT & campus endpoints: role bootstrap (`changeAppRole`), current term (`cxdqxnxqhsygxnxq.do`), current week (`dqzc.do`), semester calendar (`cxxljc.do`), timetable (`xskcb.do`), grades (`xscjcx.do`), exam schedule (`studentWdksapApp` `dqxnxq.do`, `WdksapController/cxxsksap.do`), student profile (`xjxxbg` `cxxsjbxx.do`), university course catalog (`kcbcx` `dqxnxq.do`, `qxfbkccx.do`), training programs (`qxfacx` `qxpyfacxzl.do`, `jwpubapp/pyfa` `qxpyfacx.do`/`kzcx.do`/`kzkccx.do`), graduation completion summary (`xywccx` `cxdqxnxq.do`/`grpyfacx.do`/`cxscfa.do`/`cxscfakz.do`/`cxfakzyxxfgj.do`), deferred-exam applications (`hksq` `cxcs.do`/`hksqcx.do`), teaching evaluation (`wspjyyapp` `cxxtcs.do`/`cxxspjwcqk.do`/`ggcsts.do`/`cxdwpj.do`/`T_PJGL_PC_QUERY.do`), online service hall (`ehall.jnu.edu.cn` `POST /taskcenter/api/me/apps`, plus observed envelopes `POST /taskcenter/api/me/tasks/todo` & `POST /taskcenter/api/me/processes/cc`), student payment (`cw.jnu.edu.cn` `POST /fee/sf/Home/QueryFeeInfo`, `POST /fee/sf/Home/QueryPaidRecords`, `POST /fee/sf/home/GetOrderRecord`), campus network (`mynet.jnu.edu.cn` `GET /app/customer/servicerecord/list`, `GET /app/customer/networktype/info/{id}`, `POST /app/customer/servicerecord/renew` price quote, `POST /app/customer/servicerecord/renewSaveOrder` order submission), unified checkout (`pay.jnu.edu.cn/aggregate/*`), off-campus electronic resource remote access (`webvpn.jnu.edu.cn` `GET /user/info`, `GET /config`, `GET /user/portal_groups`), and library unified discovery (`lib.jnu.edu.cn` `POST /gateway/articlesearch/api/search/asset-search@4`).
- Verified adapted in real mode: `auth`, `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, and `exam list`.
- Adapted from captured JNU traffic (awaiting real-mode verification): `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`, `ehall services`, `fee unpaid`, `fee paid`, `fee orders`, `mynet status`, `mynet pay --quote`, `mynet pay` (order submission via `renewSaveOrder` -> `pay.jnu.edu.cn` QR), `webvpn status`, `webvpn resources`, and `library search`.
- Preserved but capture required: remaining uncaptured JWXT query commands (`grade credits`, `completion courses`—which fails closed specifically because the `xywccx` `kzkcxq` course-group detail endpoint has not been clicked/captured yet), plus authenticated portal pages (`notice list` on `www.jnu.edu.cn/tz/list.psp`, `duty list`/`view` on `www.jnu.edu.cn/2017sjgdwzbhz/list.psp`), `jwxk` (`rounds`/`selected`/`courses` read-only), and `library holdings` (`libjz.jnu.edu.cn/opac/search`). Their mock fixtures validate output contracts, while real requests fail closed with `UPSTREAM_NOT_CAPTURED`.
- Unified Auth & JNU conventions: `auth login` and `auth refresh` default to `https://icas.jnu.edu.cn/cas/login`, while `--service <name>`, `silab login` (`https://silab.jnu.edu.cn`), `dev capture --service <name>`, and `exchangeCasTicket` open target URLs directly so each site handles its own redirect to `icas.jnu.edu.cn` (never manually construct `icas.jnu.edu.cn` `?service=` redirect URLs). `withServiceSession` (`src/lib/http-session.js`) manages exact-host session detection, direct-CAS ticket exchange (`auth4.jnu.edu.cn` + `icas.jnu.edu.cn`), and paced JSON requests for `ehall.jnu.edu.cn` (`POST /taskcenter/api/me/apps`), `cw.jnu.edu.cn` (with pre-flight `GET /fee/passport/islogined` verification and empty-body `LOGIN_REQUIRED` mapping), `mynet.jnu.edu.cn` (with post-CAS `POST /app/sys/login` Shiro bootstrap), and `webvpn.jnu.edu.cn` (`GET /user/info`, `GET /config`, `GET /user/portal_groups`). `auth login --service` uses exact-host cookies plus service-specific probes (`userDesktopInfo.json`, `ehall.jnu.edu.cn/taskcenter/api/me/apps`, `cw.jnu.edu.cn/fee/passport/islogined`, `mynet.jnu.edu.cn/app/sys/menu/nav`, `webvpn.jnu.edu.cn/user/info`) and merges cookies into `session.json`. `resolveStudentId(client)` resolves JWXT student identity, `program view` switches `xywccx` -> `qxfacx` roles sequentially, `profile view` / `fee` / `mynet` / `webvpn` redact sensitive PII fields, and repository metadata (`package.json`, `README.md`, `LICENSE`) points to `WTP016-CN`.
- SILab: `silab login` (opens `https://silab.jnu.edu.cn` directly and lets it redirect to `icas.jnu.edu.cn`) and `silab status` are available; business queries are not implemented yet.
- Capture tooling: `dev capture` supports `--service <name>` and `--include-html` (recording JSON XHR/fetch responses, `text/plain` / empty-type non-auth `*.jnu.edu.cn` XHRs, `bodyUnavailable: true` metadata for XHRs whose body is evicted by immediate navigation, and opt-in `*.jnu.edu.cn` non-auth HTML pages and `3xx` redirects with sanitized `referer`/`postData`/`redirectLocation`); `dev import-har` converts browser HAR exports (with `--include-html`).
- Baseline validation: `npm test` passes 66/66; `node src/cli.js --help` and `node src/cli.js doctor --offline` pass.

## Roadmap

1. Verify the adapted commands (`profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`, `ehall services`, `fee unpaid`, `fee paid`, `fee orders`, `mynet status`, `mynet pay --quote`, `mynet pay`, `webvpn status`, `webvpn resources`, and `library search`) in real mode and promote them to verified.
2. Capture remaining uncaptured endpoints with `dev capture --include-html` or `dev import-har` (`completion courses` via `xywccx` `kzkcxq` detail view, `grade credits`, authenticated `www.jnu.edu.cn/tz/list.psp` & `www.jnu.edu.cn/2017sjgdwzbhz/list.psp`, `jwxk.jnu.edu.cn`, `libjz.jnu.edu.cn/opac/search` for `library holdings`, and `silab` business queries).
3. Scrape catalog entries from `info.jnu.edu.cn` and capture `stuit.jnu.edu.cn` endpoints when ready to implement planned modules.
4. Convert recordings into anonymized fixtures, adapt one module at a time without guessing endpoints, and run `npm test`.

## Design Principles

1. **Browser for unified login, plain HTTP for queries**: Playwright is only launched for `auth login`, `auth refresh`, `silab login`, and `dev capture`. Default login opens `https://icas.jnu.edu.cn/cas/login`; when targeting a specific system (`--service`, `silab login`, `dev capture`, or `exchangeCasTicket`), open the target site URL directly so it auto-redirects to `icas.jnu.edu.cn` itself (some systems reject manually constructed `icas.jnu.edu.cn` `?service=` links). Daily queries use Node.js `fetch` with tokens/cookies saved in `~/.jnu-cli/session.json` (`0600`).
2. **Structured JSON contract**: Every command writes `{ ok: true, command, data }` or `{ ok: false, command, error: { code, message, hint?, details? } }` to stdout and exits with a deterministic code (`0` ok, `2` usage/args, `3` auth, `4` upstream/permission/rate-limit, `5` network, `6` browser).
3. **Strict safety & anti-high-frequency boundary**:
   - Never ask for, accept, or store JNUID / unified-auth passwords.
   - Never bypass unified authentication, CAPTCHA/slider verification, WAF, QR login, rate limits, or campus-network access controls.
   - Fail closed when a real upstream interface has not been verified through captured traffic; return `UPSTREAM_NOT_CAPTURED` instead of guessing endpoints or parameters.
   - **Prohibit high-frequency access**: All HTTP requests pass through `src/lib/rate-limit.js` (`paceRequest` for in-process pacing and `enforceActionCooldown` for cross-process action cooldowns). Never implement high-frequency polling, burst scraping, or automated retry loops.
   - Never commit `session.json`, `rate-limit.json`, browser profiles, or `dev capture` output.

## Command Availability

- **Available**: `doctor`, `auth login`, `auth refresh`, `auth status`, `auth logout`, `silab login`, `silab status`, `dev capture`, and `dev import-har`.
- **Verified adapted**: `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, and `exam list` use captured JNU endpoints.
- **Adapted from captured JNU traffic (awaiting real-mode verification)**: `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`, `ehall services`, `fee unpaid`, `fee paid`, `fee orders`, `mynet status`, `mynet pay --quote`, `mynet pay` (order submission via `renewSaveOrder` -> `pay.jnu.edu.cn` QR), `webvpn status`, `webvpn resources`, and `library search`.
- **Capture required**: `grade credits`, `completion courses`, `notice list`, `duty list`, `duty view`, `jwxk rounds`, `jwxk selected`, `jwxk courses` (strictly read-only), and `library holdings` (`libjz.jnu.edu.cn/opac/search`) remain in the command table, but real requests fail closed with `UPSTREAM_NOT_CAPTURED` until the corresponding JNU endpoints are verified.

## Planned Systems (Documentation Only — Not Implemented Yet)

- **学生工作管理系统 (`https://stuit.jnu.edu.cn`)**: Enters via `icas.jnu.edu.cn` unified authentication. Student role menu exposes 17 modules:
  - 学生基本信息管理、综合测评、获奖记录、奖助学金管理、荣誉称号管理、成绩管理、综合查询、违纪处分、缓交学费、减免学费、困难认定、学习教育经历、诚信认定、国情教育研习营申…、社会资助、勤工助学、助学贷款。
- **融合门户 (`https://info.jnu.edu.cn`)**: Enters via `icas.jnu.edu.cn` unified authentication. Planned integration will extract the system catalog entries displayed on the portal and add corresponding modules once captured.

## Repository Layout

- `src/cli.js`: binary entrypoint.
- `src/main.js`: declarative command table (`COMMANDS`) and JSON output envelope.
- `src/lib/`: `jwxt.js` (HTTP + mock client), `http-session.js` (shared direct-CAS service HTTP client for `ehall.jnu.edu.cn`, `cw.jnu.edu.cn`, `mynet.jnu.edu.cn` & `webvpn.jnu.edu.cn`), `cas.js` (ICAS SSO redirects & ticket exchange), `qrcode.js` (pure-JS QR generator), `html.js`, `mock.js`, `rate-limit.js` (pacing & cooldown lock), `cookies.js`, `state.js`, `browser.js`, `args.js`, `errors.js`, `paths.js`, `not-captured.js`.
- `src/modules/`: one file per domain (`auth`, `term`, `course`, `grade`, `exam`, `eval`, `notice`, `duty`, `completion`, `program`, `catalog`, `profile`, `jwxk`, `ehall`, `library`, `fee`, `mynet`, `webvpn`, `silab`, `doctor`, `dev`).
- `src/parsers/`: pure functions that turn raw upstream payloads into stable JSON shapes.
- `skills/jnu-cli-skill/SKILL.md`: agent operating instructions and anti-high-frequency rules.
- `tests/`: `node --test` unit and contract tests backed by `JNU_BACKEND=mock`.

## Verification

Run `npm test` before every commit. All tests must pass offline via `JNU_BACKEND=mock`.
