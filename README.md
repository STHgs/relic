# relic

> 一套身份，多个 AI 平台。把规则、流程、人设编译成各平台都读的 `AGENTS.md`。

relic 是个人 agent 治理系统：你在一个私有内容库里维护规则与人设，relic 负责渲染并投递到
DSH、OpenCode/OMO、Codex 的全局指令文件。改一次，5 分钟内全部生效。
治理是**纯提示词 + 自律执行**（deny 级无例外，中高风险发起前声明），不注入平台权限。

## 名字的由来

relic 取自《赛博朋克 2077》里承载 Johnny Silverhand 人格印记（engram）的生物芯片——
人格与习惯封装进可移植的载体，换机器、换平台依然随身携带。这也是这个项目想做的事：
你调教一次的工作伙伴，不因更换工具而丢失。

## 架构（30 秒）

| 层 | 是什么 | 在哪 |
|---|---|---|
| 引擎 `relic` | 渲染器、骨架门禁、适配器、同步/升级 | 本仓库（GitHub，CI 门禁） |
| 内容 `relic-sync` | 你的规则模块、人设、工作流（私有） | 每身份一库，默认 Gitee |
| 产物 | 各平台 `AGENTS.md` | 本机各 harness 配置目录 |

两条通道，别混：

- **sync（快）**：拉内容 → 骨架校验 → 渲染部署。每 5 分钟由调度器自动跑。
- **upgrade（慢）**：切引擎版本 → `npm ci` → 全量测试 + 门禁 → sync → 写 `engine.lock`。手动、显式。

## 快速开始

前置：Node ≥ 20、Git（Windows 一键包会替你装）。

### Windows 一键部署（Release，推荐）

