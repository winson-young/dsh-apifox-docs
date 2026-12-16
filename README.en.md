# dsh-apifox-docs

[简体中文](<README.md>) · English

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for scanning PHP HTTP APIs, previewing OpenAPI 3.0.3, and syncing selected endpoints to [Apifox](https://apifox.com) after confirmation. It supports ThinkPHP, Laravel, and webman. Scanning runs directly on source files without starting the application or installing PHP or Composer.

## Install and configure

Run the following in a terminal. Replace `web` with your DSH profile name if needed.

~~~bash
dsh plugin --profile web add dsh-apifox-docs
~~~

1. Open **Settings → Apifox Docs**. Enter the system-level API key (access token) from your Apifox account settings and select **Connect and load projects**. The host's `APIFOX_ACCESS_TOKEN` environment variable takes precedence over the saved key.
2. In the PHP project's main session, open **Session panel → Apifox Docs**. Search for a project and save the selection. Each session keeps its own binding across restarts.
3. If you previously used a global project ID, select that project in each session you use for syncing. Legacy folder, branch, and module settings still apply when the binding matches their original project.

Bind the Apifox project in the main session panel. The host discovers supported PHP projects and asks you to choose a folder if several match. Tools default to the saved folder unless you pass `root`. The panel shows progress and counts. Closing it leaves the host running.

## Preview and review changes

1. Use `apifox_docs_scan` to find endpoint IDs. Pass `full: true` to export the complete scan report.
2. Use `apifox_docs_preview` with selected `endpointIds` and `output: "file"` to export an OpenAPI 3.0.3 document. The default mode returns a summary. You can also import the exported JSON in Apifox. [Apifox import guide](https://docs.apifox.com/import-openapi-swagger)
3. Binding creates a local baseline automatically. Eligible endpoints remain `unpublished` until their first successful upload. After the first successful batch, newly discovered endpoints count as `added`. Only v2 baselines are reused. Development v1 data is replaced without migration or backup. Call `apifox_docs_diff` to see changes or initialize a missing baseline. Set `includeUncertain: true` to review uncertain results.

The panel, workbench and tools use the same counts. Pending includes unpublished endpoints and daily changes (added, modified, removed or failed). Each failure counts once. A removal requires a previous successful upload and a complete scan. Synced, ignored and uncertain endpoints contribute only to the overall total. Filtering and pagination leave these counts unchanged.

Use **Preview initial upload** in the session panel. Check the target and exclusions before confirming within five minutes. Each batch is recorded separately. Cancellation stops later batches. Verify uncertain results in Apifox before using **Preview failed uploads**. Interrupted jobs never resume automatically.
4. Use `apifox_docs_baseline` with `show`, `ignore`, `unignore`, or `reset` to manage the baseline. Ignored endpoints reappear when their API definitions change.

Scan, preview, and diff run offline. Baselines live under `~/.dsh/apifox-docs/baselines/`. Git is optional. In Git repositories, baselines are scoped by repository, project directory, and branch. Outside Git, the project directory identifies the baseline. Baselines also distinguish the bound Apifox project and target branch.

## Watch files and sync

While DSH runs, bound sessions share directory watchers and matching scans. Up to eight directories are watched with two concurrent scans. Additional directories wait in order. Pausing a bound session persists across reloads. Only Resume in the session panel clears the pause. Uploads remain independent.

Select the endpoint IDs you want to upload and confirm using `apifox_docs_sync`.

~~~json
{"endpointIds":["GET /v2/assets/{id}"],"confirm":true,"dryRun":true}
~~~

The example generates and validates the payload offline. Remove `dryRun` after review to upload. The default `AUTO_MERGE` strategy preserves existing folder assignments. Uploads require explicit confirmation. Handle remote removal of endpoints in Apifox. Successful uploads update the corresponding entries in an existing local baseline.

## Compatibility and limits

- The package declares compatibility with DSH 0.2.0 through 0.3.0, including prerelease ranges starting at 0.2.0-rc.1.
- Static scanning can miss dynamic routes and runtime-generated response shapes. Review the scan diagnostics before syncing.
- In the session panel, open **Apifox Docs → Review changes** to filter changes, inspect field details and confirm selected uploads or local ignores. Remote deletion requires a separate preview with unique IDs and complete scan coverage. Verify uncertain outcomes in Apifox before retrying.

## Develop locally

~~~bash
npm ci
npm test
dsh plugin --profile web add .
~~~

See the design and verification process in the [development notes](https://github.com/winson-young/dsh-apifox-docs/blob/master/DEVELOPMENT.md).

## License

[MIT](<LICENSE>)
