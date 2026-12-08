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
| `5` | `NETWORK_ERROR` | Cannot reach the required JNU service (campus network or JNU VPN may be required) |
| `6` | `BROWSER_UNAVAILABLE`, `BROWSER_BUSY`, `BACKEND_UNAVAILABLE` | Local browser / Playwright issue |

## Command Availability

The command table distinguishes five availability states:

- **Available**: `doctor`, `auth login`, `auth refresh`, `auth status`, `auth logout`, `silab login`, `silab status`, `dev capture`, and `dev import-har`.
- **Verified adapted**: `term current`, `course list`, `course today`, `course export-ics`, `grade list`, `exam weeks`, and `exam list`.
- **Adapted from captured JNU traffic (awaiting real-mode verification)**: `profile view`, `catalog search`, `program view`, `program search`, `completion summary`, `exam deferred`, `eval status`, `eval list`, `fee unpaid`, `fee paid`, `fee orders`, `mynet status`, `mynet pay --quote`, and `mynet pay` (order submission via `renewSaveOrder` -> `pay.jnu.edu.cn` QR).
- **Capture required**: `grade credits`, `completion courses`, `notice list`, `duty list`, `duty view`, `jwxk rounds`, `jwxk selected`, `jwxk courses` (read-only), `ehall services`, `library search`, and `library holdings` remain implemented, but real requests fail closed with `UPSTREAM_NOT_CAPTURED` until their JNU endpoints have been verified through captured traffic.
- **Removed**: `cet`, `classroom`, `gym`, `lms`, `usc services`, and `usc tasks` have no corresponding JNU system and are not registered in `COMMANDS`. `fee unpaid`, `fee paid`, and `fee orders` belong to `cw.jnu.edu.cn/fee/...`.

`UPSTREAM_NOT_CAPTURED` is a hard stop. Do not guess endpoints, parameters, or
response shapes, and do not bypass JNU unified authentication, WebVPN,
verification challenges, rate limits, or campus-network access controls.

## Term Format

`--term` accepts:
- `current` (default when omitted)
- `YYYY-N`, where `YYYY` is the start year of the academic year (`2026-1` = 2026–2027 学年第一学期, `2025-2` = 2025–2026 学年第二学期)
- `YYYY-YYYY-N` (`2026-2027-1`), automatically normalized to `YYYY-N`

## Authentication

`auth login` and `auth refresh` open `https://icas.jnu.edu.cn/cas/login` by default; when `--service <name>` is passed (or during `silab login` / `dev capture --service <name>`), the browser navigates directly to that service's target URL so the site itself redirects to `icas.jnu.edu.cn` when needed (never manually wrapping `icas.jnu.edu.cn` `?service=` links). The CLI never fills or stores credentials.

`auth status` uses only these verified endpoints:

- `GET https://jw.jnu.edu.cn/jsonp/userDesktopInfo.json?type=`
- fallback: `GET https://jw.jnu.edu.cn/jsonp/getCurrentLocale.json`

Both are exempt from the `UPSTREAM_NOT_CAPTURED` guard for authentication
verification. All other uncaptured academic endpoints remain guarded.
