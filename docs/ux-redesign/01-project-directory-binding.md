# E1：项目目录永久绑定

- 已完成源码实现和自动化测试，待真实宿主与 Apifox 联调。
- 优先级：P0
- 所属阶段：Sprint 1
- 依赖：无
- 被依赖：E2、E3、E5、E10
- 对应产品目标：同工作区新开会话或在重新加载 DSH 后，本地目录仍保持与 Apifox 项目的绑定关系，用户不再为每个会话重新选项目。

## 实现与升级说明

目录绑定由 [project-bindings.js](../../lib/project-bindings.js) 管理。实际存储采用正整数项目 ID 和随机 UUID 版本，未指定目标覆盖项时 `target` 为 `null`。写入前按真实目录和磁盘版本校验。旧 `session-projects` 文件保留在原处，升级后需按目录重新绑定。

[会话上下文](../../lib/session-project-context.js) 维护目录订阅和临时覆盖。`session-preferences` 仅记录本地选根、暂停状态及其所属会话和版本。主会话释放时清除覆盖，关闭面板不清除。插件启动时恢复宿主中的活动主会话，历史会话在访问时解析。

面板使用 `overview` / `refresh` 读取目录与当前目标，`selectRoot` 只接受宿主发现的候选 ID。`bind` 的 `mode` 分为 `directory`、`session-override` 和 `restore`，传入当前 `revision` 防止覆盖并发更改。`autoStatus` 分别返回 `bindingRevision` 与 `directoryRevision`，以便临时覆盖期间仍能展示最新的恢复目标。

以下章节保留原始需求和设计示例，具体字段以上述实现说明为准。

## 1. 当前问题

当前绑定保存在插件数据目录下的 session-projects/<sessionId 哈希>.json，记录会话、workspaceRoot、localRoot 和 Apifox projectId。sessionId 每次新对话都会变化，所以同一项目在新会话里必然显示“尚未选择项目”。这造成三个直接问题：

1. 日常写代码的用户每开一个会话都被要求重新搜索、下拉选择并保存 Apifox 项目。
2. 自动初始化和监听依赖会话绑定，新会话不会自动接上已有项目。
3. 用户无法区分“这个本地目录对应的 Apifox 项目”和“临时想在当前会话查看另一个项目”。

现有状态中的 projectId 来自会话绑定，扫描根来自会话记录；如果不先改绑定模型，E2 的快速监听和 E5 的精简面板都没有稳定的默认目标。

## 2. 目标与非目标

目标：

- 一个本地项目目录只保存一份持久绑定，后续新会话默认继承。
- 当前会话允许临时覆盖项目，不修改目录的持久绑定，也不影响其他会话。
- 多个工作区或一个工作区里的多个 PHP 项目互不串扰。
- 修改绑定必须经过显式操作；后台不能因为目录名相似而自动改绑。
- 换绑时取消旧目标正在进行的初始化或上传，但不删除任何远端数据。

非目标：

- 不实现跨机器同步绑定，不把 API Key 或绑定写入仓库。
- 不自动合并不同工作区的同名目录；绑定以规范化后的本机路径为键。
- 不在本阶段做复杂项目推荐，E10 只提供推荐来源。

## 3. 绑定身份与优先级

参与解析的因素：

- workspaceRoot：DSH 当前工作区，只用于发现候选目录，不作为绑定身份。
- projectRoot：实际被扫描的本地项目根，必须位于当前工作区内。
- canonicalRoot：projectRoot 经 realpath 规范化后的路径，Windows 处理盘符大小写和目录大小写。符号链接指向同一目录时视为同一项目。
- sessionId：用于存放本次会话的临时覆盖和监听租约，不用于持久项目绑定。

解析顺序固定为：

1. 当前会话存在有效临时覆盖：使用临时覆盖的 projectId 和 localRoot；这是本次会话最高优先级。
2. 当前会话没有覆盖：使用 canonicalRoot 对应的目录绑定。
3. 没有目录绑定：进入首次绑定状态，可以展示 E10 的推荐，但必须由用户确认。

