# CLI Contract (`jnu-cli`)

Every invocation prints a single JSON object to `stdout`. Diagnostic progress (such as `auth login` browser prompts) goes to `stderr`.

## Success Envelope

```json
{
  "ok": true,
  "command": "course today",
  "data": { ... }
}
```

## Error Envelope & Exit Codes

```json
{
  "ok": false,
  "command": "course list",
  "error": {
    "code": "LOGIN_REQUIRED",
    "message": "No saved JNU session was found.",
    "hint": "Run `jnu-cli auth refresh` ... or `jnu-cli auth login` ..."
  }
}
```

| Exit code | `error.code` | Meaning |
|---|---|---|
| `0` | — | Success |
| `2` | `UNKNOWN_COMMAND`, `INVALID_ARGUMENT` | CLI usage error; fix arguments and do not retry blindly |
| `3` | `LOGIN_REQUIRED`, `AUTH_LOGIN_INCOMPLETE`, `AUTH_LOGIN_TIMEOUT` | Session missing or expired; run `auth refresh` or `auth login` |
| `4` | `PERMISSION_DENIED`, `RATE_LIMITED`, `UPSTREAM_ERROR`, `UPSTREAM_CHANGED`, `UPSTREAM_NOT_CAPTURED` | Upstream rejected, rate-limited, changed, or has not yet been captured; capture the endpoint before continuing |
| `5` | `NETWORK_ERROR` | Cannot reach the required JNU service (campus network access may be required) |
| `6` | `BROWSER_UNAVAILABLE`, `BROWSER_BUSY`, `BACKEND_UNAVAILABLE` | Local browser / Playwright issue |

## Command Availability

The command table distinguishes four availability states:

- **Available**: `doctor`, `auth login`, `auth refresh`, `auth status`, `auth logout`, `silab login`, `silab status`, `dev capture`, and `dev import-har`.
- **Verified adapted**: `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, `exam list`, `notice list`, and `notice view`.
- **Adapted from captured JNU traffic (awaiting real-mode verification)**: `exam export-ics` (reuses verified `exam list` endpoints), `notice download` (reuses verified `www.jnu.edu.cn` notice session), `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`, `jwxk rounds`, `jwxk selected`, `jwxk courses`, `jwxk detail` (strictly read-only), `duty list`, `duty view`, `ehall services`, `info home`, `info categories`, `info apps`, `info detail`, `info nav`, `info news`, `fee unpaid`, `fee paid`, `fee orders`, `mynet status`, `mynet pay --quote`, `mynet pay` (order submission via `renewSaveOrder` -> `pay.jnu.edu.cn` QR), `pysd status`, `pysd bill`, `pysd trend`, `pysd recharges` (strictly read-only), `webvpn status`, `webvpn resources`, and `library search`.
- **Capture required**: `grade credits`, `completion courses`, and `library holdings` (`libjz.jnu.edu.cn/opac/search`) remain implemented, but real requests fail closed with `UPSTREAM_NOT_CAPTURED` until their JNU endpoints have been verified through captured traffic.

`UPSTREAM_NOT_CAPTURED` is a hard stop. Do not guess endpoints, parameters, or
response shapes, and do not bypass JNU unified authentication,
verification challenges, rate limits, or campus-network access controls.

## Term Format

`--term` accepts:
- `current` (default when omitted)
- `YYYY-N`, where `YYYY` is the start year of the academic year (`2026-1` = 2026–2027 学年第一学期, `2025-2` = 2025–2026 学年第二学期)
- `YYYY-YYYY-N` (`2026-2027-1`), automatically normalized to `YYYY-N`

## Authentication

A single `jnu-cli auth login` (opening `https://icas.jnu.edu.cn/cas/login`) establishes unified ICAS SSO across `jwxt`, `jwxk`, `ehall`, `info`, `fee`, `mynet`, `pysd`, `webvpn`, `notice`, `duty`, and `silab` automatically. Daily queries attempt pure-HTTP direct-URL CAS ticket exchange first using the saved `CASTGC` in `~/.jnu-cli/session.json` (`0600`). If a JS-only SPA service cannot complete pure-HTTP exchange (for example, a static shell requiring client-side JS bootstrap), `jnu-cli` falls back once to silent headless SSO using the saved `CASTGC` (hydrating valid `*.jnu.edu.cn` cookies into the browser context, failing closed immediately if `icas.jnu.edu.cn` shows a login form, never bypassing auth or CAPTCHA, and caching host cookies/tokens in `session.json` so subsequent calls stay pure HTTP).

