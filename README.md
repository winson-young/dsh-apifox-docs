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

启动对应配置后，从侧栏 **插件 → Apifox 文档** 打开设置。上传需要 Apifox 项目 ID 和系统级访问令牌。宿主环境变量 `APIFOX_ACCESS_TOKEN` 优先于已保存的令牌。令牌输入框留空保存时会保留原值。

打开 PHP 项目的主会话，调用 `apifox_docs_status` 确认配置，再用 `apifox_docs_scan` 查看识别出的接口。子目录项目应为各工具传入同一个 `root`。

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

首次调用 `apifox_docs_diff` 时，工具完整读取源码后把确定的接口保存为本地基线，并返回零条变更。后续调用列出接口新增、修改、删除与字段差异。传入 `includeUncertain: true` 可查看不确定的接口。超出 4 KiB 或 50 条时，工具返回摘要和完整报告路径。

调用 `apifox_docs_baseline` 的 `show` 查看统计，使用 `ignore` 或 `unignore` 管理指定的 `endpointIds`。忽略的接口再次改动时会重新提示。执行 `reset` 后，下次完整读取源码时重建基线。扫描、差异和基线工具使用同一个 `root`。

基线保存在用户目录 `~/.dsh/apifox-docs/baselines/`。有 Git 时按仓库、项目子目录和当前分支隔离，无 Git 时按项目实际目录隔离。动态路由、源码读取错误或扫描范围变更都会使本次比较跳过删除判断。差异和基线工具可以离线使用，也无需 Apifox 令牌。

## 同步到 Apifox

`apifox_docs_sync` 把选中的接口上传到 Apifox 项目。必须同时给出 `endpointIds` 和 `confirm: true`；接口 ID 必须在本次重新扫描中命中，否则整次调用不会发出任何请求。

~~~json
{"endpointIds":["GET /v2/assets/{id}"],"confirm":true}
~~~

先加 `"dryRun": true` 可以只生成并校验 OpenAPI 文档，不访问网络。正式上传按每批 50 个接口串行进行，并合并各批返回的计数。任何一个接口失败都会让 `ok` 为 false，原因写在 `errors` 中，已完成的批次不会回滚。

默认使用 `AUTO_MERGE` 合并策略，不删除 Apifox 中的其他接口，也不改动已有目录归属。`overwriteBehavior` 还可选 `OVERWRITE_EXISTING`、`KEEP_EXISTING` 或 `CREATE_NEW`；`folderId`、`schemaFolderId`、`branchId`、`moduleId` 可覆盖设置页里的目标目录、分支和模块。

上传成功后，确认写入的接口会在本地基线标记为已同步，失败的接口保持 `pending`。没有本地基线时只给出提示，不会自动建立。认证失败、项目不存在或文档校验失败会立即停止后续批次；401/403/404/422 不重试，429 和 5xx 最多重试两次。

令牌只从宿主配置或 `APIFOX_ACCESS_TOKEN` 读取，不会出现在工具输出和日志中。输出超过 4 KiB 时，工具返回摘要和完整报告路径（`~/.dsh/apifox-docs/sync/`）。

## 自动检测接口改动

在项目主会话里运行一次 `apifox_docs_diff`。工具建立或读取本地基线后，在已启用监听的情况下自动监听该项目。子目录项目继续使用相同的 `root`。也可以调用 `apifox_docs_watch`，传入 `{"action":"start"}` 手动开启。

- 保存 PHP 源码后，连续事件默认合并到 1.5 秒的静默窗口中。两轮扫描至少间隔 60 秒。
- 调用 `apifox_docs_status` 查看 `watchStatus`，或调用 `apifox_docs_watch` 并传入 `{"action":"status"}`。状态包含最后检测时间、待确认数量及新增、修改、删除接口。发现删除只供核对，仍需在 Apifox 管理远端资源。
- 当前兼容版本使用状态查询显示待确认项。确认后，选择仍存在的接口 ID，按上文用 `apifox_docs_sync` 上传。
- 使用 `{"action":"stop"}` 停止当前会话的监听，之后可用 `start` 恢复。设置页的监听开关控制整个插件。每个插件实例同时监听一个项目。

## 尚未实现

- 在设置页内直接查看差异和发起同步（M6）。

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

完整设计、架构、接口规范、里程碑与测试策略见 [开发文档](https://github.com/winson-young/dsh-apifox-docs/blob/master/DEVELOPMENT.md)。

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

启动该 Web 配置后，从侧栏 **插件 → Apifox 文档** 打开设置。输入项目 ID 并保存，再调用 `apifox_docs_status` 确认变更生效。令牌可在页面输入，也可从宿主环境变量 `APIFOX_ACCESS_TOKEN` 读取，环境变量优先。设置页的令牌输入框保持空白，留空保存会保留已存令牌。

如当前配置提供 `cordis_inspect_query`，可检查 `apifox-docs` 条目的 `application` 是否为 `applied`。`apifox_docs_status` 可查看配置和识别出的框架，`apifox_docs_scan` 可查看接口及诊断。

## License

[MIT](<LICENSE>)
