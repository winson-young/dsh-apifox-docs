# dsh-apifox-docs 开发文档

> 版本：v0.1.0
> 更新日期：2026-12-15
> 仓库：https://github.com/winson-young/dsh-apifox-docs
> 状态：已实现扫描、预览、基线差异、Apifox 同步和文件监听（M0–M5）。M2 的 Apifox 网页手动导入尚待单独验证

---

## 1. 项目概述

### 1.1 一句话

**dsh-apifox-docs** 是一个 DeepSeek Harness（DSH）插件。它扫描 PHP 项目的 HTTP 接口，保存后计算接口差异，供用户通过状态工具查看和选择。用户确认后，插件把选定接口以 OpenAPI 格式写入 Apifox。

### 1.2 要解决的问题

后端项目里接口文档长期落后于代码：

- 改完接口要手动去 Apifox 补字段，经常忘；
- 文档和代码对不上，前端按文档对接就报错；
- 现有工具要么依赖 Git（要求干净的提交纪律），要么依赖运行时（启动项目、反射），要么只覆盖某一种语言。

本插件不要求 Git，不要求项目能跑起来，只读源码。

### 1.3 目标用户

- 用 DSH 写后端代码、同时用 Apifox 管理接口文档的开发者；
- 首版针对 PHP（ThinkPHP、Laravel、webman），核心支持按语言扩展。

### 1.4 设计原则

| 原则 | 含义 |
|---|---|
| **不依赖 Git** | 用本地基线 + 内容指纹判断变化，不需要 `git status`、不需要提交纪律、不需要干净工作区 |
| **语言无关的核心** | 文件监听、基线、差异、状态查询、Apifox 上传都是通用逻辑；"从源码提取接口"由可插拔 adapter 完成 |
| **代码判断为主，AI 为辅** | "接口定义有没有变"由确定性规则判断，可解释、可测试、可离线；AI 只处理静态分析不确定的部分 |
| **用户确认才上传** | 任何写入 Apifox 的动作都必须经过用户显式确认，不做静默同步 |
| **最小破坏** | 默认不删除 Apifox 中已有资源，覆盖策略可配置，上传前给出影响范围 |
| **可解释** | 每个候选变更都要说明"为什么认为它变了"，解析不确定的地方显式标记，不猜测 |

### 1.5 非目标（v1 明确不做）

- 不做自动删除 Apifox 里代码中已消失的接口；
- 不做后台静默上传（无确认）；
- 不做运行时反射 / 启动 PHP 进程解析（v1 纯静态）；
- 不支持 YApi、SwaggerHub 等其他平台（架构留口，v1 只做 Apifox）；
- 不生成完整业务文档（只生成接口契约：路径、参数、请求体、响应结构、注释）；
- 不替代 Apifox 本身的可视化编辑。

---

## 2. 用户视角的完整流程

### 2.1 首次使用

1. 安装插件：`dsh plugin --profile web add dsh-apifox-docs`（或插件管理页添加）；
2. 打开插件设置，填写：
   - Apifox **项目 ID**（Apifox 项目 URL 里的数字）；
   - **Access Token**（Apifox → 账号设置 → API 访问令牌，系统级令牌）；
   - 可选：目标目录 ID、目标分支、覆盖策略；
3. 调用 `apifox_docs_scan` 查看识别出的接口和诊断。
4. 首次调用 `apifox_docs_diff` 完整读取源码后，工具将确定的接口保存为本地基线并返回零条变更。

### 2.2 日常使用（核心链路）

~~~text
保存 PHP 文件 → 监听防抖与限频 → 静态扫描 → 比对本地基线
  ├── 接口契约相同 → 无待确认项
  └── 接口契约变化 → 用 apifox_docs_watch 或 apifox_docs_status 查看
         ├── 通过 apifox_docs_baseline 的 ignore 操作记录忽略指纹
         └── 选定接口并确认 → 用 apifox_docs_sync 生成 OpenAPI 并上传
                  ├── 成功 → 更新已写入接口的基线
                  └── 部分失败 → 保留失败项并报告原因
~~~

### 2.3 边界场景

| 场景 | 行为 |
|---|---|
| 接口从代码中删除 | 提示"Apifox 中可能还保留此接口"，不自动删除，用户可手动处理或忽略 |
| 解析失败 / 动态路由 | 标记 `uncertain`，不进入自动候选；可用 `apifox_docs_diff` 的 `includeUncertain` 查看原因 |
| 项目里没有可用 adapter | 不报错，提示"未检测到受支持的语言/框架"，工具返回空清单 |
| 用户没配 Token | 扫描、预览可用；上传时返回明确错误，引导去设置 |
| 改动了公共文件（model/service/helper） | 由静态扫描结果和接口指纹决定是否有差异 |
| 同时改多个文件 | 合并文件事件后重新比较基线 |
| 连续保存多次 | 防抖合并（默认 1500ms），状态工具展示最近一次检测结果 |

---

## 3. 总体架构

### 3.1 分层

~~~text
┌──────────────────────────────────────────────────────────────┐
│  交互层  DSH 工具 / 配置页 / （规划）侧边栏清单    │
├──────────────────────────────────────────────────────────────┤
│  编排层  变更候选生成 → 查询 → 确认 → 上传 → 基线更新           │
├──────────────────────────────────────────────────────────────┤
│  差异层  基线读写 / 指纹计算 / diff / 忽略记录                  │
├──────────────────────────────────────────────────────────────┤
│  解析层  Adapter 注册表 + PHP adapter（未来：Java/Node/Go...）  │
├──────────────────────────────────────────────────────────────┤
│  触发层  会话工具事件 / turn 结束重扫 / fs.watch / 手动工具     │
├──────────────────────────────────────────────────────────────┤
│  集成层  Apifox 客户端（import-openapi / export-openapi）       │
├──────────────────────────────────────────────────────────────┤
│  基础层  配置 / 路径解析 / 日志脱敏 / 原子写 / 错误模型          │
└──────────────────────────────────────────────────────────────┘
~~~

### 3.2 模块职责

