# HAKI. 接入工具（haki-cli）

HAKI. 接入工具用于把本机的 AI 编程工具接入 HAKI. 自媒体智能体。运行一条命令后，工具完成三件事：为 Claude Code、Codex、Cursor、Claude 桌面版写入接入配置，安装 HAKI. Skill，向智能体提交接入申请并等待主人批准。

## 一条命令

```
npx haki-cli@0.2.0 install
```

终端中运行时，命令会询问智能体地址，直接回车使用 `http://127.0.0.1:3000`。地址也可用 `--url` 指定：

```
npx haki-cli@0.2.0 install --url https://<设备名>.<网络名>.ts.net
```

备用方式：从 GitHub 取同一版本。npm 12 及以上默认不允许 git 来源的包，命令中的 `--allow-git=root` 用于放行这一个来源。

```
npx --allow-git=root github:wangliang813565-ops/haki-cli#v0.2.0 install
```

## 命令装了什么

1. 接入配置：探测本机的 Claude Code、Codex、Cursor、Claude 桌面版，为每个工具各生成一个令牌，写入各自的 MCP 配置，服务名统一为 `haki`。
2. HAKI. Skill：复制到 `~/.claude/skills/haki/`（接入 Claude Code 或 Cursor 时）和 `~/.codex/skills/haki/`（接入 Codex 时），用于指导 Agent 使用 HAKI. 的工具。
3. 接入申请：向智能体发出申请，申请中只含令牌的哈希。命令输出 6 位核对码，主人在飞书卡片（或面板“接入的 AI”）上核对，与终端一致后点“照做”，令牌才生效。

## 装完在 Agent 里怎么说

接入的工具需要重启，或新开会话，才会加载 HAKI. 的工具和 Skill。之后可以直接对 Agent 说：

- “看看 HAKI. 今天出了几条片，有什么要我处理的”
- “给 HAKI. 提个需求：这周多做两条新能源车的知识科普”
- “我上周提的需求做到哪了”

命令固定在版本号 `0.2.0` 上。安装完成后，本机没有 `haki-cli` 这个全局命令，查看状态和卸载同样用 npx 运行：

```
npx haki-cli@0.2.0 status
npx haki-cli@0.2.0 uninstall
```

## 从旧版迁移

本工具原名 litcell-cli。此前用 v0.1.x 接入过的电脑，运行本页的安装命令即完成改名：接入配置中的服务名由 `litcell` 改为 `haki`，Skill 和本地目录（`~/.litcell/` 改为 `~/.haki/`）相应更名，已批准的令牌继续使用，不产生新的接入申请。迁移完成后需重启已接入的工具。以下情况例外，对应的工具不会自动迁移，命令会逐项提示：旧记录里有没做完的重新接入（`--force`）时，等批的那张申请先撤回、恢复原来的接入再迁移，已批准的则需先用旧版命令做完；某个工具的令牌已失效、旧配置已不在或不是本工具写的、本机找不到 `claude` 命令时，该工具需运行 `install --force` 重新接入。只想迁移时运行 `migrate`；不再使用时，运行 `uninstall` 可同时清理新旧两种名字下由本工具写入的内容，`uninstall --legacy-only` 只清旧名。

## 前提

- Node 18 以上；只有用 GitHub 备用方式运行时，本机才需要装有 git。
- 本机能访问智能体：智能体在同一台电脑上，或本机与智能体在同一个 Tailscale 网络内（地址格式 `https://<设备名>.<网络名>.ts.net`）。
- 这台电脑的 Tailscale 登录名要在主人的允许名单里，否则智能体对查询返回 401，命令会如实打出原因并结束。
- 各 AI 工具的最低版本：Claude Code、Codex、Cursor、Claude 桌面版均为较新版本（需要支持 HTTP 方式的 MCP 配置，或桌面版的本地命令方式）；具体最低版本号未逐一核实。
- 地址规则：`http://` 只接受 `localhost`、`127.0.0.1`、`[::1]`；`https://` 只接受 `*.ts.net` 主机（与智能体的访问白名单一致）。确需使用别的 https 主机时，须显式加 `--allow-host <主机名>`，命令会给出提醒。

## 能做和不能做

可以：查看运营状态、今天的产出、待主人处理的事、作战页、作品数据；提交需求、追问和查看需求单进度、撤回需求单改过的规则和配置（`media_request_undo`）；撤回发布批准、开停发，只在用户明确要求或发现严重问题时，并说明理由；断开接入，只在用户明确要求时。

