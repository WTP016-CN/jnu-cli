# jnu-cli Agent & Contributor Guide

`jnu-cli` is an agent-friendly CLI for Jinan University campus services (`jw.jnu.edu.cn`, `lib.jnu.edu.cn` OPAC, `fee.jnu.edu.cn`, and `silab.jnu.edu.cn`).

## Current Progress

- Migration baseline committed as `da2fe20`: package, binary, config directory, environment variables, docs, skill, and tests were renamed from `sysu-cli` to `jnu-cli`. No `SYSU_*` compatibility aliases are retained.
- Captured and verified JWXT endpoints: role bootstrap (`changeAppRole`), current term (`cxdqxnxqhsygxnxq.do`), current week (`dqzc.do`), semester calendar (`cxxljc.do`), timetable (`xskcb.do`), grades (`xscjcx.do`), exam schedule (`studentWdksapApp` `dqxnxq.do`, `WdksapController/cxxsksap.do`), student profile (`xjxxbg` `cxxsjbxx.do`), university course catalog (`kcbcx` `dqxnxq.do`, `qxfbkccx.do`), training programs (`qxfacx` `qxpyfacxzl.do`, `jwpubapp/pyfa` `qxpyfacx.do`/`kzcx.do`/`kzkccx.do`), graduation completion summary (`xywccx` `cxdqxnxq.do`/`grpyfacx.do`/`cxscfa.do`/`cxscfakz.do`/`cxfakzyxxfgj.do`), deferred-exam applications (`hksq` `cxcs.do`/`hksqcx.do`), and teaching evaluation (`wspjyyapp` `cxxtcs.do`/`cxxspjwcqk.do`/`ggcsts.do`/`cxdwpj.do`/`T_PJGL_PC_QUERY.do`).
- Verified adapted in real mode: `auth`, `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, and `exam list`.
- Adapted from captured JNU traffic (awaiting real-mode verification): `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, and `eval list`.
- Preserved but capture required: remaining uncaptured JWXT query commands (`grade credits`, `completion courses`—which fails closed specifically because the `xywccx` `kzkcxq` course-group detail endpoint has not been clicked/captured yet—`cet`, `notice`) plus `library search`, `library holdings`, and `fee unpaid`. Their mock fixtures still validate output contracts, but real requests fail closed until the corresponding JNU endpoints are captured and adapted.
- Removed: `classroom`, `gym`, `lms`, `usc services`, and `usc tasks` have no corresponding JNU system. `fee unpaid` belongs to `fee.jnu.edu.cn`, not USC.
- JNU client conventions & metadata: `resolveStudentId(client)` in `src/lib/jwxt.js` resolves student identity, `program view` switches `xywccx` -> `qxfacx` roles sequentially to avoid overwriting app-scoped role cookies, `profile view` redacts sensitive PII fields, and repository metadata (`package.json`, `README.md`, `LICENSE`) points to `WTP016-CN`.
- SILab: `silab login` and `silab status` are available; business queries are not implemented yet.
- Capture tooling: `dev capture` records JSON XHR/fetch responses with sanitized `referer` and `postData`; `dev import-har` converts browser HAR exports.
- Baseline validation: `npm test` passes 50/50; `node src/cli.js --help` and `node src/cli.js doctor --offline` pass.

## Roadmap

1. Verify the 8 newly adapted commands (`profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`) in real mode and promote them to verified.
2. Capture remaining uncaptured endpoints with `dev capture` or `dev import-har` (`completion courses` via `xywccx` `kzkcxq` detail view, `grade credits`, `cet`, `notice`, `library`, `fee`, and `silab` business queries).
3. Convert recordings into anonymized fixtures, adapt one module at a time without guessing endpoints, and run `npm test`.

## Design Principles

1. **Browser for login, plain HTTP for queries**: Playwright is only launched for `auth login`, `auth refresh`, `silab login`, and `dev capture`. Daily queries use Node.js `fetch` with tokens/cookies saved in `~/.jnu-cli/session.json` (`0600`).
2. **Structured JSON contract**: Every command writes `{ ok: true, command, data }` or `{ ok: false, command, error: { code, message, hint?, details? } }` to stdout and exits with a deterministic code (`0` ok, `2` usage/args, `3` auth, `4` upstream/permission/rate-limit, `5` network, `6` browser).
3. **Strict safety & anti-high-frequency boundary**:
   - Never ask for, accept, or store NetID passwords.
   - Never bypass unified authentication, WebVPN, Geetest slider verification, Safeline WAF, WeCom QR login, rate limits, or campus-network / VPN access controls.
   - Fail closed when a real upstream interface has not been verified through captured traffic; return `UPSTREAM_NOT_CAPTURED` instead of guessing endpoints or parameters.
   - **Prohibit high-frequency access**: All HTTP requests pass through `src/lib/rate-limit.js` (`paceRequest` for in-process pacing and `enforceActionCooldown` for cross-process action cooldowns). Never implement high-frequency polling, burst scraping, or automated retry loops.
   - Never commit `session.json`, `rate-limit.json`, browser profiles, or `dev capture` output.

## Command Availability

- **Available**: `doctor`, `auth login`, `auth refresh`, `auth status`, `auth logout`, `silab login`, `silab status`, `dev capture`, and `dev import-har`.
- **Verified adapted**: `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, and `exam list` use captured JNU endpoints.
- **Adapted from captured JNU traffic (awaiting real-mode verification)**: `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, and `eval list`.
- **Capture required**: `grade credits`, `completion courses`, `cet`, `notice`, `library search`, `library holdings`, and `fee unpaid` remain in the command table, but real requests fail closed with `UPSTREAM_NOT_CAPTURED` until the corresponding JNU endpoints are verified.
- **Removed**: `classroom`, `gym`, `lms`, `usc services`, and `usc tasks` have no corresponding JNU system and are not part of the command table. `fee unpaid` belongs to `fee.jnu.edu.cn`, not USC, and remains supported.

## Repository Layout

- `src/cli.js`: binary entrypoint.
- `src/main.js`: declarative command table (`COMMANDS`) and JSON output envelope.
- `src/lib/`: `jwxt.js` (HTTP + mock client), `rate-limit.js` (pacing & cooldown lock), `cookies.js`, `state.js`, `browser.js`, `args.js`, `errors.js`, `paths.js`, `not-captured.js`.
- `src/modules/`: one file per domain (`auth`, `term`, `course`, `grade`, `exam`, `eval`, `cet`, `notice`, `completion`, `program`, `catalog`, `profile`, `library`, `fee`, `silab`, `doctor`, `dev`).
- `src/parsers/`: pure functions that turn raw upstream payloads into stable JSON shapes.
- `skills/jnu-cli-skill/SKILL.md`: agent operating instructions and anti-high-frequency rules.
- `tests/`: `node --test` unit and contract tests backed by `JNU_BACKEND=mock`.

## Verification

Run `npm test` before every commit. All tests must pass offline via `JNU_BACKEND=mock`.