| 模块 | 文件（计划） | 职责 |
|---|---|---|
| 插件入口 | `lib/index.js` | 读取配置、注册工具、挂载设置页、启动 watcher、注册清理 |
| 配置 | `lib/config.js` | schemastery 配置 schema、默认值、路径解析 |
| Adapter 注册表 | `lib/adapters/index.js` | 按 id 注册、自动探测、按扩展名路由 |
| PHP adapter | `lib/adapters/php/*.js` | 框架探测、路由解析、控制器解析、校验规则解析、响应结构解析 |
| 扫描器 | `lib/scan.js` | 调用 adapter、合并结果、产出 `EndpointDescriptor[]` 与诊断信息 |
| 指纹 | `lib/fingerprint.js` | 规范化 JSON → sha256 → 短哈希 |
| 基线 | `lib/baseline.js` | 读写基线文件、原子写、版本校验、按项目隔离 |
| 差异 | `lib/diff.js` | 当前扫描结果 vs 基线 → `ChangeItem[]` |
| 触发 | `lib/triggers/*.js` | 会话事件、turn 结束、文件监听、手动触发 |
| 询问 | `lib/ask.js` | 生成询问文案、合并批次、记录忽略 |
| OpenAPI | `lib/openapi.js` | `EndpointDescriptor` → OpenAPI 3.0 文档（子集） |
| Apifox 客户端 | `lib/apifox.js` | 鉴权、上传、导出、重试、响应解析、token 脱敏 |
| 工具 | `lib/tools.js` | 注册 `apifox_docs_*` 系列工具 |
| 错误脱敏 | `lib/apifox-client.js` | 清理接口错误中的令牌 |

### 3.3 目录结构（计划）

~~~text
dsh-apifox-docs/
├── package.json
├── cordis.patch.yml
├── README.md
├── DEVELOPMENT.md
├── LICENSE
├── lib/
│   ├── index.js
│   ├── config.js
│   ├── scan.js
│   ├── fingerprint.js
│   ├── baseline.js
│   ├── diff.js
│   ├── openapi.js
│   ├── apifox.js
│   ├── ask.js
│   ├── tools.js
│   ├── log.js
│   ├── adapters/
│   │   ├── index.js
│   │   └── php/
│   │       ├── index.js        # adapter 入口：detect / scan / watchPaths
│   │       ├── detect.js       # 框架探测
│   │       ├── routes.js       # 路由解析（ThinkPHP、Laravel、webman）
│   │       ├── controller.js   # 控制器方法解析
│   │       ├── validation.js   # Respect\Validation / FormRequest 规则
│   │       ├── response.js     # json([...]) / success() 响应结构
│   │       └── types.js        # PHP 类型 → OpenAPI schema 映射
│   ├── triggers/
│   │   ├── session.js
│   │   ├── rescan.js
│   │   └── watcher.js
│   └── ui/                     # 可选阶段
│       └── client.js
├── test/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
│       ├── thinkphp-basic/
│       └── laravel-basic/
└── scripts/
    └── mock-apifox-server.mjs
~~~

---

## 4. 领域模型

### 4.1 EndpointDescriptor（语言无关的接口描述）

adapter 的唯一输出格式，核心层只认这个结构。

~~~ts
type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

interface ParamDescriptor {
  in: "path" | "query" | "header" | "cookie";
  name: string;
  required: boolean;
  schema: SchemaNode;
  description?: string;
  example?: unknown;
}

interface SchemaNode {
  type?: "string" | "integer" | "number" | "boolean" | "array" | "object" | "null";
  format?: string;            // int64 / date-time / uuid ...
  enum?: unknown[];
  items?: SchemaNode;
  properties?: Record<string, SchemaNode>;
  required?: string[];
  nullable?: boolean;
  description?: string;
  example?: unknown;
  raw?: string;               // 解析不确定时保留原始表达，便于人工核对
}

interface EndpointDescriptor {
  id: string;                 // 稳定标识：METHOD + " " + 归一化路径，如 "GET /api/user/{id}"
  method: HttpMethod;
  path: string;               // 归一化后的路径
  rawPath?: string;           // 源码中的原始路径写法
  name?: string;              // 接口名 / 方法名
  summary?: string;           // 注释首行
  description?: string;       // 注释全文
  tags?: string[];
  params: ParamDescriptor[];
  requestBody?: { contentType: string; schema: SchemaNode; required: boolean };
  responses: { status: string; description?: string; schema?: SchemaNode }[];
  source: { file: string; line: number; framework: string };
  confidence: "certain" | "uncertain";
  notes?: string[];           // uncertainty 的原因，逐条说明；会显示给用户
}
~~~

### 4.2 ChangeItem

~~~ts
interface ChangeItem {
  id: string;
  kind: "added" | "modified" | "removed" | "uncertain";
  endpoint?: EndpointDescriptor;      // removed 时为空
  previousFingerprint?: string;
  currentFingerprint?: string;
  reasons: string[];                  // 人类可读的变更原因
  source?: { file: string; line: number };
  confidence: "certain" | "uncertain";
}
~~~

### 4.3 基线文件格式

路径：`~/.dsh/apifox-docs/baselines/<projectKey>.json`
`projectKey` 取身份的 SHA-256 前 24 位。Git 身份包含标准化后的 origin（无 origin 时取 Git 公共目录）、仓库内项目相对路径和 Git 分支，游离 HEAD 以提交标识区分。Git 不可用时采用项目实际路径。Apifox 项目 ID 和目标分支 ID 也参与隔离。Git 探测只读取本地信息。

~~~json
{
  "version": 1,
  "projectRoot": "D:/Projects/lonsdor-center",
  "key": "5ba9563ba9563ba9563ba956",
  "mode": "git",
  "branch": "master",
  "projectId": 1234567,
  "createdAt": "2026-12-15T09:00:00.000Z",
  "updatedAt": "2026-12-15T09:30:00.000Z",
  "endpoints": {
    "GET /api/v1/user/{id}": {
      "fingerprint": "3f9a1c2d",
      "contract": {},
      "status": "synced",
      "source": { "file": "app/api/controller/User.php", "line": 42 },
      "confidence": "certain"
    },
    "POST /api/v1/order": {
      "fingerprint": "7b21e0aa",
      "contract": {},
      "status": "ignored",
      "ignoredAt": "2026-12-15T09:10:00.000Z",
      "ignoredBy": "user",
      "source": { "file": "app/api/controller/Order.php", "line": 18 }
    }
  },
  "meta": {
    "adapter": "php",
    "framework": "thinkphp",
    "lastFullScanAt": "2026-12-15T09:00:00.000Z"
  }
}
~~~

字段说明：

- `status` 的值包括 `synced`（M3 已纳入本地初始快照）、`pending`（待重新确认）和 `ignored`（用户明确忽略）。
- `fingerprint` 是接口定义指纹。`contract` 为字段差异比较索引，记录字段名、类型和摘要。凭据以及完整请求和响应样例不进入基线。