1. 打开 [Releases](https://github.com/STHgs/relic/releases)，下载最新的 `relic-setup.zip`（当前稳定版 **v1.0.1**）；
2. **解压前**右键 zip → 属性 → 勾选“解除锁定”（否则解压出的脚本会被 SmartScreen 拦）；
3. 解压，双击 `relic-setup.cmd`；
4. 脚本自动完成：检查 Node ≥ 20 与 Git（缺失则用 winget 安装）→ clone 引擎到
   `%USERPROFILE%\.relic\engine` → `npm ci` → 启动浏览器向导。任一步失败，窗口会停住显示原因，
   不会闪退。

向导结束后部署即完成；以后从开始菜单「relic 控制台」启动控制台（按需启动，关窗口即停，
治理与 5 分钟同步照常）。升级引擎在控制台里点“升级”，或 `npm run upgrade -- --latest`。

### 手动部署（Linux / WSL / macOS，或已有 Node 的 Windows）

```bash
git clone https://github.com/STHgs/relic.git ~/.relic/engine
cd ~/.relic/engine
./install.sh          # Linux / WSL / macOS：装依赖 + 打开浏览器向导
```

```powershell
# Windows（PowerShell）
git clone https://github.com/STHgs/relic.git "$env:USERPROFILE\.relic\engine"
cd "$env:USERPROFILE\.relic\engine"; npm ci; npm run wizard
```

> 已用旧布局（`~/.config/relic`、`~/.config/relic-sync`、`~/.config/relic-habits`）的用户：新版本首次运行
> sync/status/bootstrap/upgrade 会自动迁移到 `~/.relic/`（备份保留在 `~/.relic/state/migrate-backup-*`，
> 确认无误后 `npm run migrate -- --cleanup-backup` 清理）。

向导完成：环境检查 → 选身份（新建 / 接入已有）→ 粘贴 Gitee 令牌（新建时需要，勾选 projects）
→ 部署 → 注册调度器。

不想用 GUI：

```bash
npm run bootstrap     # 同一条链路，纯命令行，适合脚本/CI
```

> 同步库默认 Gitee（大陆可达）。改用 GitHub 走 `npm run init-sync -- --provider github`（需先 `gh auth login`）；`npm run bootstrap` 固定 Gitee。

## 常用命令

| 目的 | 命令 |
|---|---|
| 控制台（治理状态/升级/恢复/卸载，按需启动） | `npm run console` 或双击「relic 控制台」快捷方式；关闭窗口即停止（治理与 5 分钟同步不受影响） |
| 查看治理状态（终端） | `npm run status`；`--json` 机器可读。显示每个 harness 是否已治理、是否有已安装未治理、内容是否过期、定时同步是否启用 |
| 立即同步，不等 5 分钟 | `npm run sync` |
| 立即合并本机学习提案 | `npm run habits:merge`；`--pending` 看各工作区待合并行数，`--add-root <路径>` 注册扫描根，`--dry-run` 预览 |
| Windows 沙箱只读授权（Codex） | `npm run sandbox-access`（探测）；`-- --apply` 授权，`-- --revoke` 打印撤销命令 |
| 升级引擎 | `npm run upgrade -- --tag <tag>`（或 `--latest`） |
| 目录迁移（旧布局 → `~/.relic`） | `npm run migrate`（预览）；`-- --apply` 执行；`-- --cleanup-backup` 清理迁移备份 |
| 去治理（保留一切，可恢复） | `npm run uninstall -- --level uninject` |
| 恢复治理 | `npm run uninstall -- --reinject` |
| 查看/启停定时同步 | `npm run schedule -- --status` / `--enable` / `--disable`（三平台一致：systemd/cron/launchd/schtasks 四后端） |
| 停服务（含调度器） | `npm run uninstall -- --level deactivate`（恢复：`npm run schedule -- --enable` 或重新部署） |
| 完全卸载（推送内容库后删除调度任务、凭据行、引擎/内容/habits/状态与旧布局残留；执行前确认） | `npm run uninstall -- --level full` |
| 骨架门禁 | `npm run check:skeleton` |
| 全量测试 | `npm test` |

## 文件在哪

| 内容 | 路径 |
|---|---|
| 根目录 | `~/.relic`（Windows：`%USERPROFILE%\.relic`） |
| 引擎 | `~/.relic/engine` |
| 内容库 | `~/.relic/sync`（`policies.yaml` + `modules/`） |
| 引擎版本锁 | `~/.relic/sync/engine.lock` |
| 本机学习库 | `~/.relic/habits/learned.yaml`（不入 git） |
| 状态/日志 | `~/.relic/state`（`sync.log`、`sync-gate.log`、迁移备份） |
| 机器登记 | `~/.relic/relic.config.json`（`contentRepo` / `syncRemote`） |
| 部署产物 | `~/.dsh/AGENTS.md`、`~/.config/opencode/AGENTS.md`、`~/.codex/AGENTS.md` 等 |

## 验证

```bash
grep -c "RELIC IS RUNNING" ~/.dsh/AGENTS.md      # ≥1 即注入成功
cat ~/.relic/sync/engine.lock                     # 引擎版本
systemctl --user list-timers relic-sync.timer    # cron / schtasks 同理
```

新开 agent session，首行包含 `RELIC IS RUNNING @ MMDD-HHMMSS`（单行表格呈现，全角括号包裹）即受治理。
`MMDD-HHMMSS` 是实时时间戳——复读旧文本会露馅。

## 日常

- **改规则/人设**：编辑 `~/.relic/sync/` 下内容 → commit + push → 5 分钟全域生效。
- **急用**：在引擎 clone 跑 `npm run sync`。
- **控制台**：`npm run console` 按需启动（已在运行则只开浏览器）；关窗口即停止，治理与定时同步照常。状态页可直接「重新部署治理」「启用定时同步」。
- **加规则/流程**：直接说需求，触发 `add-permission` / `add-workflow` 对话流程。
- **固化偏好**：说“记住……”，agent 会申请写入 `personas.directives`（全域生效）。

## 故障排查

| 症状 | 处置 |
|---|---|
| `内容库不存在` | clone 内容库到 `~/.relic/sync`，或 `npm run init-sync` |
| 升级报“引擎工作树不干净” | 多为 npm 11 改写了 `package-lock.json`：在引擎目录执行 `git restore package-lock.json` 后重试；其他改动请 commit 或 stash |
| 骨架门禁 FAIL A | 改过渲染器但没 bump golden：同提交跑 `npm run check:skeleton -- --bump-golden` |
| sync 报 dirty / diverged | 先在内容库 commit/push；relic 绝不自动 stash 或强推 |
| push 被拒 | `gh auth refresh -h github.com -s repo,workflow` |
| 端口 17777 被占 | 关掉旧向导；17777–17779 自动顺延 |
| 自定义安装路径找不到 | 内容库 `harness-paths.json` 声明 > `DSH_HOME`/`OPENCODE_CONFIG`/`XDG_CONFIG_HOME` > 默认路径 |
| 定时同步显示已禁用 / 不再自动部署 | `npm run schedule -- --status` 看后端与真实状态；`--enable` 收敛到启用（重新部署也会自动启用） |
| 新装了 harness（如桌面版）但治理没跟上 | `npm run status` 确认「已检测未治理」；控制台状态页点「重新部署治理」，或 `npm run sync -- --no-gate` |
| Windows 调度器注册失败 | 管理员 PowerShell：先 `schtasks /Delete /TN relic-sync /F`，再在引擎 clone 重跑 `npm run install-schedule` |
| 升级后发现文件都在 `~/.relic` 下 | v1.0.1 自动迁移；确认正常后 `npm run migrate -- --cleanup-backup` 清理备份 |

## 开发

- 提交门：`npm test` 全绿 + `npm run check:skeleton` PASS。
- **改渲染器必须在同一提交 bump golden**；新增渲染输入要登记进 `computeDeterminismState`（输入闭合不变量）。
- 架构与不变量见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，协作约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 架构、数据流、不变量
- [docs/SYNC.md](docs/SYNC.md) — 同步语义、调度器接入、升级失败边界
- [CONTRIBUTING.md](CONTRIBUTING.md) — 开发环境、测试、PR 约定
- [SECURITY.md](SECURITY.md) — 漏洞报告渠道、安全边界、已知取舍
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — 行为准则
- 许可证：[MIT](LICENSE)
