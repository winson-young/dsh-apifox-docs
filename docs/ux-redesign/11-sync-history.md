# E11：同步历史

- 状态：待开发
- 优先级：P2（建议随 E7 一起交付，避免批量同步没有结果追溯）
- 所属阶段：Sprint 2 后半段或 Sprint 3
- 依赖：E4 的稳定接口 ID、E6/E7 的统一发布计划
- 对应产品目标：用户能回看“谁在什么时候把哪些接口同步到了哪个 Apifox 项目，结果是成功、失败还是待核实”，出现重复或遗漏时有据可查，而不是只看当前队列。

## 1. 当前问题与定位

现有 publish journal 关注当前活动的发布任务，用于防止重复提交和跟踪进行中的计划，不适合承担长期可读历史：完成、取消、失败后的信息可能随新任务覆盖，也没有面向用户的列表。变更工作台只回答“现在有什么不同”，不能回答“上周那次批量同步到底发了哪些接口”。

历史是审计记录，不是恢复按钮。它不改变当前确认账本、不自动回滚远端、不重建基准；需要重试时通过当前状态重新 prepare，生成新计划和新的历史记录。

## 2. 记录哪些事件

只记录会产生副作用或明确用户决定的操作，避免把每次扫描变成历史噪音：

- 首次发布、日常同步、单项重试、远端删除确认：记录开始与最终结果，可用同一 operationId 串起。
- 忽略、解除忽略：记录本地决定；不记录普通浏览、搜索、面板展开和自动扫描。
- 绑定/换绑/暂停不必写入同步历史，放诊断事件；但同步 history 每条记录要带当时目标摘要，避免换绑后误读。
- 取消发生在批次之间时记录已取消剩余和已完成结果；断线后状态待核实的记录必须落下，后续核实结果作为同一记录的更新事件或状态变更追加，不覆盖初始事实。

一条逻辑操作：

~~~json
{
  "version": 1,
  "operationId": "uuid",
  "sessionIdHash": "不存原始会话 ID 也可",
  "scopeKey": "作用域身份",
  "kind": "first-publish|sync|delete|ignore|unignore|retry",
  "target": { "projectId": "123456", "projectName": "商城后台", "branchId": null, "branchName": "master" },
  "startedAt": "ISO-8601",
  "finishedAt": "ISO-8601",
  "status": "success|partial|failed|uncertain|cancelled",
  "summary": { "selected": 3, "succeeded": 2, "failed": 1, "uncertain": 0, "skipped": 0 },
  "items": [
    { "endpointId": "stable-id", "method": "POST", "path": "/api/users", "action": "create|update|delete|ignore|unignore", "underlyingKind": "added", "fingerprintBefore": "sha256", "fingerprintAfter": "sha256", "result": "success" }
  ],
  "error": { "code": "PARTIAL_FAILURE", "message": "1 项同步失败", "retryable": true }
}
~~~

- items 保存方法、规范化路径和指纹，不保存完整请求响应、示例或源码，控制单条记录体积。
- 失败项可带脱敏后的短错误信息和错误码；绝不保存 Authorization、API Key、请求头和完整 HTTP 响应体。
- 显示名称只用于读，匹配仍以 projectId、scopeKey、endpointId 为准。

## 3. 存储与保留策略

建议每个作用域按日期分片追加 JSON Lines，另存一份轻量索引用于分页：

~~~text
~/.dsh/apifox-docs/history/<scopeHash>/
  index.jsonl
  events-2026-12.jsonl
~~~

写入用追加 + fsync/同目录原子替换索引；写入失败不能反向导致同步被标为失败，已成功或已发出的上传必须有可靠的确认账本作为事实来源，历史记录失败可告警和下次从 journal 补录。活动 journal 至少保留到历史写入成功。

保留默认最近 90 天或每作用域 1000 条逻辑操作（满足其一即开始淘汰最旧），配置有硬上限例如 10MB/作用域和 100MB 全局，超限按最旧淘汰并返回“更早记录已清理”。删除目录绑定不等于自动删除历史；用户明确清除历史时只删 history，不删确认账本。缓存清理、DB 损坏需保留可用旧索引并报告一部分记录不可读，不能让整个工作台打不开。

并发写同一作用域使用锁或单写者队列；operationId 唯一，重试写同一事件幂等，不重复追加。进程崩溃后重启先读 journal，将未完成且有请求 ID 的记录标为 uncertain，等待核实，不伪造 finishedAt。

## 4. 查询接口与读模型