写入同一份基线时使用项目锁，临时文件写完后原子替换，最大 1 MiB 或 5000 项。无效版本和损坏文件会在重建前备份。

---

## 5. Adapter 规范

### 5.1 接口定义

~~~ts
interface DetectionResult {
  applicable: boolean;
  language: string;
  framework?: string;         // thinkphp | laravel | ...
  evidence: string[];         // 命中的证据，如 "composer.json requires topthink/framework"
}

interface ScanOptions {
  projectRoot: string;
  changedFiles?: string[];    // 为空表示全量
  include?: string[];         // glob
  exclude?: string[];         // glob
  signal?: AbortSignal;
}

interface ScanResult {
  endpoints: EndpointDescriptor[];
  diagnostics: { level: "info" | "warn" | "error"; file?: string; line?: number; message: string }[];
}

interface LanguageAdapter {
  id: string;                 // "php"
  displayName: string;        // "PHP (ThinkPHP / Laravel / webman)"
  fileExtensions: string[];   // [".php"]
  detect(projectRoot: string): Promise<DetectionResult>;
  scan(options: ScanOptions): Promise<ScanResult>;
  watchPaths(projectRoot: string): { include: string[]; exclude: string[] };
}
~~~

**约定：**

- adapter 不直接生成 OpenAPI，只产出 `EndpointDescriptor`；转换由核心 `lib/openapi.js` 完成（保证跨语言一致）；
- adapter 不写文件、不发网络请求、不读基线；
- adapter 遇到无法解析的结构，返回 `confidence: "uncertain"` + `notes`，不抛异常；
- adapter 必须可单测：入参是目录路径，出参是纯数据。

### 5.2 路径与 id 规范化

1. 去掉尾部斜杠（根路径除外）；
2. `/:id`、`/<id>`、`/{id}` 统一为 `/{id}`；
3. 可选段 `/:id?` 记为 `{id}` 并标记 `required: false`；
4. 正则约束 `/:id(\\d+)` 归一为 `/{id}`，原始表达式放在 `rawPath`；
5. id = `METHOD + " " + path`，方法名大写。

### 5.3 PHP adapter（v1 范围）

#### 5.3.1 框架探测

| 信号 | 判定 |
|---|---|
| `composer.json` 的 `require` 含 `topthink/framework` 或 `topthink/think` | ThinkPHP |
| `composer.json` 的 `require` 含 `laravel/framework` | Laravel |
| `composer.json` 的 `require` 含 `workerman/webman-framework` 或 `webman/webman` | webman |
| 存在 `app/*/controller/*.php` 且无 composer.json | 按 ThinkPHP 风格尽力解析，置信度降级 |
| 无 Composer 清单，存在 Webman 启动入口、显式路由和控制器结构 | 按 webman 风格尽力解析，置信度降级 |

出现多个框架的直接依赖时，扫描报告会提示框架冲突。

#### 5.3.2 路由来源（按优先级）

1. **路由文件**：ThinkPHP 的 `route/*.php`、Laravel 的 `routes/api.php` 和 `routes/web.php`、webman 的 `config/route.php`。
2. **约定式路由**：`app/{module}/controller/{Name}.php` 的 public 方法（ThinkPHP 默认规则）；
3. **注解路由**：只有检测到注解扩展时才解析，否则标记 `uncertain`。

支持的写法（v1）：

~~~php
// ThinkPHP
Route::get('user/:id', 'api/User/read');
Route::post('order', 'api/Order/create');
Route::resource('article', 'api/Article');
Route::group('api/v1', function () { ... });

// Laravel
Route::get('/user/{id}', [UserController::class, 'show']);
Route::apiResource('orders', OrderController::class);
Route::middleware('auth')->group(function () { ... });

// webman
Route::get('/assets/{id}', [AssetController::class, 'show']);
Route::group('/v2', function () { ... });
~~~

webman 的可确定路由会复用通用路径规范化、控制器分析和响应模型。默认路由、属性路由和多应用路由依据可静态确定的配置，动态注册会给出位置和原因。

不支持的写法（标记 `uncertain` 并给出原因）：`Route::rule()` 动态拼接、`$path` 变量拼接、从配置读取前缀、`__call` 魔术方法、条件注册。

#### 5.3.3 控制器方法解析

对每个命中方法，提取：

| 信息 | 来源 |
|---|---|
| 方法名 → 接口名 | `public function read(...)` |
| 注释 | 方法上方 docblock：首行 → summary，其余 → description |
| 路径参数 | 方法签名 `int $id` 或 `$request->param('id')` |
| 查询参数 | `$request->param('page')`、`$request->get('page')`、`input('page')` |
| 请求体 | `$request->post()`、`$request->all()` + 校验规则 |
| 响应结构 | `json([...])`、`success()`、`error()`、`json(['code'=>0,'msg'=>'ok','data'=>...])` |
| 状态码 | `http_response_code(404)`、`abort(404)` |

#### 5.3.4 校验规则 → 请求 schema

| 来源 | 例子 |
|---|---|
| Respect\Validation | `Validator::intVal()->min(1)->notEmpty()->validate('id')` |
| ThinkPHP validate | `$this->validate($data, ['name' => 'require|max:25'])` |
| Laravel FormRequest | `rules(): ['name' => 'required|string|max:25']` |
| webman/validation | `Validator::make($request->post(), ['name' => 'required|string|max:25'])->validate()` |
| 手工判断 | `if (!isset($data['name']))` → 标记 `uncertain` |

规则映射表（示例）：

| 规则 | OpenAPI |
|---|---|
| `require` / `required` | `required: true` |
| `int` / `integer` | `type: integer` |
| `float` / `numeric` | `type: number` |
| `bool` / `boolean` | `type: boolean` |
| `array` | `type: array` |
| `max:25` | `maxLength: 25`（字符串）或 `maximum: 25`（数字） |
| `min:1` | `minimum: 1` |
| `in:a,b` | `enum: ["a","b"]` |
| `date` / `dateFormat` | `type: string, format: date` |
| `email` | `type: string, format: email` |
| `regex` | `pattern`（原样保留） |

#### 5.3.5 响应结构解析

只解析能确定的结构：

~~~php
return json(['code' => 0, 'msg' => 'ok', 'data' => [
    'id' => $user->id,
    'name' => $user->name,
]]);
~~~

