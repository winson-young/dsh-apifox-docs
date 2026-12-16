# dsh-apifox-docs

简体中文 · [English](<README.en.md>)
[![license](https://img.shields.io/badge/license-MIT-green)](<LICENSE>)

> 检测代码改动，确认后把受影响的接口同步到 [Apifox](https://apifox.com)。

这个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件静态扫描 ThinkPHP、Laravel 和 webman 项目的 HTTP 接口，生成 OpenAPI 3.0.3 文档，并在文件保存后记录本地基线差异。通过 DSH 工具查看待确认项后，选定接口并确认即可上传到 Apifox。

---

## 安装与配置

在终端执行以下命令。将 `web` 替换成实际使用的 DSH 配置名。

~~~bash
dsh plugin --profile web add dsh-apifox-docs
~~~

1. 打开 **设置 → Apifox 文档**，输入 Apifox 账号的系统级 API Key（API 访问令牌），点击 **连接并获取项目**。插件会拉取该账号有权访问的项目。宿主环境变量 `APIFOX_ACCESS_TOKEN` 优先于设置页中保存的令牌。
2. 打开 PHP 项目的主会话，展开右侧 **会话面板 → Apifox 文档**。搜索并选择项目，再保存绑定。每个会话独立保存自己的项目，重新打开会话后仍可使用。
3. 已使用旧版全局项目 ID 的会话需要选择一次项目。绑定同一项目后，旧目标目录、分支和模块设置仍适用于该项目。

在主会话面板绑定 Apifox 项目后，插件会在宿主后台识别 ThinkPHP、Laravel 或 webman 项目。多个候选目录时选择一次，后续工具默认使用所选目录，也可显式传入 `root`。面板显示初始化进度、接口统计及监听状态。关闭面板不会停止后台任务。

## 它解决什么

- 改完接口总要手动去 Apifox 补字段，经常忘；
- 文档和代码对不上，前端按文档对接就报错；
- 现有工具要么依赖 Git，要么依赖项目能跑起来，要么只支持一种语言。

本插件**不依赖 Git、不依赖运行时**，只读源码。

## 设计要点

| 要点 | 做法 |
|---|---|
| 不依赖 Git | 本地基线 + 接口定义指纹，改没改一目了然 |
| 语言无关 | 核心逻辑通用，内置 PHP（ThinkPHP、Laravel、webman）适配器，其他语言按适配器扩展 |
| 代码判断为主 | "接口定义变没变"由确定性规则判断，可解释、可测试、可离线；静态扫描会标记不确定项并提供诊断 |
| 用户确认才上传 | 不做静默同步；上传前显示变更清单与覆盖策略 |
| 最小破坏 | 默认不删除 Apifox 已有资源，默认 `AUTO_MERGE` 而非整体覆盖 |

## 工作方式

~~~text
保存 PHP 文件 → 比对本地基线 → 用工具查看待确认项 → 选定接口并确认 → 写入 Apifox → 更新基线
~~~

只改方法内部实现、日志、格式化时不会打扰你。路径、参数、校验规则、响应结构和文档注释等接口契约变更会出现在差异结果中。

## 接口扫描

在 DSH 中调用 `apifox_docs_scan` 可扫描当前工作区，返回接口方法、路径、参数、响应和解析诊断。`root` 可指定工作区内的子目录，`full: true` 可导出完整报告。

## OpenAPI 预览

先通过 `apifox_docs_scan` 取得接口 ID，再调用 `apifox_docs_preview` 生成选中接口的 OpenAPI 3.0.3 文档。扫描时指定了 `root` 的项目，预览时使用相同目录。

~~~json
{"endpointIds":["GET /v2/assets/{id}","POST /v2/assets"],"output":"file"}
~~~

默认的 `summary` 模式返回路径、接口数、字段数、大小和警告。`file` 模式额外返回导出文件路径。可以在 Apifox 测试项目的手动导入页面选择 OpenAPI/Swagger 并上传 JSON，核对接口、参数、请求体和响应。预览可以离线使用。[Apifox 导入说明](https://docs.apifox.com/import-openapi-swagger)

## 本地基线与差异

绑定后自动建立本地基线。仅本地发现的接口不会自动上传。`apifox_docs_diff` 会列出新增、修改和删除，`includeUncertain: true` 可查看不确定的接口。

## 首次发布到 Apifox

在会话面板点击「预览首次上传」，核对项目、目标分支、模块、目录、写入方式和数量，再点「确认上传」。计划有效期为 5 分钟。项目或内容变化后需重新预览。首次清单排除已有确认、已忽略、失败待核对和不确定的接口。已确认后有变化的接口单独选择同步。

新版按实际目标分开保存观测、确认、忽略和尝试记录。开发版 v1 基线不迁移、不备份。重建后旧确认和忽略信息不会沿用，远端可能已有同名接口，请在首次发布前核对。新版 `reset` 只清除观测。

调用 `apifox_docs_baseline` 的 `show` 查看统计，使用 `ignore` 或 `unignore` 管理指定的 `endpointIds`。忽略的接口再次改动时会重新提示。执行 `reset` 后，下次完整读取源码时重建基线。扫描、差异和基线工具使用同一个 `root`。

基线保存在用户目录 `~/.dsh/apifox-docs/baselines/`。有 Git 时按仓库、项目子目录和当前分支隔离，无 Git 时按项目实际目录隔离。基线同时区分绑定的 Apifox 项目与目标分支。动态路由、源码读取错误或扫描范围变更都会使本次比较跳过删除判断。差异和基线工具可以离线使用，也无需 Apifox 令牌。

## 同步到 Apifox

`apifox_docs_sync` 把选中的接口上传到 Apifox 项目。必须同时给出 `endpointIds` 和 `confirm: true`；接口 ID 必须在本次重新扫描中命中，否则整次调用不会发出任何请求。

~~~json
{"endpointIds":["GET /v2/assets/{id}"],"confirm":true}
~~~

先加 `"dryRun": true` 可以只生成并校验 OpenAPI 文档，不访问网络。正式上传按每批 50 个接口串行进行，并合并各批返回的计数。任何一个接口失败都会让 `ok` 为 false，原因写在 `errors` 中，已完成的批次不会回滚。

默认使用 `AUTO_MERGE` 合并策略，不删除 Apifox 中的其他接口，也不改动已有目录归属。`overwriteBehavior` 还可选 `OVERWRITE_EXISTING`、`KEEP_EXISTING` 或 `CREATE_NEW`。`folderId`、`schemaFolderId`、`branchId`、`moduleId` 可用于为本次同步指定项目内目标。

每批上传前保存未确认状态，收到明确成功响应才记录发送版本。关闭面板不影响任务，取消会停止后续批次，已发送的请求仍可能生效。超时或返回计数不明时不会自动重发。先核对远端，再点「预览失败重试」。宿主重启后中断的任务不会自行续传。

令牌只从宿主配置或 `APIFOX_ACCESS_TOKEN` 读取，不会出现在工具输出和日志中。输出超过 4 KiB 时，工具返回摘要和完整报告路径（`~/.dsh/apifox-docs/sync/`）。

## 自动检测接口改动

基线就绪后默认开始监听。宿主运行期间，关闭面板或卸载会话视图后仍可持续检测。多个会话共享同一真实目录的观察资源和相同扫描范围的解析结果，按实际 Apifox 目标独立计算变化。默认最多同时观察 8 个目录、并行解析 2 个目录，超额排队。

- 保存 PHP 源码后，连续事件默认合并到 1.5 秒的静默窗口中。两轮扫描至少间隔 60 秒。
- 打开会话面板的「Apifox 文档 → 变更工作台」，搜索和筛选接口，展开查看字段差异，点击源码位置查看 PHP 方法。每页 20 条。勾选后预览并确认同步、忽略或解除忽略。所选版本发生改变时需重新核对。
- 点击「暂停监听」只暂停当前绑定会话。工具 `stop` 同样保存暂停意愿。重载或换绑后仍保持暂停，仅会话面板「继续监听」可恢复。暂停不会取消已确认的上传。

## 删除远端接口

只有扫描完整、曾确认上传且本地已移除的接口可单独预览删除。请核对目标和远端 ID。此操作使用 Apifox CLI 的服务接口，无法确认唯一匹配时会停止。删除无法撤销，遇到超时或部分失败请先核对远端。忽略只影响本地。

## 环境要求

- DSH `0.2.0` 至 `0.3.0`（含上限）。版本声明也包含 `0.2.0`、`0.2.1`、`0.2.2`、`0.2.3` 和 `0.3.0` 系列的预发布版，最低为 `0.2.0-rc.1`；
- 上传需要 Apifox 项目和**系统级访问令牌**（Apifox → 账号设置 → API 访问令牌）。本地扫描、预览和差异可离线运行；
- 扫描支持 ThinkPHP、Laravel 和 webman 项目。

> 不需要本地安装 PHP，不需要 Composer，也不需要项目能启动。

## 限制（v1）

- 动态拼接的路由、运行时组装的响应结构无法完整解析，会标记为"不确定"而不是瞎猜；
- 不会自动删除 Apifox 中已消失的接口；
- 只支持 Apifox，不支持 YApi / SwaggerHub 等；
- 静态解析对复杂框架特性的覆盖有限，解析不出的部分会在结果里说明原因。

## 开发

完整设计见 [开发文档](https://github.com/winson-young/dsh-apifox-docs/blob/master/DEVELOPMENT.md)。[自动初始化设计](docs/auto-baseline-design.md) 中的阶段 A、B、C 已实现，后续阶段仍在规划中。日常使用体验的重构方案见 [体验重构开发文档](docs/ux-redesign/README.md)，包含每一项的需求、数据设计、接口、实现步骤和验收标准；这些文档是待实施设计，不代表功能已经上线。

在本仓库根目录安装开发依赖并运行测试。

~~~bash
npm ci
npm test
~~~

已在 `0.2.0-rc.1`、`0.2.1-rc.5`、`0.2.2-rc.5`、`0.2.3-alpha.4` 和 `0.3.0-rc.2` 上验证本地安装、浏览器设置页和配置保存。

在本仓库根目录将插件安装到 DSH Web 配置。

~~~bash
dsh plugin --profile web add .
~~~

启动该 Web 配置后，按上文连接并为当前会话选择项目，再调用 `apifox_docs_status` 核对绑定。项目目录通过 [Apifox CLI 的项目列表功能](https://docs.apifox.com/doc-5637756#项目管理)所用的接口读取，无需安装 CLI。

如当前配置提供 `cordis_inspect_query`，可检查 `apifox-docs` 条目的 `application` 是否为 `applied`。`apifox_docs_status` 可查看配置和识别出的框架，`apifox_docs_scan` 可查看接口及诊断。

## License

[MIT](<LICENSE>)