~~~text
history.list({
  sessionId, scopeKey,
  cursor?, limit?: 20,
  kind?: string[],
  status?: string[],
  from?, to?
}) -> { rows, nextCursor, total, truncatedRange }

history.detail({ sessionId, scopeKey, operationId }) -> operation
history.verify({ sessionId, scopeKey, operationId })
  -> { status: "confirmed"|"failed"|"still-unknown", checkedAt }
history.summarize({ sessionId, scopeKey, period })
  -> { operations, succeededItems, failedItems, uncertainItems }
~~~

list 行只返回摘要：时间、类型、目标项目/分支、状态、成功/失败数；detail 再取条目。支持按失败、部分成功、删除筛选。verify 只查询已有允许的远端状态或本地确认事实，不自动重发；核实成功把状态写为 confirmed 的事件并保留原始 uncertain 尝试供审计。

授权检查与 E6 一致，按当前会话有效作用域和当前用户；历史中项目名仅展示不可作为目标发起上传。历史记录不参与 E4 状态计算，除非通过确认账本和远端核实产生了新的确认/失败尝试事实。

## 5. 界面

入口：工作台顶栏“更多/历史”，或项目详情中的“同步记录”。界面以时间线或分组表格展示：

- 第一行摘要：时间、动作（首次发布 3 项、同步 2 项、忽略 1 项）、目标项目和分支、状态徽章。
- 展开看接口方法/路径和逐项结果；失败项显示可行动原因，不确定项显示“待核实”与“刷新状态”，不显示可自动重发按钮。
- 过滤支持全部、成功、部分成功、失败、待核实；分页每次 20 条。无记录时说明“完成一次同步或忽略后会记录在这里”，不假装加载失败。
- 点击接口可打开 E8 当前接口详情，但历史详情中的路径若已不存在要明确提示，不恢复旧契约到本地。
- 清除历史和清除扫描缓存分开，按钮在诊断/设置里并二次确认；说明清除历史不影响远端文档和本地确认。

## 6. 实现步骤

1. 定义 operation 与结果事件 schema，所有 commit、取消、删除、忽略、解除忽略均用统一事件写入器；在现有 publish journal 完成点调用。
2. 实现分作用域追加存储、幂等 operationId、索引、保留/裁剪和损坏恢复；用注入时钟测试 90 天和 1000 条边界。
3. 实现 list/detail/verify 与授权检查，读取时合并同一 operation 的状态更新而不复制行。
4. 在 E6 工作台添加历史视图与详情展开，复用状态徽章和错误文案；失败项链接回当前变更或 E8 详情。
5. 在提交结果页显示“查看本次记录”，刷新后可从历史确认同一 operationId，不依赖当前内存任务。
6. 真实项目执行一次成功同步、一次部分失败、一次不确定后回看三条记录，核对目标、条目和计数。

## 7. 测试与验收

自动化：

- 成功、部分成功、失败、取消、不确定各生成正确状态与 summary；总和等于 items 数，不重复计成功项。
- 同一 operationId 重放写入只保留一条；进程崩溃后重启未完成任务变 uncertain，不自动标 failure 或 success。
- 超出保留天数和条数时淘汰最旧并可读其余，保留上限有硬约束；索引和分片不一致能按规范重建。
- 历史不包含 API Key、请求头、完整响应或源码；错误信息被脱敏，路径和项目名按文本处理不执行。
- 其他会话或 scope 的 operationId 被拒绝；换绑后旧记录显示旧目标且不能拿旧 target 发起上传。
- verify 成功/失败只更新核实状态与追加证据，不发送新请求；历史查询不改变 E4 counts。
- list 分页按时间和 operationId 稳定，不重复不漏；筛选状态不丢失总数信息。

桌面：

- 完成一次同步后关闭工作台再打开历史，仍能看到本次操作、接口列表和目标。
- 待核实项可以刷新状态并显示结果；界面没有“一键重发全部未知项”。
- 清除历史只影响历史列表，不影响远端、当前基准或待处理变化。

## 8. 风险与非目标

- 历史不是备份：不能用历史撤销远端变更或恢复本地源码；需要回滚时重新基于当前事实生成变更并确认。
- 存储失败不能阻断同步，但会造成审计缺口；必须有重试/补录与明确诊断，不能悄悄丢事件。
- 日志保留与隐私需在设置中可解释；默认不保存完整 schema/源码，避免用户数据长期滞留。
- 多设备各自有本地历史，本项不做跨设备合并或团队审计平台。