推断 `data: { id: integer, name: string }`；字段类型来自变量来源（model 属性、强转、字面量），推不出的标 `uncertain` 并在 `notes` 里注明"字段 xxx 类型未知"。

不处理：`return $this->fetch()`（模板）、`response()->json($data)` 中 `$data` 来自远程接口、`__toString` 魔术方法。

#### 5.3.6 已知限制（写进 README）

- 动态路由、运行时拼接的返回结构无法解析；
- 跨文件常量、依赖注入容器里的实例类型推断有限；
- 不把注释里的 `@param` 作为唯一来源（有则用，无则从代码推）。

---

## 6. 变更检测

### 6.1 触发与生命周期

主会话第一次成功执行 `apifox_docs_diff` 后，监听器绑定到该会话和项目根。`apifox_docs_watch` 也可显式启动或停止监听。观察其他项目时先停止当前监听，或由同一会话显式指定新目录。会话关闭、插件卸载或实时配置关闭监听时释放句柄与定时器。

本地文件事件覆盖 DSH 内编辑和外部编辑器保存。`diff`、`baseline` 和 `sync` 的相关基线变更会要求监听重新比较。目录监听覆盖不全时，仍可用手动 `apifox_docs_diff` 获取差异。

### 6.2 合并与限频

连续事件合并后走同一条完整扫描与指纹比较流程，默认静默窗口 1.5 秒，连续事件等待窗口上限 10 秒。相邻扫描开始时间至少间隔 60 秒。单项目串行，正在扫描时收到的改动合并到下一轮。

### 6.3 基线与待确认状态

后台读现有基线。初次建立、重置、忽略和同步继续由相应工具执行。确定项进入待确认列表，不确定项单独计数。仅在基线与扫描范围一致且可完整判定时产生删除项。接口签名复用基线指纹来区分契约变化，输出最多 50 个接口 ID 并受字节上限约束。

监听快照写在 `~/.dsh/apifox-docs/watch/<projectKey>.json`，按项目、Git 分支与 Apifox 目标隔离。快照使用版本校验和原子替换，大小上限为 64 KiB，读写异常时继续使用内存状态。

### 6.4 监听范围

默认 include：

~~~text
app/**/*.php
route/**/*.php
routes/**/*.php
config/**/*.php
~~~

默认 exclude：

