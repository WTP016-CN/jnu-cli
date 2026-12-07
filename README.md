# jnu-cli

[![CI](https://github.com/WTP016-CN/jnu-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/WTP016-CN/jnu-cli/actions/workflows/ci.yml)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

面向**暨南大学校园服务（本科教务系统、图书馆 OPAC、缴费系统与实验室安全管理系统）**的 Agent-Friendly 命令行工具与 AI Skill。真实接口采用“先抓包、后适配”，未录制接口会失败关闭并返回 `UPSTREAM_NOT_CAPTURED`，不会猜测接口。

把常用教务查询封装成稳定命令和结构化 JSON 输出，供人类终端或 Codex、Claude Code、Cursor 等 AI Agent 直接调用。**不收集账号密码**，通过本机浏览器完成统一身份认证后复用会话。

> 本项目由暨大学生个人开发维护，非官方工具。问题反馈与功能建议欢迎提交 [Issue](https://github.com/WTP016-CN/jnu-cli/issues)。

---

## 核心特性

- **登录走浏览器，日常查询走轻量 HTTP**：`auth login` 与 `silab login` 打开浏览器让你亲自完成统一身份认证，会话 Cookie 导出本机 `~/.jnu-cli/`（权限 `0600`）。已适配模块使用 Node.js 原生 `fetch` 查询，无需每次启动浏览器；未录制接口会返回 `UPSTREAM_NOT_CAPTURED`。
- **Agent 原生设计**：所有命令统一输出 `{ ok, command, data | error }`，错误码与退出码一一对应（`LOGIN_REQUIRED`、`UPSTREAM_CHANGED`、`NETWORK_ERROR` 等），无需解析自然语言报错。
- **配套 Agent Skill**：内置 [`skills/jnu-cli-skill/SKILL.md`](skills/jnu-cli-skill/SKILL.md)，定义命令路由、登录续期流程与隐私边界。
- **内置接口录制器**：`jnu-cli dev capture` 可在真实浏览器里录制 JSON XHR/fetch 响应；`dev import-har` 可转换浏览器导出的 HAR，方便安全扩展新模块。
- **离线契约测试**：通过 `JNU_BACKEND=mock` 驱动离线 Fixture 测试，无需联网或登录即可跑通全部单测。

---

## 安装与快速开始

环境要求：**Node.js >= 20**，本机已安装 Google Chrome 或 Microsoft Edge（或通过 Playwright 安装 Chromium），并处于校园网或已连接暨南大学 VPN。

### 1. 克隆并安装

```bash
git clone https://github.com/WTP016-CN/jnu-cli.git
cd jnu-cli
npm install
npm link        # 可选：将 jnu-cli 链接到全局 PATH
```

### 2. 安装给 AI Agent（可选）

```bash
npx skills add https://github.com/WTP016-CN/jnu-cli --skill jnu-cli-skill --global
```

### 3. 检查环境与登录

```bash
jnu-cli doctor
jnu-cli auth login
jnu-cli auth status
```

`auth login` 会弹出 Chrome/Edge 打开暨大教务入口 `https://jw.jnu.edu.cn/new/index.html`，页面自动跳转 ICAS/auth4 统一认证。请自行完成扫码或账号登录；CLI 检测到教务会话后保存 `.jnu.edu.cn` Cookie。

---

## 命令一览

命令状态分为五类：

- **可用**：本地命令或已验证登录、诊断与抓包工具可直接运行。
- **已适配并验证**：已完成真实抓包适配并在真实模式下验证通过。
- **已按抓包适配（待真实验证）**：已按抓包完成适配与离线契约测试，待真实模式逐项验证。
- **需抓包**：模块保留在命令表中，真实请求失败关闭并返回 `UPSTREAM_NOT_CAPTURED`。
- **已移除**：`cet`、`classroom`、`gym`、`lms`、`usc services`、`usc tasks` 无暨南大学对应系统，不再出现在命令表或帮助中。`fee unpaid` 属于 `fee.jnu.edu.cn` 交费大厅，继续保留。

| 模块 | 命令 | 说明 |
|---|---|---|
| 环境诊断 | `jnu-cli doctor [--offline]` | 可用：检查 Node 版本、Playwright、本地会话文件及 `jw.jnu.edu.cn` 连通性 |
| 认证管理 | `jnu-cli auth login [--browser chrome\|edge\|chromium]` | 可用：打开浏览器完成统一身份认证并保存教务会话 |
| | `jnu-cli auth status` | 可用：调用已验证的 `userDesktopInfo.json`（必要时回退 `getCurrentLocale.json`）检查教务会话 |
| | `jnu-cli auth refresh` | 可用：从浏览器 Profile 静默重新进入教务入口并续期会话 |
| | `jnu-cli auth logout` | 可用：清除本机保存的 `session.json` 与浏览器 Profile |
| 学期校历 | `jnu-cli term current [--term YYYY-N]` | 已适配并验证：查询当前学年学期与当前教学周 |
| 个人课表 | `jnu-cli course today [--date YYYY-MM-DD]` | 已适配并验证：查询今天或指定日期的课程安排 |
| | `jnu-cli course list [--term YYYY-N] [--week N] [--weekday 1..7]` | 已适配并验证：查询指定学期、教学周、星期的课表 |
| | `jnu-cli course export-ics [--week N \| --from-week M --to-week N] [--out a.ics]` | 已适配并验证：导出 RFC 5545 `.ics` 日历文件 |
| 成绩与学分 | `jnu-cli grade list [--term YYYY-N]` | 已适配并验证：查询学期成绩单与绩点汇总 |
| | `jnu-cli grade credits` | 需抓包：查询毕业学分修读进度与分数段分布（真实模式失败关闭） |
| 考试安排 | `jnu-cli exam weeks [--term YYYY-N]` | 已适配并验证：查询学期内设置的考试周 |
| | `jnu-cli exam list [--term YYYY-N] [--type 类别] [--week-id ID]` | 已适配并验证：查询考试科目、日期、时间、时长与考场地点 |
| | `jnu-cli exam deferred [--term YYYY-N] [--limit 20]` | 已按抓包适配（待真实验证）：查询缓考申请记录与申请开放配置 |
| 教务通知 | `jnu-cli notice list [--category all\|education\|college] [--search 关键词] [--limit 20]` | 需抓包：查询教务部与院系发布的通知公告（真实模式失败关闭） |
| 毕业审核 | `jnu-cli completion summary [--culture-type ID]` | 已按抓包适配（待真实验证）：查询学业完成情况与课程组修读学分 |
| | `jnu-cli completion courses [--category 代码] [--search 关键词]` | 需抓包：课程组明细接口尚未捕获（真实模式返回 `UPSTREAM_NOT_CAPTURED`） |
| 培养方案 | `jnu-cli program view [--program-id ID] [--category 分组] [--search 关键词]` | 已按抓包适配（待真实验证）：查看个人或指定培养方案与课程表 |
| | `jnu-cli program search [--name 方案名] [--grade 年级] [--college 学院] [--major 专业]` | 已按抓包适配（待真实验证）：检索全校培养方案列表 |
| 全校开课 | `jnu-cli catalog search [--term YYYY-N] [--name 课程] [--code 代码] [--teacher 教师] [--department 院系] [--campus 校区]` | 已按抓包适配（待真实验证）：检索全校开课课程 |
| 学籍信息 | `jnu-cli profile view` | 已按抓包适配（待真实验证）：查看脱敏后的个人学籍基本信息 |
| 网上评教 | `jnu-cli eval status [--term YYYY-N]` | 已按抓包适配（待真实验证）：查询网上评教批次完成情况与公告 |
| | `jnu-cli eval list [--term YYYY-N]` | 已按抓包适配（待真实验证）：查询待评教学问卷列表 |
| 图书检索 | `jnu-cli library search --query 关键词 [--field any\|title\|author\|isbn\|callno] [--lang zh\|en] [--campus 校区]` | 需抓包：免登录检索暨南大学图书馆（`lib.jnu.edu.cn`）馆藏书目与馆藏分布（真实模式失败关闭） |
| | `jnu-cli library holdings --doc 书目号 [--lang zh\|en] [--campus 校区] [--available]` | 需抓包：免登录查询指定书目的单册借阅状态与架位（真实模式失败关闭） |
| 交费大厅 | `jnu-cli fee unpaid` | 需抓包：查询暨南大学交费大厅（`fee.jnu.edu.cn`）个人待缴费用账单（真实模式失败关闭） |
| 实验室安全 | `jnu-cli silab login [--browser chrome\|edge\|chromium]` | 可用：打开浏览器登录实验室安全管理系统（`silab.jnu.edu.cn`），只保存会话 Cookie |
| | `jnu-cli silab status` | 可用：检查本地 SILab 会话是否已保存（不做网络探测） |
| 开发工具 | `jnu-cli dev capture [--url URL]` | 可用：打开浏览器录制 JSON XHR/fetch 响应，用于安全地分析新接口 |
| | `jnu-cli dev import-har --file <HAR> [--out <capture.json>]` | 可用：将浏览器导出的 HAR 转换为 capture JSON，并过滤非 JSON/非 XHR 响应 |

> **学期参数格式**：`YYYY-N`（其中 `YYYY` 为学年起始年份，例如 `2026-1` 表示 2026–2027 学年第一学期；同样兼容 `2026-2027-1`）。省略 `--term` 时默认查询当前学期。

---

## 输出示例

```bash
$ jnu-cli course today
```

```json
{
  "ok": true,
  "command": "course today",
  "data": {
    "term": "2026-1",
    "termLabel": "2026-2027 学年第一学期",
    "date": "2026-10-23",
    "week": 7,
    "currentWeek": 7,
    "weekday": 5,
    "weekdayName": "周五",
    "count": 2,
    "courses": [
      {
        "term": "2026-1",
        "week": 7,
        "weekday": 5,
        "weekdayName": "周五",
        "date": "2026-10-23",
        "startSection": 1,
        "endSection": 2,
        "sections": "1-2",
        "courseName": "数据结构与算法",
        "teacher": "张老师",
        "location": "番禺校区教学楼N201",
        "classCode": "202600001"
      }
    ]
  }
}
```

---

## 架构

```text
User / AI Agent
  -> jnu-cli CLI (src/main.js, structured JSON contract)
  -> Domain modules (term / course / grade / exam / eval / profile / catalog / program / completion / auth / doctor / dev)
  -> Pure parsers (src/parsers/*-parser.js)
  -> JwxtClient (src/lib/jwxt.js, Node fetch + CookieJar, ~/.jnu-cli/session.json)
  -> JNU systems after verified capture (jw.jnu.edu.cn / lib.jnu.edu.cn / ...)
```

完整返回格式与错误码说明见 [docs/cli-contract.md](docs/cli-contract.md)。

---

## 安全与合规边界

- **不碰密码**：CLI 从不读取或保存 NetID 账号密码。
- **不绕过验证**：不绕过统一身份认证、WebVPN、极验（Geetest）滑块、企业微信扫码、访问频率限制或校园网/VPN 限制。
- **失败关闭**：真实接口未完成验证抓包时返回 `UPSTREAM_NOT_CAPTURED`，不会猜测路径或参数继续请求。
- **只读与低频按需优先**：内置请求节流（`paceRequest`）与跨进程冷却锁（`enforceActionCooldown`），限制高频轮询、并发爬虫和自动重试循环。
- **本地隔离**：Cookie 与录制文件仅保存在 `~/.jnu-cli/`，已在 `.gitignore` 中排除，请勿手动提交或分享。

---

## 开发与测试

```bash
npm test
```

## 许可证

[MIT](LICENSE)