`--service <name>` on `auth login` / `auth refresh` (as well as `silab login` and `dev capture --service <name>`) remains available as an optional targeted override or fallback: the browser navigates directly to that service's target URL so the site itself redirects to `icas.jnu.edu.cn` when needed (never manually wrapping `icas.jnu.edu.cn` `?service=` links). The CLI never fills or stores credentials.

For `jwxk.jnu.edu.cn`, `auth login --service jwxk` and `auth refresh --service jwxk` detect authentication via `sessionStorage`/`localStorage` `token` (or exact-host session cookies + `student/{xh}.do` verification) and persist non-printed `jwxk` metadata (`{ token, studentCode, savedAt }`) inside `~/.jnu-cli/session.json` (`0600`), preserved when logging into other services. `jwxk` commands (`rounds`, `selected`, `courses`, `detail`) also support pure-HTTP direct-CAS bootstrap via `student/register.do`, enforce strictly read-only queries (zero add/drop/volunteer endpoints), apply 500ms pacing (`paceRequest`), and redact student PII/tokens from output and `--raw` payloads.

For `info.jnu.edu.cn` (融合门户 / 统一门户), `auth login --service info` and `auth refresh --service info` navigate directly to `https://info.jnu.edu.cn/` (redirecting via `auth4.jnu.edu.cn` -> `icas.jnu.edu.cn`) and verify the exact-host `SESSION` cookie via `GET /init`. Portal commands (`info home`, `info categories`, `info apps`, `info detail`, `info nav`, `info news`) exchange CAS tickets automatically when `CASTGC` is present, decrypt encrypted response payloads via the per-response `secretValue` header (`des-ede3-ecb` with `K||K||K`), map `code === 101` to `LOGIN_REQUIRED` (exit `3`), apply pacing (`paceRequest`), and redact personal/maintainer PII from default output and `--raw` payloads.

For `pysd.jnu.edu.cn` (番禺校区新水电费查询系统), `auth login --service pysd` and `auth refresh --service pysd` navigate directly to `https://pysd.jnu.edu.cn/weoverview/overview/index.do` (auto-redirecting to `icas.jnu.edu.cn`), verify that `PageTip` is empty, and probe `POST /weoverview/overview/actInfo.do` for `{ success: true, data: { ... } }` in `src/lib/browser-sso.js`. Utility commands (`pysd status`, `pysd bill [--month YYYY-MM | --year YYYY] [--type all|electricity|hot-water|cold-water]`, `pysd trend [--mode month|year] [--month YYYY-MM | --year YYYY] [--type all|electricity|hot-water|cold-water]`, `pysd recharges [--limit N]`) are strictly read-only across the 10 captured `POST /weoverview/overview/*.do` endpoints (`actInfo.do`, `subsidyInfo.do`, `priceInfo.do`, `billInfo.do`, `billMonthInfo.do`, `billYearTrend.do`, `dailyTrend.do`, `monthlyTrend.do`, `energyTrend.do`, `rechargeInfo.do`), run via `withServiceSession` (pure-HTTP direct-URL CAS exchange first, `emptyBodyMeansAuthExpired: true`, `isAuthExpiredJson` one-shot CAS retry on HTTP 200 `success === false` auth-like `reason`/`code === 401`, and one-shot `silentBrowserSso` fallback), apply 350ms pacing (`paceRequest`), and strip `rechargeInfo.do` `orderNo` `_<studentId>_<name>` suffixes (along with sensitive PII keys) in both parsed output and `--raw` payloads.

`auth status` uses only these verified endpoints:

- `GET https://jw.jnu.edu.cn/jsonp/userDesktopInfo.json?type=`
- fallback: `GET https://jw.jnu.edu.cn/jsonp/getCurrentLocale.json`

Both are exempt from the `UPSTREAM_NOT_CAPTURED` guard for authentication
verification. All other uncaptured academic endpoints remain guarded.