不可以：花钱、删除、修改开关和预算、决定内容方向、放行被扣下的片子。这些操作由主人在飞书上处理，Agent 调用时会被拒绝，并把拒绝原文告知用户。

接入令牌的权限为“接入档”，范围小于主人自己的权限。

## 命令和参数

```
npx haki-cli@0.2.0 install [--url <地址>] [--allow-host <主机>] [--only <工具,…>] [--dry-run] [--force] [--wait <秒>]
npx haki-cli@0.2.0 status
npx haki-cli@0.2.0 migrate
npx haki-cli@0.2.0 uninstall [--legacy-only]
npx haki-cli@0.2.0 help
```

| 参数 | 说明 |
| --- | --- |
| `--url <地址>` | 智能体地址。未指定时，终端中询问，非终端使用 `http://127.0.0.1:3000` |
| `--allow-host <主机>` | 显式放行一个非 `*.ts.net` 的 https 主机 |
| `--only <工具,…>` | 只接指定工具，可选 `claude-code`、`codex`、`cursor`、`claude-desktop` |
| `--dry-run` | 只探测并显示计划，不联网、不发申请、不写文件 |
| `--force` | 重新接入：等批的申请先撤回；已完成的旧接入留到新申请批准、新配置写好之后才清理（旧令牌吊销，新集合里没有的工具删配置）；新申请被拒或过期，旧接入原样保留 |
| `--wait <秒>` | 等待批准的时间，默认 90 秒 |
| `--legacy-only` | 只用于 `uninstall`：只清旧名留下的内容 |

等批超时时命令以退出码 0 结束。主人批准后，再运行一次同一条命令即可接着完成，不会重复发申请。

退出码约定：0 表示做成，或申请已发出、还在等批准；1 表示没做成（申请被智能体拒收、连不上、超时不确定是否送到、被拒、过期、配置没写成、吊销没成功等）。AI 工具可以直接按退出码判断。

写入配置前，原文件备份为 `<原文件>.bak-haki-<时间>`（权限 600），每个文件保留最近 3 份；写入用同目录临时文件加改名，中途中断不会留下半截文件。写入令牌的配置文件会先收紧为 600，原权限记在 `~/.haki/`，卸载时若仍是 600 则改回。同名的 `haki` 配置若不是本智能体的，命令会跳过，不覆盖。

## status 与 uninstall

- `status`：列出已接入的工具、令牌名、配置和 Skill 是否在、能否连上智能体；发现旧名留下的内容时逐项列出。
- `uninstall`：先通过 `media_disconnect` 吊销每个令牌，再删除自己写入的配置和自己安装的 Skill，最后删除 `~/.haki/`。配置文件尽量逐字还原为写入前的样子（文件自装完后没被改过时整份写回；改过则只删本工具那一项）。吊销未成功时，命令会如实说明，并提示主人在面板“接入的 AI”中吊销；此时卸载新做的带令牌备份会被删除。等批的申请撤回失败（智能体连不上）时，保留接入记录，不删 `~/.haki/`，请主人在飞书卡片或面板上点“不做”，或连得上时再运行 uninstall。没有接入记录时，只清理能确认是本工具写入的内容。配置文件的历史备份保留。

本机文件位置：状态 `~/.haki/state.json`，令牌 `~/.haki/tokens/`（Windows 为 `%LOCALAPPDATA%\haki\tokens\`），权限仅限本人。

## 平台说明

macOS（测试环境）。Windows 的路径与权限分支（`%APPDATA%`、`icacls`、`claude.cmd` 调用）已按文档编写，尚未在 Windows 上实测。Linux 可接入 Claude Code、Codex、Cursor，无 Claude 桌面版。

© 2026 MUSE（aimuse.ae）保留所有权利

---

# haki-cli (English)

Onboarding tool for HAKI., a social-media agent that runs TikTok and Instagram accounts. One command connects local AI coding tools to the agent and installs the HAKI. Skill.

## One command

```
npx haki-cli@0.2.0 install
```

In a terminal the command asks for the agent address (Enter accepts `http://127.0.0.1:3000`). Use `--url` to set it, for example `--url https://<device>.<tailnet>.ts.net`.

Fallback: fetch the same version from GitHub. npm 12 and later refuse git sources by default; `--allow-git=root` allows this one.

```
npx --allow-git=root github:wangliang813565-ops/haki-cli#v0.2.0 install
```

## What it installs