同一会话选择了另一个本地目录时，该目录若有自己的目录绑定，仍按上述顺序解析，不复制旧目录的项目 ID。

## 4. 持久数据模型

新文件位置：

~~~text
~/.dsh/apifox-docs/project-bindings/<sha256(canonicalRoot)>.json
~~~

单条记录：

~~~json
{
  "version": 1,
  "rootKey": "sha256 值，仅用于定位文件",
  "projectRoot": "D:/work/shop-admin",
  "workspaceRoot": "D:/work/shop-workspace",
  "projectId": "123456",
  "projectName": "商城后台",
  "target": {
    "branchId": null,
    "moduleId": null,
    "folderId": null,
    "schemaFolderId": null,
    "overwriteBehavior": "AUTO_MERGE"
  },
  "revision": 3,
  "createdAt": "ISO-8601",
  "updatedAt": "ISO-8601"
}
~~~

规则：

- rootKey 由规范化路径计算，projectRoot 写规范化路径；realpath 失败时返回 PROJECT_ROOT_INVALID，不退回猜测。
- projectId 与 projectName 以 Apifox 目录返回为准。target 只保存用户明确选择的覆盖项；未选择写 null，不把运行中计算的默认值固化进文件。
- 不保存 API Key、扫描结果、接口快照或源码。文件权限仅当前用户可读写，使用临时文件加同目录原子重命名；并发写使用 revision 比较，过期返回 BINDING_CHANGED。
- 单条文件大小上限 64 KB。损坏或版本不认识的记录按无绑定处理并保留原文件供诊断，不能悄悄覆盖或当作空项目绑定。
- sessionId 不再出现在目录绑定文件中。临时覆盖保存在内存中的 SessionRegistry，进程重启后消失，新会话回到目录绑定。

会话级临时覆盖结构只存在于内存：

~~~text
sessionId -> { workspaceRoot, localRoot, projectId, projectName, revision, overridesAt }
~~~

提供“恢复使用目录默认绑定”操作，即删除该会话的覆盖。

## 5. 绑定变更的副作用

更换或清除绑定是一个事务边界，顺序固定：

1. 校验目标 projectId 可用，校验 localRoot 属于该会话工作区和允许的目录。
2. 若该会话或共享目录存在旧作用域的自动初始化、监听扫描或上传计划，调用取消并递增作用域 epoch。
3. 写入新绑定或新覆盖，返回新 revision。
4. 重新解析作用域并按需启动自动初始化或监听。
5. 旧任务即使稍后返回，也必须比较 epoch 与目标 projectId；不一致则丢弃结果，不能写确认账本、变更记录或发通知。

目录级的自动初始化是“项目作用域”而不是“会话作用域”。同一目录下多个会话可以共享扫描结果，但同步确认必须带发起会话、projectId、分支和计划版本，换绑只取消绑定到旧项目的那部分任务，不取消另一个会话仍需要的共享扫描。

## 6. API 与适配现有代码

建议把 lib/session-projects.js 拆成两个能力，而不是继续在一个文件里用 sessionId 查绑定：

- lib/project-bindings.js：目录绑定存储、CAS、查询、清理孤儿、返回来源（directory 或 session-override）。
- lib/session-project-context.js：当前会话的工作区、临时覆盖、解析后的 project context、订阅和失效事件。

服务层接口：

~~~text
resolve(sessionId, workspaceRoot, { localRoot? }) -> ProjectContext | Unbound
bindDirectory({ canonicalRoot, projectId, target, expectedRevision }) -> DirectoryBinding
clearDirectory({ canonicalRoot, expectedRevision })
setSessionOverride({ sessionId, localRoot, projectId, target })
clearSessionOverride({ sessionId })
~~~

ProjectContext 至少包含：source（directory 或 session-override）、canonicalRoot、workspaceRoot、projectId、projectName、target、revision、scopeKey。scopeKey 继续由现有项目身份能力生成，必须包含本地目录与项目身份，不能只以 sessionId 生成。

