---
name: litcell
description: 通过亮格（Litcell）自媒体智能体查看和调整 TikTok、Instagram 账号的运营。用户问到亮格、自媒体智能体、账号运营状态、今天出了几条片、待处理的事、作战页、作品播放数据、爆款拆解、需求单进度，或者要提需求、改内容方向、多发某个账号时使用。
---

# 亮格（Litcell）

亮格是替企业经营 TikTok、Instagram 账号的自媒体智能体。本机已通过 MCP 接入，工具由服务 `litcell` 提供。
在 Claude Code 里工具显示为 `mcp__litcell__media_status` 这类名字；在 Codex、Cursor 里是 `litcell` 服务下的 `media_status` 等。下文只写工具本名。

账号 id（`themeId` 参数）以工具参数说明里列出的枚举为准，不要自己编。只读工具不填 `themeId` 表示看全部账号；`media_publication_revoke` 的 `themeId` 必填。

## 看状态和今天的产出

| 用户想知道 | 用的工具 |
| --- | --- |
| 智能体现在好不好、今天排了什么、有几件事等主人 | `media_status` |
| 待主人处理的事（花钱、对外发布、删除、本人登录、验收、定风格），以及被检查扣下的片子和原因 | `media_inbox` |
| 今天的日报：排题、写稿、出片、发布各几条，卡在哪 | `media_report` |
| 作战页：每个号今天的打法、卡在哪一环、要人给什么 | `media_battle`（`day` 可查前几天） |
| 冷启动进度、两条线的水位 | `media_coldstart`、`media_goals` |
| 账号是否正常、受限、观众在哪 | `media_account_health` |
| 今天排的题和理由 | `media_topics`（`productionId` 只看一条） |
| 栏目、假设、料池、能力登记 | `media_columns`、`media_hypotheses`、`media_pool`、`media_capabilities` |
| 独立调查员（第三视角）说了什么 | `media_third_view` |
| 各路数据采没采到、哪一路看不见（感知体检） | `media_sense` |
| 智能体各个角色的状态和现行决策 | `media_agents` |
| 同行最近有效的题型 | `media_peers` |
| 主页链接和来源 | `media_sources` |
| 智能体的开发待办、自己开的开发任务、放弃的题 | `media_dev_todo`、`media_selfdev`、`media_abandoned` |

回答时先给结论，再给数字。工具返回里写“量不到”“null”的，如实说看不到，不要当成 0。

## 看作品数据

- `media_works`：最近的片子，发出后 1 小时到 7 天的播放、留人、完播、涨粉等。`productionId`（P 开头）只看一条。
- `media_viral`：爆款拆解库，外面什么在火。
- `media_questions`：观众在问什么。
- `media_publications`：发布稿状态（草稿、已批准排队、已发、失败）和结果链接。

用户问“那条为什么没人看”，先看 `media_account_health` 分清是账号的问题还是内容的问题，再看 `media_works`。

## 提需求

用户要调整智能体的做法时，用 `media_request`：选题方向、栏目、条数、风格、账号定位、某一期要不要做、新功能等。

- `text`：用户的原话，照原样放，不改写、不总结。
- `understanding`：自己对需求的理解（要改什么、改成什么样、涉及哪个号；有歧义就写出来）。
- `themeId`：只涉及一个号时填，涉及几个号或全局就不填。
- 提需求就够了，不要自己去改代码或配置。

示例：用户说“做一条讲刹车的 3D 科普片”，`text` 填这句原话，`understanding` 写“新增一期选题：刹车系统的 3D 科普片，账号待定”。用户说“这周多做两条新能源车的知识科普”，`text` 填原话，`understanding` 写“本周增加新能源车知识科普的条数，账号待定”。

## 追问和查进度

- `media_requests`：不传参数是最近两周的需求单；传 `requestId`（形如 `R20261125-ab12cd`）看某一张的分流、做到哪、交付说明。用户问“我之前提的那个做到哪了”时用，把交付说明转告用户。
- 追问或补充同一张单：再调 `media_request`，带上 `requestId` 和这次的话。
- `media_request_undo`：用户说“撤回”“改回去”时，按 `requestId`（可加 `changeId`）撤回那张单改过的规则和配置。

## 只在特定情况下用

- `media_publication_revoke`：撤回一条已批准、还在排队的发布稿，参数是 `themeId`、`publicationId`，可选 `revision`（不传由工具先读一次），没有理由参数。只在用户明确要求，或发现这条片子有严重问题（事实错、违规）时用，并在回复里向用户说明理由。先用 `media_publications` 拿 `publicationId` 和 `revision`。
- `media_publish_hold`：开停发，暂停所选账号视频的自动批准。参数 `reason` 必填，`accounts` 可选（不传是全部账号）。只在用户明确要求，或发现一类严重问题需要整体停下时用，并说明理由。解除只有主人能做。
- `media_disconnect`：吊销本机这一个接入令牌。只在用户明确要求断开时用。调用后立刻失效，要重新接入得重新运行接入命令。

## 只有主人能做的事

花钱、删除、改开关和预算、定内容方向（各方向占多少、账号往哪做）、放行被扣下的片子、解除停发、本人登录。这些调用会被智能体拒绝，并转给主人在飞书上处理。

遇到拒绝：

1. 把拒绝的原文原样告诉用户，说明这件事要主人在飞书卡片或面板里点。
2. 不要换别的工具或办法绕过，也不要反复重试。
3. 方向性的调整可以用 `media_request` 提出，由主人决定。

## 回答要求

- 用中文，直接说结果。
- 数字、片子编号、需求单号照工具返回的写。
- 工具调用失败时，把错误原文告诉用户，并说明接入状态可以运行 `npx github:wangliang813565-ops/litcell-cli#v0.1.0 status` 查看。