~~~text
vendor/**
node_modules/**
runtime/**
storage/**
public/**
tests/**
*.min.php
~~~

排除项可配置。监听以目录为单位，跳过隐藏目录和符号链接，Laravel 还会监听扫描器实际读取的 `bootstrap/app.php`。达到遍历或句柄预算时，状态标明覆盖范围不完整。

### 6.5 性能预算

| 指标 | 目标 |
|---|---|
| 防抖窗口 | 1500 ms，最长 10 秒，扫描限频另计 |
| 扫描间隔 | 至少 60 秒 |
| 单轮扫描软时限 | 15 秒，连续三次失败后停止监听 |
| 监听目录 | 最高 512 个 |
| 监听状态文件 | 64 KiB |
| 基线文件 | 1 MiB（最多 5000 个接口） |

---

## 7. 基线与差异

### 7.1 指纹算法

~~~text
canonical = JSON.stringify({
  method, path, params, requestBody, responses,
  summary, description, tags
}, sortedKeys)          // 键排序、去掉 undefined、数组保持语义顺序
fingerprint = sha256(canonical).slice(0, 8)
~~~

要求：

- 不含 `source.file`、`source.line`（行号漂移不算变更）；
- 不含 `confidence` / `notes`（解析质量变化不应触发"接口变了"）；
- 字段顺序、空白、注释格式不影响指纹（先规范化再哈希）；
- 指纹算法变更时，基线 `version` +1 并全量重建。

### 7.2 diff 规则

| 情况 | 判定 |
|---|---|
| 基线无此 id，当前有 | `added` |
| 基线有，当前无 | 扫描范围相同且路由可以完整判断时为 `removed` |
| 两边都有，指纹不同 | `modified`，并计算字段级差异写入 `reasons` |
| 两边都有，指纹相同 | 静默，待重新确认的 `pending` 接口继续列为 `modified` |
| 当前为 `uncertain` | `uncertain`，不进入自动候选，但在清单中可展开 |
| 基线 `status: ignored` 且指纹未变 | 静默 |
| 基线 `status: ignored` 但指纹变了 | 报告 `modified`，扫描范围相同且源码均成功读取解析时自动解除忽略 |

### 7.3 字段级差异（reasons）

对比 `EndpointDescriptor` 的关键字段，输出人话：

- `请求参数变更：新增 query.page`
- `响应结构变更：data.list 由 array 变为 object`
- `路径变更：/user/:id → /users/:id`（实际表现为 removed + added，需专门合并提示）
- `接口注释变更`

### 7.4 忽略机制

- 用户选择"忽略"→ 基线 `status: ignored`，记录 `ignoredAt`；
- 同一指纹不再询问；
- 指纹变化后自动解除忽略；
- 提供 `apifox_docs_baseline` 的 `reset` / `unignore` 操作。

---

## 8. 询问与确认

### 8.1 询问时机

- 一批变更处理完后合并询问一次，不逐条弹；
- 距离上次询问 < 30s 且同一批内容未变 → 不重复询问（防抖）；
- 用户正在流式输出/有未完成工具调用时，等 turn 结束再问。

### 8.2 询问文案模板

~~~text
检测到 3 个接口变更：

1. [修改] GET /api/v1/user/{id}
   app/api/controller/User.php:42
   响应结构变更：新增 data.avatar
2. [新增] POST /api/v1/order/refund
   app/api/controller/Order.php:118
3. [不确定] GET /api/v1/report
   依赖公共方法 ReportService::build()，无法确定字段

要同步到 Apifox（项目「lonsdor-center」）吗？
- 同步选中项（推荐）
- 全部同步
- 先看生成的 OpenAPI
- 忽略这批
~~~

### 8.3 确认载荷

用户确认时，插件必须已经知道：

- 目标 `projectId`（由有效的目录绑定或本会话覆盖提供）；
- 选中的 endpoint ids；
- 覆盖策略（设置里的默认值，询问时可改）；
- 影响预估：这些 id 在 Apifox 中是否已存在（若启用 export 预检则显示"将覆盖 N 个"）。

### 8.4 会话内实现方式

两种可选，按 DSH 版本能力选择：

1. **agent.followup / 消息注入**：把询问文本作为一条消息注入当前 agent，由 agent 转述给用户并等待回答；
2. **工具返回待确认状态**：`apifox_docs_diff` 返回 `pendingConfirmation`，agent 按工具描述引导用户确认后再调 `apifox_docs_sync`。

> 推荐 2 为主线（确定性最强、不依赖消息注入细节），1 作为便捷增强。

---

## 9. Apifox 集成

### 9.1 鉴权

- Header：`Authorization: Bearer <Access Token>`；
- Header：`X-Apifox-Api-Version: 2024-03-28`（必填，缺失会报错）；
- Token 获取：Apifox → 右上角头像 → 账号设置 → API 访问令牌 → 新建系统级令牌；
- 令牌只存在 host 侧，见 §11。

### 9.2 上传接口

`POST https://api.apifox.com/v1/projects/{projectId}/import-openapi`

请求：

~~~http
POST /v1/projects/1234567/import-openapi HTTP/1.1
Host: api.apifox.com
Authorization: Bearer <token>
X-Apifox-Api-Version: 2024-03-28
Content-Type: application/json

{
  "input": "<OpenAPI 3.0 JSON 字符串>",
  "options": {
    "endpointOverwriteBehavior": "AUTO_MERGE",
    "schemaOverwriteBehavior": "AUTO_MERGE",
    "targetEndpointFolderId": 76,
    "targetSchemaFolderId": 60,
    "targetBranchId": 0,
    "moduleId": 0,
    "updateFolderOfChangedEndpoint": false,
    "prependBasePath": false,
    "deleteUnmatchedResources": false
  }
}
~~~

`input` 支持两种形式：字符串（OpenAPI JSON/YAML 内容）或 `{ "url": "https://..." }`。本插件用字符串，避免暴露内网地址。

### 9.3 options 字段与策略

| 字段 | 取值 | 本插件默认 | 说明 |
|---|---|---|---|
| `endpointOverwriteBehavior` | OVERWRITE_EXISTING / AUTO_MERGE / KEEP_EXISTING / CREATE_NEW | **AUTO_MERGE** | 覆盖会抹掉 Apifox 里手工维护的说明与示例；自动合并更安全。用户可在设置改为 OVERWRITE_EXISTING |
| `schemaOverwriteBehavior` | 同上 | **AUTO_MERGE** | 数据模型同策略 |
| `targetEndpointFolderId` | number | 配置值，空则不传 | 未指定落到 Root |
| `targetSchemaFolderId` | number | 配置值，空则不传 | |
| `targetBranchId` | number | 配置值，空则不传（主分支） | 团队用分支时必填 |
| `moduleId` | number | 配置值，空则不传 | 多模块项目 |
| `deleteUnmatchedResources` | boolean | **false（写死）** | 绝不删除 Apifox 中其他资源 |
| `updateFolderOfChangedEndpoint` | boolean | false | 不改用户手工整理的目录 |
| `prependBasePath` | boolean | false | 基础路径留在环境面板 |

> 重要：`OVERWRITE_EXISTING` 的语义是"用导入内容覆盖同名接口的全部字段"，不是合并。所以默认用 `AUTO_MERGE`，并在确认文案里说明当前策略。

### 9.4 分批

- 单次最多传 50 个接口（保守值，避免请求体过大）；
- 分批上传后合并 counters；
- 任一批失败不影响已完成批次，基线只更新成功项。

### 9.5 响应处理

成功响应（部分字段）：

~~~json
{
  "data": {
    "counters": {
      "endpointCreated": 2,
      "endpointUpdated": 1,
      "endpointFailed": 0,
      "endpointIgnored": 0,
      "schemaCreated": 0,
      "schemaUpdated": 0,
      "schemaFailed": 0
    },
    "errors": []
  }
}
~~~

- `endpointCreated` / `endpointUpdated` → 对应 id 基线置 `synced`；
- `endpointFailed > 0` → 保持 `pending`，把 `errors[].message` 与 `code` 展示给用户；
- `endpointIgnored` → 说明 Apifox 跳过了（例如策略为 KEEP_EXISTING），提示用户；
- `errors` 非空 → 整体结果标记为"部分失败"，不谎报成功。

### 9.6 导出接口（可选增强）

`POST https://api.apifox.com/v1/projects/{projectId}/export-openapi`

请求体：

~~~json
{
  "oasVersion": "3.0",
  "exportFormat": "JSON",
  "options": { "includeApifoxExtensionProperties": false, "addFoldersToTags": false },
  "scope": { "type": "ALL" }
}
~~~

用途：

- 上传前预检"Apifox 里已存在哪些接口"，确认框显示"将覆盖 N 个"；
- 对比本地生成与线上差异，做 dry-run 预览；
- 不做：用导出的文档反向覆盖代码。

注意导出是整项目，大项目响应很大；结果缓存在内存（TTL 5 分钟），不落盘。

### 9.7 错误与重试

| 情况 | 处理 |
|---|---|
| 401 / 403 | 不重试，提示 Token 无效或无项目权限 |
| 404 | 不重试，提示 projectId 不存在 |
| 422 | 不重试，展示字段级错误（通常是 OpenAPI 结构问题） |
| 429 / 5xx | 指数退避重试 2 次（1s、3s），仍失败则报告 |
| 网络超时 | 超时 30s，重试 1 次 |
| 响应含 `errors` | 不重试，按部分失败处理 |

### 9.8 幂等性

- 同一批接口重复上传是安全的（AUTO_MERGE/OVERWRITE 都是幂等的）；
- 但会覆盖用户手工编辑，因此必须确认；
- 上传成功后立即更新基线，避免重复询问。

---

## 10. 工具 API

工具名统一前缀 `apifox_docs_`，全部为 host 工具（不暴露给浏览器）。

### 10.1 apifox_docs_status

无副作用，返回：

~~~json
{
  "configured": true,
  "projectId": 1234567,
  "adapter": "php",
  "framework": "thinkphp",
  "baseline": { "endpoints": 42, "synced": 40, "pending": 1, "ignored": 1 },
  "watcher": "watching",
  "watchStatus": { "phase": "watching", "pendingCount": 0, "notification": "status-only" }
}
~~~

### 10.2 apifox_docs_scan

参数：`{ root?: string, adapter?: string, full?: boolean }`
默认从当前 DSH 会话目录扫描，`root` 可指定会话工作区内的子目录。结果包含框架、接口统计、诊断和本次扫描的完整性。`full: true` 或结果超出 4 KiB 时，工具会返回摘要和完整报告路径。报告保存在 `~/.dsh/apifox-docs/scan/`。

### 10.3 apifox_docs_diff

参数：`{ root?: string, includeUncertain?: boolean }`
返回 `changes`、`summary`、基线统计和扫描覆盖信息。首次完整读取源码时保存确定接口并返回零条变更。默认只列确定项，最多 50 条和 4 KiB，超出时在用户目录的 `diff/` 下生成完整报告。

### 10.4 apifox_docs_preview

参数为非空的 `endpointIds: string[]`，以及可选的 `output: "summary" | "file"`、`root`、`title`、`version`。工具在当前会话工作区重新扫描，拒绝未知接口 ID，重复 ID 只保留一次。标题默认使用 Composer 项目名，缺省时取项目目录名。API 版本默认为 `1.0.0`。

预览生成 OpenAPI 3.0.3。`operationId` 由规范 HTTP 方法和路径稳定生成。可选路径参数在 OpenAPI 中设为必填，并记录转换警告。源码与诊断信息保留在本地，不向导出或同步文档添加 `x-dsh-*` 扩展；保留 `x-apifox-folder` 目录信息。比较和导出时忽略全局 `Authorization` 请求头。

`summary` 模式返回路径、接口数、字段数、JSON 字节数、校验结果与警告。字段数累计参数和 Schema 中递归出现的 `properties` 字段。`file` 模式还会在 `~/.dsh/apifox-docs/preview/` 的独立目录中原子写入 `openapi-<时间戳>.json`。长列表会在 4 KiB 摘要内截断，计数仍包含完整结果。

离线校验使用本地 OpenAPI 3.0 Schema，并补充路径参数与操作标识等语义约束。Apifox 端的导入验收使用测试项目手动导入生成的 JSON。

### 10.5 apifox_docs_sync

参数：

~~~ts
{
  endpointIds: string[];        // 必填，非空
  confirm: true;                // 必填，未传则拒绝执行
  dryRun?: boolean;             // 默认 false；true 时只生成并校验，不上传
  overwriteBehavior?: "AUTO_MERGE" | "OVERWRITE_EXISTING" | "KEEP_EXISTING" | "CREATE_NEW";
  folderId?: number;            // 覆盖 targetEndpointFolderId
  schemaFolderId?: number;      // 覆盖 targetSchemaFolderId
  branchId?: number;
  moduleId?: number;
}
~~~

返回：`{ ok, dryRun?, endpointCount, byteSize, batches, counters, errors, baseline: { updated, pending, missing? }, warnings?, file?, truncated? }`。`ok` 仅在没有任何批次失败、没有错误、且成功接口数等于选择数时为 true。

**安全约束：**

- `confirm` 必须为字面量 `true`，缺失直接返回错误（防止 agent 误调）；
- `endpointIds` 必须来自当前 diff 或 scan 结果，未知 id 拒绝；
- `dryRun` 时只做本地校验（OpenAPI schema 基本合法性），不访问网络。

**实现（M4）：**

- `lib/apifox-client.js` 固定 `X-Apifox-Api-Version: 2024-03-28`，超时 30 秒，响应上限 512 KiB；
- 401/403/404/422 视为不可重试，429 与 5xx 按 1 秒、3 秒退避重试两次；
- 每批 50 个接口串行上传，遇不可重试错误立即停止剩余批次；
- 只有确认写入的接口才在基线标记 `synced`，失败接口保持 `pending`；
- 错误信息与日志对长度不小于 8 的令牌做脱敏；
- 输出超过 4 KiB 时导出到 `~/.dsh/apifox-docs/sync/`。

### 10.6 apifox_docs_baseline

参数为 `{ action: "show" | "reset" | "ignore" | "unignore", root?: string, endpointIds?: string[] }`。

- `show` 返回当前项目的基线统计。
- `reset` 清空基线，下次 `diff` 成功读取源码时重建。
- `ignore` 保存当前接口快照并标记忽略，接收非空接口 ID 列表。
- `unignore` 将指定的忽略项恢复为待确认，接收非空接口 ID 列表。

### 10.7 apifox_docs_watch

参数为 `{ action: "start" | "stop" | "status", root?: string }`。`root` 默认是当前会话目录。监听归启动它的主会话所有。`status` 与 `apifox_docs_status.watchStatus` 显示同一状态，包含检测时间、目录覆盖、失败信息和待确认数。`status-only` 表示通过工具查询状态，`off` 表示提示开关已关闭或尚未配置 Apifox 项目。

五个代表性宿主中，交互询问依赖活跃会话，Inbox 接收进入模型的用户消息。当前统一用工具状态呈现待确认项。上传仍由用户确认并通过 `apifox_docs_sync` 执行。

### 10.8 输出大小控制

- 工具返回值默认限 4KB；
- 超限时写文件 + 返回摘要 + 文件路径；
- 不在工具输出里回显 OpenAPI 全文（除非用户显式要求）。

---

### 10.8 apifox_docs_history

`action` 支持 `list`、`detail`、`verify`、`summarize`。列表和汇总支持 `kind`、`status` 数组及 `from`、`to` 时间范围。列表每页默认 20 条，`limit` 取 1–100，下一页传回 `cursor`。详情和核实需要 `operationId`。主会话和生效目录绑定决定查询范围，调用者不能指定任意存储位置。清除历史只在界面二次确认后执行。

发布和直接同步在确认及尝试分区保存可选的 `operationId`。核实时必须同时匹配操作编号和接口指纹。核实结果单独存储，保留原始尝试。项目选择器异步调用 `recommend`，仅使用已有项目列表。详见 [项目推荐](docs/ux-redesign/10-project-auto-matching.md) 和 [同步历史](docs/ux-redesign/11-sync-history.md)。

## 11. 配置与安全

### 11.1 配置项

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `enabled` | boolean | true | 总开关 |
| `incrementalScan` | string | `auto` | auto / on / off / shadow |
| `accessToken` | string | — | 仅设置页可写；优先读环境变量 |
| `adapter` | string | `auto` | auto / php |
| `include` | string[] | 见 §6.4 | 扫描范围 |
| `exclude` | string[] | 见 §6.4 | 排除 |
| `watch` | boolean | true | 是否启用 fs.watch |
| `askOnChange` | boolean | false | 宿主提示开关，待确认状态始终可查询 |
| `watchDebounceMs` | number | 400 | 防抖，支持 300–10000 毫秒 |
| `watchCooldownMs` | number | 45000 | 已送达提示的冷却时间，支持 45000–3600000 毫秒 |
| `watchMaxFiles` | number | 5000 | 符合规则的 PHP 文件监听预算，支持 1–5000 |
| `overwriteBehavior` | string | `AUTO_MERGE` | 覆盖策略 |

项目 ID 取自有效绑定。`targetEndpointFolderId`、`targetSchemaFolderId`、`branchId`、`moduleId` 均由绑定记录中的 `target` 提供。未设置的字段使用 Apifox 默认目标。

### 11.2 Token 存储

优先级：`APIFOX_ACCESS_TOKEN` 环境变量 > DSH 设置。

- 设置服务将该字段保存到当前 DSH 配置的 Cordis 补丁中。字段声明为 secret，宿主在返回浏览器前移除原值。页面的令牌输入框留空时保留已存设置。
- 日志、错误信息、工具返回值一律不包含 token；
- 请求日志只记录 method、URL（不含 query token）、状态码、耗时。

### 11.3 网络安全

- Base URL 固定为 `https://api.apifox.com`，不接受用户自定义（防 SSRF）；
- 不允许通过 `input.url` 让 Apifox 回源内网地址（只用字符串形式）；
- 只允许 HTTPS。

### 11.4 路径安全

- 所有文件操作限制在项目根目录内（`path.resolve` 后校验前缀）；
- 基线文件写入 `~/.dsh/apifox-docs/`，不写项目仓库；
- 预览文件同样写入 `~/.dsh/apifox-docs/preview/`。

---

## 12. DSH 插件工程

### 12.1 package.json

~~~json
{
  "name": "dsh-apifox-docs",
  "version": "0.1.0",
  "description": "Detect source changes and sync affected API endpoints to Apifox (OpenAPI). 检测代码改动，确认后把受影响的接口同步到 Apifox。",
  "type": "module",
  "main": "./lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./package.json": "./package.json",
    "./client": "./lib/client.js"
  },
  "files": ["lib/", "cordis.patch.yml", "README.md"],
  "keywords": ["dsh-plugin", "dsh", "deepseek-harness", "apifox", "openapi", "api-doc", "php"],
  "license": "MIT",
  "engines": { "dsh": "^0.3.0-rc.2" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "manifestVersion": 1,
    "client": {
      "platform": "web",
      "inject": ["@deepseek-ai/dsh-client-connection","@deepseek-ai/dsh-client-locale","@deepseek-ai/dsh-client-ui-session-panel","@deepseek-ai/dsh-client-ui-sidebar-right","@deepseek-ai/dsh-client-ui-settings"]
    }
  },
  "peerDependencies": {
    "@deepseek-ai/dsh-tools": "^0.3.0-rc.2",
    "@deepseek-ai/schemastery": ">=3.18.4 <3.21.0"
  }
}
~~~

### 12.2 cordis.patch.yml

~~~yaml
- insert:
    - id: apifox-docs
      name: 'dsh-apifox-docs'
~~~

### 12.3 入口骨架

~~~js
export const name = 'apifox-docs';
export const inject = ['tools'];

export function apply(ctx, config) {
  // 从配置引用读取实时值，注册宿主工具。
  // M5 接入项目监听和会话事件。
}
~~~

**生命周期要求：**

- 所有定时器、watcher、事件订阅必须在 `ctx.effect(() => cleanup)` 内注册，插件卸载时释放；
- 不向 Session append 自定义事件；
- 需要 UI 状态时用 `ctx.sessionProjections` 派生，不污染会话历史。

DSH 通过导出的 `Config` 投影标记为 `volatile` 的设置字段。浏览器入口在 `settings.section` 注册「Apifox 文档」，并通过 `configForms` 读写 `apifox-docs` 实例的配置。宿主可以在设置导航和插件详情中渲染同一设置分区。

### 12.4 可选 UI（M6）
- 客户端注册到 `conversation.composer.dock` 或侧边栏 slot；
- 用 host 主题 token（`--dsw-alias-*`），不自带 iframe/HTML；
- 内容：待同步接口清单、勾选、确认按钮、"查看 OpenAPI"抽屉。

---

## 13. 测试策略

### 13.1 单元测试

| 对象 | 用例 |
|---|---|
| 路径规范化 | `/user/:id` / `/user/{id}` / 尾部斜杠 / 正则约束 / 可选参数 |
| 指纹 | 同内容不同空白/键顺序 → 相同；行号变化 → 相同；字段增减 → 不同 |
| diff | added / removed / modified / uncertain / ignored 各分支 |
| PHP 路由解析 | ThinkPHP、Laravel、webman 的静态路由、路由分组和不确定场景 |
| 校验规则映射 | 覆盖 §5.3.4 全表 |
| 响应结构解析 | 字面量、变量、嵌套数组、模型字段 |
| OpenAPI 生成 | 三框架选中接口通过离线 OpenAPI 3.0 校验，覆盖稳定生成、摘要、文件导出和路径边界 |

### 13.2 fixture 项目

`test/fixtures/` 下的 `thinkphp-basic`、`laravel-basic`、`webman-basic` 包含项目清单、路由、控制器与人工标注的预期结果，覆盖以下场景。

- 基础 CRUD；
- path/query/body 参数；
- 内联校验、Laravel FormRequest、webman 验证器与对应规则；
- 统一响应格式；
- 动态路由和未知字段的可读诊断。

三个框架分别以人工预期接口为基准，查准率和覆盖率均需达到 90%。

### 13.3 集成测试

`scripts/mock-apifox-server.mjs`：本地 HTTP 服务，校验：

- `Authorization`、`X-Apifox-Api-Version` 是否存在；
- 请求体 `input` 是合法 OpenAPI、只含选中接口；
- `deleteUnmatchedResources === false`；
- 返回构造的 counters / errors / 429 / 500，验证重试与部分失败处理。

### 13.4 端到端手工清单

1. 装插件 → 设置 token → 建立基线；
2. 改一个控制器响应字段 → 应提示 modified 且原因正确；
3. 只改方法内部日志 → 不应提示；
4. 新增一个接口 → 提示 added；
5. 删除一个接口 → 提示 removed，且不删 Apifox；
6. 拒绝一次 → 不再重复提示；
7. 改同一个接口的注释 → 提示 modified（注释参与指纹）；
8. Token 失效 → 明确报错且不重试；
9. 断网 → 可扫描、可预览、上传报网络错误；
10. 外部编辑器保存 → watcher 能捕获。

---

## 14. 里程碑

| 阶段 | 内容 | 验收标准 | 预估 |
|---|---|---|---|
| **M0 骨架** | package.json、cordis.patch.yml、入口、配置、空工具、设置页 | `dsh plugin add` 后 `cordis_inspect_query` 显示 applied；设置页可见 | 0.5 天 |
| **M1 扫描** | PHP adapter 支持 ThinkPHP、Laravel、webman，提取路由和接口契约并接入 `scan` | 三框架 fixture 的查准率和覆盖率分别 ≥ 90%，不确定项有原因 | 6–8 天 |
| **M2 生成** | `EndpointDescriptor` → OpenAPI 3.0；`preview` 工具 | 生成的 JSON 能被 Apifox 成功导入（手动验证 1 次） | 2–3 天 |
| **M3 基线/差异** | 指纹、基线读写、diff、ignore | 单测覆盖 §13.1 全部分支 | 2 天 |
| **M4 上传** | Apifox 客户端、分批、重试、counters 处理、`sync` 工具 | mock server 全部用例通过；真实项目导入成功 | 2 天 |
| **M5 自动检测** | 文件监听、防抖、待确认状态、宿主兼容降级 | 真实保存触发一次检测，状态可查询，后台网络请求为零 | 3 天 |
| **M6 UI（可选）** | 侧边栏清单、勾选、确认 | 交互可用，无 iframe | 3–5 天 |
| **M7 发布** | README 双语、npm 发布、awesome PR | npm 可安装；awesome 收录 | 1 天 |

M0–M5 已实现。M4 已在 Apifox 测试项目验证 API 导入。当前支持范围以 `engines.dsh` 为准，开发期只面向 DSH 0.3.x。

---

## 15. 风险与开放问题

| 风险 | 影响 | 缓解 |
|---|---|---|
| PHP 静态解析准确率不足 | 生成的文档有错，用户不信任 | confidence/uncertain 分级；fixture 覆盖；先只支持明确写法；README 写清限制 |
| AUTO_MERGE 与 OVERWRITE 语义差异被误解 | 用户以为合并却覆盖了手工内容 | 确认框显示当前策略与后果；默认 AUTO_MERGE；支持 dry-run |
| 大项目全量扫描慢 | 拖慢会话 | 增量解析、mtime 跳过、索引缓存、后台执行 |
| fs.watch 在 Windows 上事件重复/丢失 | 漏检或频繁触发 | 目录级监听、防抖、扫描限频和手动差异工具 |
| Apifox 开放 API 变更 | 插件失效 | 固定 `X-Apifox-Api-Version`；错误信息引导；版本检查 |
| Token 泄露 | 安全问题 | 脱敏、host-only、不写日志、不返回浏览器 |
| 多项目/多分支 | 基线串用 | Git 仓库按项目与当前分支隔离，无 Git 环境按项目实际路径隔离 |
| 用户误确认覆盖 | 文档丢失 | 上传前展示影响范围；支持 export 预检；Apifox 侧可回滚历史 |

**开放问题（待用户/社区确认）：**

1. 是否需要"仅新接口自动建、已有接口只提示不覆盖"的模式？（可作为预设）
2. 后续是否覆盖 Phalcon、Swoft、Hyperf 等框架？
3. 是否需要在 DSH 侧提供"接口文档差异 diff 视图"？（M6 可选）
4. 多人协作时基线是否要共享？（建议不共享，本地状态；团队一致性靠 Apifox 本身）

---

## 16. 发布流程

1. 更新中英文 README，检查安装命令、配置步骤和功能边界。
2. 运行 `npm test` 和 `npm pack --dry-run`，检查发布包包含宿主入口、浏览器入口、bundle 补丁、中英文 README 和许可证。
3. 用隔离 DSH 配置安装打包产物。通过后执行 `npm publish --access public`，再验证公开 npm 版本和包名安装。
4. 按 [Awesome DSH Plugin 贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md) 提交一份分类为 `docs` 的 YAML 条目。条目经维护者合并后进入社区目录，目录负责生成市场索引。
5. `0.x` 版本的次版本可能包含破坏性变更。`1.0` 起遵循 SemVer。

---

## 17. 附录

### 17.1 已核实事实（2026-12-15）

| 事实 | 来源 |
|---|---|
| 导入接口 `POST /v1/projects/{projectId}/import-openapi`，options 含 `endpointOverwriteBehavior`（OVERWRITE_EXISTING / AUTO_MERGE / KEEP_EXISTING / CREATE_NEW）、`deleteUnmatchedResources`、`targetEndpointFolderId`、`targetBranchId`、`moduleId` 等 | https://apifox-openapi.apifox.cn/api-173409873 |
| 导出接口 `POST /v1/projects/{projectId}/export-openapi`，支持 `oasVersion`、`exportFormat`、`scope` | https://apifox-openapi.apifox.cn/api-173411997 |
| 鉴权为 Bearer Token，Header `X-Apifox-Api-Version` 必填（示例值 `2024-03-28`） | https://apifox-openapi.apifox.cn/doc-4296599 |
| npm 上 `dsh-apifox-docs`、`dsh-apifox-php`、`dsh-php-apifox` 等候选名均未被占用 | npm registry 查询 |
| 社区已有一个 Java 向的 Apifox 同步插件 `dsh-apifox-sync`（guzhongxi），PHP 侧空白 | GitHub |

### 17.2 命令速查

~~~bash
# 安装（本地开发，在仓库根目录运行）
npm ci
dsh plugin --profile web add .

# 在 DSH 里执行 cordis_inspect_query，确认 application: applied

# 运行测试
npm test

# 启动 mock Apifox
node scripts/mock-apifox-server.mjs
~~~

### 17.3 术语

| 术语 | 含义 |
|---|---|
| 基线（baseline） | 上次用户确认的接口定义快照，用于判断"变了没有" |
| 指纹（fingerprint） | 接口定义规范化后的哈希 |
| 候选（candidate） | 检测到的、可能需要同步的接口变更 |
| 适配器（adapter） | 从某种语言/框架源码提取接口定义的模块 |
| uncertain | 解析或影响范围不确定，不自动同步，交给用户判断 |

---

*本文档随实现迭代更新；改动架构级决策时，在 §15 记录原因。*