1. MCP configuration for Claude Code, Codex, Cursor and Claude Desktop (server name `haki`), one token per tool. Tokens stay on this machine; only their hashes are sent.
2. The HAKI. Skill, copied to `~/.claude/skills/haki/` (Claude Code or Cursor) and `~/.codex/skills/haki/` (Codex).
3. An access request. A 6-digit verification code is printed; the owner compares it with the code on the Feishu card (or the "connected AIs" panel) and approves. Tokens take effect only after approval.

## After installing

Restart the connected tools or open a new session. Then say, for example:

- "Show me how many videos HAKI. published today and what needs my attention"
- "Send HAKI. a request: make two more explainers on new-energy cars this week"
- "What happened to the request I made last week?"

## Migrating from the old name

This tool was formerly named litcell-cli. A computer connected with v0.1.x finishes the rename by running the install command above: the server name changes from `litcell` to `haki`, the Skill and local directory (`~/.litcell/` to `~/.haki/`) are renamed, approved tokens keep working and no new access request is made. Restart the connected tools afterwards. Exceptions, reported one by one: if the old record has an unfinished re-connect (`--force`), a pending request is withdrawn first and the previous connection restored before migrating, while an approved one must be finished with the old version's command first; a tool whose token was revoked, whose old config is gone or not written by this tool, or when no `claude` command is found, must be reconnected with `install --force`. `migrate` does only the migration; `uninstall` cleans both names, and `uninstall --legacy-only` cleans only the old one.

## Requirements

- Node 18 or later. Git is needed only if you use the GitHub fallback.
- The agent must be reachable: same computer, or the same Tailscale network (`https://<device>.<tailnet>.ts.net`).
- This computer's Tailscale login must be on the owner's allow list; otherwise the agent answers 401 and the command says so.
- Recent versions of the AI tools (Claude Code, Codex, Cursor, Claude Desktop); exact minimum versions have not been verified.
- `http://` is accepted only for `localhost`, `127.0.0.1` and `[::1]`. `https://` is accepted only for `*.ts.net` hosts; any other host needs an explicit `--allow-host <host>` (a warning is printed).

## Capabilities

Allowed: read operating status, daily output, pending items, battle pages and work metrics; submit and follow up requests and undo a request's config changes (`media_request_undo`); revoke a publish approval or pause publishing only when the user explicitly asks or a serious problem is found, with the reason stated; disconnect only on explicit user request.
Not allowed: spending money, deleting, changing switches or budgets, deciding content direction, releasing held videos. These are owner-only; such calls are refused and the item goes to the owner's "pending" list, which the owner handles on Feishu or in the panel.

## Commands

```
npx haki-cli@0.2.0 install [--url <address>] [--allow-host <host>] [--only <tools,...>] [--dry-run] [--force] [--wait <seconds>]
npx haki-cli@0.2.0 status
npx haki-cli@0.2.0 migrate
npx haki-cli@0.2.0 uninstall [--legacy-only]
npx haki-cli@0.2.0 help
```

`--only` accepts `claude-code`, `codex`, `cursor`, `claude-desktop`. `--dry-run` probes only (no network, no files). `--force` reconnects: a pending request is withdrawn first; a finished connection is cleaned up only after the new request is approved and written (old tokens revoked, tools no longer selected lose their config); if the new request is denied or expires the old connection stays untouched. `--wait` sets the approval wait, 90 seconds by default. If approval does not arrive in time the command exits with code 0; run the same command again after approval to finish. Exit codes: 0 means done, or the request was sent and is still awaiting approval; 1 means it did not work (request rejected by the agent, unreachable, timed out with delivery uncertain, denied, expired, config not written, revocation failed). AI tools can rely on the exit code.

Config files are backed up as `<file>.bak-haki-<time>` (mode 600, last 3 kept) and written through a temporary file plus rename. A config file that receives a token is tightened to 600 first and restored on uninstall if it is still 600. A pre-existing `haki` entry that does not point at this agent is left untouched.

`uninstall` revokes each token through `media_disconnect`, removes the entries it wrote and the Skill it installed, and deletes `~/.haki/`. Config files are restored byte for byte when unchanged since install; otherwise only our entry is removed. If revocation fails it says so and asks the owner to revoke in the panel. If a pending request cannot be withdrawn (agent unreachable) the record is kept and nothing under `~/.haki/` is deleted.

## Platform notes

Tested in a macOS test environment. The Windows branches (`%APPDATA%`, `icacls`, `claude.cmd` invocation) are written from documentation and have not been run on Windows.

© 2026 MUSE (aimuse.ae). All rights reserved.
