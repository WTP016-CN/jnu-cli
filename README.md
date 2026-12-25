# jnu-cli

[![CI](https://github.com/WTP016-CN/jnu-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/WTP016-CN/jnu-cli/actions/workflows/ci.yml)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

面向**暨南大学校园服务（统一身份认证 `icas.jnu.edu.cn`、本科教务 `jw.jnu.edu.cn`、选课 `jwxk.jnu.edu.cn`、网上服务大厅 `ehall.jnu.edu.cn`、融合门户 `info.jnu.edu.cn`、校内通知 `www.jnu.edu.cn`、假期值班表 `webapi4.jnu.edu.cn/jqzb/`、学生缴费 `cw.jnu.edu.cn`、校园网 `mynet.jnu.edu.cn`、番禺校区新水电费查询 `pysd.jnu.edu.cn`、校外访问系统 `webvpn.jnu.edu.cn`、图书馆四海搜索 `lib.jnu.edu.cn` 与实验室安全 `silab.jnu.edu.cn`）**的 Agent-Friendly 命令行工具与 AI Skill。真实接口采用“先抓包、后适配”，未录制接口会失败关闭并返回 `UPSTREAM_NOT_CAPTURED`，不会猜测接口。

把常用教务查询封装成稳定命令和结构化 JSON 输出，供人类终端或 Codex、Claude Code、Cursor 等 AI Agent 直接调用。**不收集账号密码**，通过本机浏览器完成统一身份认证后复用会话。

> 本项目由暨大学生个人开发维护，非官方工具。问题反馈与功能建议欢迎提交 [Issue](https://github.com/WTP016-CN/jnu-cli/issues)。

**根据[NoodleStormno/sysu-cli](https://github.com/NoodleStormno/sysu-cli)项目修改而来。**

---

## 核心特性

- **一次统一认证登录、全子系统自动 SSO，日常查询走轻量 HTTP**：`jnu-cli auth login` 默认打开统一身份认证 `icas.jnu.edu.cn`，登录后将 `CASTGC` 等会话 Cookie 保存在 `~/.jnu-cli/session.json`（权限 `0600`）。此后调用教务 `jwxt`、选课 `jwxk`、服务大厅 `ehall`、融合门户 `info`、校内通知 `notice`、假期值班 `duty`、缴费 `fee`、校园网 `mynet`、番禺水电费 `pysd`、校外访问 `webvpn` 等已适配模块时，会优先通过**纯 HTTP** 直连目标站点自动完成 CAS 换票；仅对依赖前端 JS 跳转或前端令牌引导的 SPA 子系统，会在 `CASTGC` 有效时自动触发一次静默无头 SSO 回退（若 `icas.jnu.edu.cn` 要求登录则立即失败关闭，绝不绕过认证或验证码），并把换得的业务 Cookie/令牌缓存到 `session.json` 供后续纯 HTTP 复用。`--service <name>` 与 `silab login` 作为可选直达入口保留，并与 `session.json` 共享统一认证会话；未录制接口返回 `UPSTREAM_NOT_CAPTURED`。
- **Agent 原生设计**：所有命令统一输出 `{ ok, command, data | error }`，错误码与退出码一一对应（`LOGIN_REQUIRED`、`UPSTREAM_CHANGED`、`NETWORK_ERROR` 等），无需解析自然语言报错。
- **配套 Agent Skill**：内置 [`skills/jnu-cli-skill/SKILL.md`](skills/jnu-cli-skill/SKILL.md)，定义命令路由、登录续期流程与隐私边界。
- **内置接口录制器**：`jnu-cli dev capture` 可在真实浏览器里录制 JSON XHR/fetch 响应；`dev import-har` 可转换浏览器导出的 HAR，方便安全扩展新模块。
- **离线契约测试**：通过 `JNU_BACKEND=mock` 驱动离线 Fixture 测试，无需联网或登录即可跑通全部单测。

---

## 安装与快速开始

环境要求：**Node.js >= 20**，本机已安装 Google Chrome 或 Microsoft Edge（或通过 Playwright 安装 Chromium），并处于可访问暨南大学校园服务的网络环境（部分校内系统需连接校园网）。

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

`auth login` 默认打开统一身份认证入口 `https://icas.jnu.edu.cn/cas/login`；完成一次扫码或账号登录后，CLI 自动保存 `icas.jnu.edu.cn` 统一认证会话到 `~/.jnu-cli/session.json`，后续访问各校园业务模块（`jwxt`、`jwxk`、`ehall`、`info`、`fee`、`mynet`、`pysd`、`webvpn`、`notice`、`duty`、`silab`）会自动换票复用，无需重复登录。如需直接进入单个子系统或作为回退，也可选传 `--service jwxt|silab|jwxk|ehall|info|fee|mynet|webvpn|notice|duty|pysd`（CLI 直接打开对应目标站点 URL，让网页自行跳转至 `icas.jnu.edu.cn`，不手动拼接 `?service=`）。

---

## 命令一览

命令状态分为四类：

- **可用**：本地命令或已验证登录、诊断与抓包工具可直接运行。
- **已适配并验证**：已完成真实抓包适配并在真实模式下验证通过。
- **已按抓包适配（待真实验证）**：已按抓包完成适配与离线契约测试，待真实模式逐项验证。
- **需抓包**：模块保留在命令表中，真实请求失败关闭并返回 `UPSTREAM_NOT_CAPTURED`。

| 模块 | 命令 | 说明 |
|---|---|---|
| 环境诊断 | `jnu-cli doctor [--offline]` | 可用：检查 Node 版本、Playwright、本地会话文件及 `jw.jnu.edu.cn` 连通性 |
| 认证管理 | `jnu-cli auth login [--service <name>] [--browser chrome\|edge\|chromium]` | 可用：打开 `icas.jnu.edu.cn` 统一身份认证，或直接打开 `--service` 目标链接自动跳转统一认证并保存会话 |
| | `jnu-cli auth status` | 可用：检查统一认证与教务会话状态，必要时访问教务入口自动完成 CAS 换票续期 |
| | `jnu-cli auth refresh [--service <name>]` | 可用：从本地浏览器 Profile 静默续期统一认证或直接重入 `--service` 目标站点 |
| | `jnu-cli auth logout` | 可用：清除本机保存的 `session.json` 与浏览器 Profile |
| 学期校历 | `jnu-cli term current [--term YYYY-N]` | 已适配并验证：查询当前学年学期与当前教学周 |
| 个人课表 | `jnu-cli course today [--date YYYY-MM-DD]` | 已适配并验证：查询今天或指定日期的课程安排（含各校区对应节次上下课时间） |
| | `jnu-cli course list [--term YYYY-N] [--week N] [--weekday 1..7]` | 已适配并验证：查询指定学期、教学周、星期的课表（含各校区对应节次上下课时间） |
| | `jnu-cli course export-ics [--week N \| --from-week M --to-week N] [--campus 校区] [--alarm 分钟] [--out a.ics]` | 已适配并验证：按暨南大学各校区作息时间表导出 RFC 5545 `.ics` 日历文件（含 `VTIMEZONE` 与可选提前提醒） |
| 成绩与学分 | `jnu-cli grade list [--term YYYY-N]` | 已适配并验证：查询学期成绩单与绩点汇总 |
| | `jnu-cli grade credits` | 需抓包：查询毕业学分修读进度与分数段分布（真实模式失败关闭） |
| 考试安排 | `jnu-cli exam weeks [--term YYYY-N]` | 已适配并验证：查询学期内设置的考试周 |
| | `jnu-cli exam list [--term YYYY-N] [--type 类别] [--week-id ID]` | 已适配并验证：查询考试科目、日期、时间、时长与考场地点 |
| | `jnu-cli exam export-ics [--term YYYY-N] [--type 类别] [--week-id ID] [--alarm 分钟] [--out exams.ics]` | 已按抓包适配（复用已验证考试接口）：将考试安排导出为 RFC 5545 `.ics` 日历文件（含考场、座位与可选提前提醒） |
| | `jnu-cli exam deferred [--term YYYY-N] [--limit 20]` | 已按抓包适配（待真实验证）：查询缓考申请记录与申请开放配置 |
| 校内通知 | `jnu-cli notice list [--department 部门或代码] [--search 关键词] [--page 1] [--limit 20]` | 已适配并验证：查询校内通知列表（`www.jnu.edu.cn/tz/list.psp` 及 52 个部门子栏目直达分页，需统一认证会话，保留置顶顺序并返回分页元数据） |
| | `jnu-cli notice view [--id ID \| --url URL]` | 已适配并验证：读取指定校内通知的正文文本、附件下载链接与图片链接 |
| | `jnu-cli notice download [--id ID [--index 1] \| --url URL] --out 路径` | 已按抓包适配（复用已验证通知会话）：复用 `www.jnu.edu.cn` 统一认证会话下载通知附件或图片到本地文件/目录 |
| 假期值班 | `jnu-cli duty list [--category 分类] [--search 关键词] [--available] [--page 1] [--limit 100]` | 已按抓包适配（待真实验证）：列出当前假期各单位值班表目录与上传状态（`webapi4.jnu.edu.cn/jqzb/`，加 `--available` 仅看已上传单位） |
| | `jnu-cli duty view [--id 单位ID \| --unit 单位名称] [--teacher 姓名] [--date YYYY-MM-DD] [--search 关键词]` | 已按抓包适配（待真实验证）：查询指定单位的值班日期、值班人员、固话、手机号、值班地点、带班领导及单位备注 |
| 毕业审核 | `jnu-cli completion summary [--culture-type ID]` | 已按抓包适配（待真实验证）：查询学业完成情况与课程组修读学分 |
| | `jnu-cli completion courses [--category 代码] [--search 关键词]` | 需抓包：课程组明细接口尚未捕获（真实模式返回 `UPSTREAM_NOT_CAPTURED`） |
| 培养方案 | `jnu-cli program view [--program-id ID] [--category 分组] [--search 关键词]` | 已按抓包适配（待真实验证）：查看个人或指定培养方案与课程表 |
| | `jnu-cli program search [--name 方案名] [--grade 年级] [--college 学院] [--major 专业]` | 已按抓包适配（待真实验证）：检索全校培养方案列表 |
| 全校开课 | `jnu-cli catalog search [--term YYYY-N] [--name 课程] [--code 代码] [--teacher 教师] [--department 院系] [--campus 校区]` | 已按抓包适配（待真实验证）：检索全校开课课程 |
| 学籍信息 | `jnu-cli profile view` | 已按抓包适配（待真实验证）：查看脱敏后的个人学籍基本信息 |
| 网上评教 | `jnu-cli eval status [--term YYYY-N]` | 已按抓包适配（待真实验证）：查询网上评教批次完成情况与公告 |
| | `jnu-cli eval list [--term YYYY-N]` | 已按抓包适配（待真实验证）：查询待评教学问卷列表 |
| 教务选课 | `jnu-cli jwxk rounds` | 已按抓包适配（待真实验证）：查询 `jwxk.jnu.edu.cn` 选课轮次、可用选课页签与可选状态（严格只读，严禁抢课/高频刷课，已脱敏 PII） |
| | `jnu-cli jwxk selected [--round-id ID]` | 已按抓包适配（待真实验证）：查询 `jwxk.jnu.edu.cn` 已选/志愿课程清单与学分汇总（自动区分预选/正选，严格只读） |
| | `jnu-cli jwxk courses [--round-id ID] [--type TJKC\|FANKC\|XGXK\|QXKC] [--search 关键词] [--category 类别] [--campus 校区] [--page 1] [--limit 30]` | 已按抓包适配（待真实验证）：查询 `jwxk.jnu.edu.cn` 可选课程清单（支持推荐/方案内/通选/全校页签与中文别名，严格只读，内置 500ms 请求节流） |
| | `jnu-cli jwxk detail --class-id 教学班ID [--round-id ID]` | 已按抓包适配（待真实验证）：查询 `jwxk.jnu.edu.cn` 指定教学班的上课/考试时段、面向班级与选课限制详情（严格只读） |
| 服务大厅 | `jnu-cli ehall services [--category 分类] [--search 关键词] [--limit 50]` | 已按抓包适配（待真实验证）：查询网上服务大厅 `ehall.jnu.edu.cn` 学生界面展示的可办事项目清单（支持按分类/标签、关键词与条数筛选） |
| 融合门户 | `jnu-cli info home` | 已按抓包适配（待真实验证）：查询融合门户（统一门户 `info.jnu.edu.cn`）首页概览（常用/最近应用、非 PII 角色标识、访问统计与横幅，已脱敏 PII） |
| | `jnu-cli info categories [--section types\|topics\|units] [--search 关键词]` | 已按抓包适配（待真实验证）：查询融合门户服务目录分类体系（服务类型、服务主题与子分类、服务单位分组） |
| | `jnu-cli info apps [--keyword 关键词] [--type 类型] [--topic 主题] [--dep 单位] [--page 1] [--limit 10]` | 已按抓包适配（待真实验证）：检索或浏览融合门户业务系统与服务目录清单（支持按服务类型、主题、单位分页筛选） |
| | `jnu-cli info detail --id 应用代码` | 已按抓包适配（待真实验证）：查看融合门户指定应用的详情元数据、直达链接与办事指南（已脱敏维护人/联系方式等 PII） |
| | `jnu-cli info nav [--type top\|personal]` | 已按抓包适配（待真实验证）：查询融合门户顶部导航（`top`）或个人导航（`personal`）链接 |
| | `jnu-cli info news [--category schoolNotice\|schoolNews\|academic\|weeklyMeeting\|officialDocument] [--limit N]` | 已按抓包适配（待真实验证）：查询融合门户校内通知、学校新闻、学术动态、每周会议与公文资讯 |
| 图书检索 | `jnu-cli library search --query 关键词 [--field any\|title\|keyword\|author\|journal\|publisher\|callno\|doi\|...] [--lang zh\|en] [--campus 校区] [--page 1] [--limit 20]` | 已按抓包适配（待真实验证）：免登录调用暨南大学图书馆「四海搜索」（`lib.jnu.edu.cn`）检索馆藏纸本图书、期刊论文与学位论文 |
| | `jnu-cli library holdings --doc 书目号 [--lang zh\|en] [--campus 校区] [--available]` | 需抓包：查询 `libjz.jnu.edu.cn/opac/search` 指定书目的单册借阅状态与架位（真实模式失败关闭） |
| 缴费系统 | `jnu-cli fee unpaid [--include-paid] [--page 1] [--limit 20]` | 已按抓包适配（待真实验证）：查询学生缴费系统 `cw.jnu.edu.cn/fee/PayList.html` 待缴账单（加 `--include-paid` 包含已缴项目，已脱敏 PII） |
| | `jnu-cli fee paid [--year YYYY] [--project-code 代码] [--page 1] [--limit 20]` | 已按抓包适配（待真实验证）：查询 `cw.jnu.edu.cn/fee/PayRecord.html` 已缴记录与电子票据编号 |
| | `jnu-cli fee orders [--status 状态] [--page 1] [--limit 20]` | 已按抓包适配（待真实验证）：查询 `cw.jnu.edu.cn/fee/OrderRecord.html` 历史缴费订单与明细 |
| 校园网 | `jnu-cli mynet status` | 已按抓包适配（待真实验证）：查询 `mynet.jnu.edu.cn` 校园网套餐、月/年费标准与到期期限（已脱敏 PII） |
| | `jnu-cli mynet pay [--months N] [--quote] [--qr-out file.svg]` | 已按抓包适配（待真实验证）：预览续费计费（`--quote`）或提交续费订单并生成 `pay.jnu.edu.cn` 统一缴费链接与终端/SVG 二维码（内置防高频冷却锁，支持 `1..48` 个月） |
| 番禺水电 | `jnu-cli pysd status` | 已按抓包适配（待真实验证）：查询番禺校区新水电费查询系统（`pysd.jnu.edu.cn`）账户余额、房间补贴余额与电/冷热水单价（严格只读） |
| | `jnu-cli pysd bill [--month YYYY-MM \| --year YYYY] [--type all\|electricity\|hot-water\|cold-water]` | 已按抓包适配（待真实验证）：查询番禺校区当月抄表账单、指定历史月份账单（含补贴减免与实付汇总）或年度分月账单趋势（严格只读） |
| | `jnu-cli pysd trend [--mode month\|year] [--month YYYY-MM \| --year YYYY] [--type all\|electricity\|hot-water\|cold-water]` | 已按抓包适配（待真实验证）：查询番禺校区当月逐日/当年逐月或指定历史月/年的电、热水、冷水用量趋势（严格只读） |
| | `jnu-cli pysd recharges [--limit N]` | 已按抓包适配（待真实验证）：查询番禺校区水电费充值记录（严格只读，默认输出与 `--raw` 均剥离 `orderNo` 中的学号/姓名后缀） |
| 校外访问 | `jnu-cli webvpn status` | 已按抓包适配（待真实验证）：查询校外访问系统（电子资源远程访问系统 `webvpn.jnu.edu.cn`）登录状态与功能配置（已脱敏 PII） |
| | `jnu-cli webvpn resources [--group 分组] [--search 关键词] [--limit 50]` | 已按抓包适配（待真实验证）：列出 `webvpn.jnu.edu.cn` 提供的图书馆与学术数据库校外访问入口及远程访问链接 |
| 实验室安全 | `jnu-cli silab login [--browser chrome\|edge\|chromium]` | 可用：直接打开 `silab.jnu.edu.cn`（自动复用 `session.json` 中的统一认证会话并跳转 `icas.jnu.edu.cn`）并同步保存 Cookie 到 `session.json` 与 `silab-session.json` |
| | `jnu-cli silab status` | 可用：检查本地 `session.json` / `silab-session.json` 中有效的 SILab 会话与统一认证 `CASTGC` 状态（不做网络探测） |
| 开发工具 | `jnu-cli dev capture [--url URL \| --service <name>] [--include-html]` | 可用：直接打开目标网页录制 JSON XHR/fetch 响应（加 `--include-html` 可同时录制非认证页 `*.jnu.edu.cn` HTML 与 `3xx` 重定向目标；`--service notice`/`duty` 自动开启 HTML 录制与 DOM 兜底） |
| | `jnu-cli dev import-har --file <HAR> [--out <capture.json>] [--include-html]` | 可用：将浏览器导出的 HAR 转换为 capture JSON，可选 `--include-html` 提取非认证页 HTML 与 `3xx` 重定向 |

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
        "startTime": "08:30",
        "endTime": "10:10",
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
  -> Domain modules (auth / term / course / grade / exam / eval / notice / duty / jwxk / ehall / info / mynet / pysd / webvpn / fee / library / profile / catalog / program / completion / silab / doctor / dev)
  -> Pure parsers & helpers (src/parsers/*-parser.js, src/lib/cas.js, src/lib/qrcode.js)
  -> HTTP Clients + CookieJar (~/.jnu-cli/session.json)
  -> JNU systems via icas.jnu.edu.cn SSO after verified capture (jw.jnu.edu.cn / jwxk.jnu.edu.cn / ehall.jnu.edu.cn / info.jnu.edu.cn / www.jnu.edu.cn / webapi4.jnu.edu.cn / cw.jnu.edu.cn / mynet.jnu.edu.cn / pysd.jnu.edu.cn / webvpn.jnu.edu.cn / lib.jnu.edu.cn / silab.jnu.edu.cn)
```

完整返回格式与错误码说明见 [docs/cli-contract.md](docs/cli-contract.md)。

---

## 规划中系统（暂未编写代码）

以下系统已列入后续扩展规划，待抓包后再逐步实现：

### 1. 学生工作管理系统（`https://stuit.jnu.edu.cn`）
- 经 `icas.jnu.edu.cn` 统一认证登录，学生角色界面包含以下 17 项功能模块：
  - **学生基本信息管理**、**综合测评**、**获奖记录**、**奖助学金管理**、**荣誉称号管理**、**成绩管理**、**综合查询**、**违纪处分**、**缓交学费**、**减免学费**、**困难认定**、**学习教育经历**、**诚信认定**、**国情教育研习营申…（研习营申请）**、**社会资助**、**勤工助学**、**助学贷款**。

---

## 安全与合规边界

- **不碰密码**：CLI 从不读取或保存统一身份认证（JNUID）账号密码。
- **不绕过验证**：不绕过统一身份认证、验证码/滑块验证、扫码验证、访问频率限制或校园网访问限制。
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