RPC 入口（名称可随现有风格调整，但语义不变）：

- projectOverview：一次返回目录绑定、会话覆盖、当前有效目标和可用操作，不要求前端自己拼。
- bindDirectory：保存持久绑定。
- clearSessionOverride：回到目录默认值。
- clearDirectoryBinding：仅在用户明确断开时使用。

兼容处理：开发期不迁移旧 session-projects 数据；升级后旧会话文件不读取，也不能造成半绑定。首次启用新版本时允许清理旧目录，但必须只删除确认属于本插件的旧格式文件。

## 7. 界面与操作流程

首次进入一个未绑定项目：

1. 识别工作区内的本地候选根目录；只有一个时展示“绑定到 Apifox 项目”。
2. 用户选择 Apifox 项目并确认，一次写入目录绑定；不要求再开一个会话。
3. 绑定成功后立即显示项目名、目录和“正在检查/正在监听”，随后由自动初始化接管。

已有目录绑定的后续会话：

- 打开即显示“商城后台 · D:/work/shop-admin”，不出现项目搜索框，也不要求点保存。
- 提供“仅本次会话切换项目”，在界面中明确标记临时覆盖；退出或重新打开会话后回到目录默认。
- 持久绑定只有用户主动选择“更换此目录的项目”才修改。修改前提示旧目标未完成的上传会取消，不提示删除远端接口。

引导不要用多个折叠区堆叠；首次设置和更换项目的对话框都复用同一项目选择组件，并在保存失败时保留当前输入和明确错误。

## 8. 实现步骤

1. 新建 project-bindings 存储和单元测试，验证路径规范化、哈希、权限、原子写、CAS 和损坏恢复。
2. 新建会话上下文解析器及内存 SessionRegistry；提供事件：目录绑定变化、会话覆盖变化、上下文失效。
3. 改造配置解析和项目状态 RPC，统一通过 ProjectContext 取 projectId、target 和扫描根；禁止调用方自行读 session-projects 文件。
4. 改造自动初始化和监听启动：绑定成功触发；新会话命中目录绑定后复用已有初始化和扫描；旧 epoch 结果丢弃。
5. 改造面板的首次绑定、临时切换、换绑确认和错误文案。
6. 清理旧 session-projects 路径的读写与误导性状态字段，补充 README 和升级说明。

## 9. 测试与验收

自动化测试至少覆盖：

- 同一 canonicalRoot 在两个不同 sessionId 下解析到同一 projectId；新会话无需写文件即可继承。
- 会话临时覆盖只在当前会话生效，另一个会话仍使用目录绑定；覆盖清除后立即回到默认。
- 两个不同 PHP 子目录各自绑定不同 Apifox 项目，互不串数据。
- 符号链接和 Windows 路径大小写指向同一项目；不存在目录和越界目录被拒绝。
- 两个写者用同一 revision 修改目录绑定，只有一个成功，另一个得到 BINDING_CHANGED。
- 换绑时取消旧初始化；旧任务晚到后不能写确认、不能通知、不能上传。
- 损坏绑定文件返回可理解的未绑定/损坏原因，不使整个插件启动失败。

产品验收：

- 首次给目录绑定一次后，新开 3 个会话都不再出现项目选择或保存按钮。
- 同一工作区两个本地项目分别绑定后，各自状态、变更数量与上传目标正确。
- 在会话 A 临时切换项目，不影响会话 B 或目录默认；重开会话 A 后恢复默认。

## 10. 风险与开放点

- 多 worktree：不同 worktree 路径默认是不同绑定；是否需要“仓库级默认绑定”不在本次范围，后续可用 E10 推荐同一项目，不能隐式共享。
- 目录重命名：旧绑定会变成孤儿，选择新目录后要允许用户重新绑定，并用用户操作清理孤儿记录。
- 绑定与上传锁：目录变更频繁时必须以 scopeKey 和 epoch 做保护，不能只靠前端取消按钮。
