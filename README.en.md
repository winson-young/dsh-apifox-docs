# dsh-apifox-docs

[简体中文](<README.md>) · English

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for scanning PHP HTTP APIs, previewing OpenAPI 3.0.3, and syncing selected endpoints to [Apifox](https://apifox.com) after confirmation. It supports ThinkPHP, Laravel, and webman. Scanning runs directly on source files without starting the application or installing PHP or Composer.

## Install and configure

Run the following in a terminal. Replace `web` with your DSH profile name if needed.

~~~bash
dsh plugin --profile web add dsh-apifox-docs
~~~

1. Open **Settings → Apifox Docs**. Enter the system-level API key (access token) from your Apifox account settings and select **Connect and load projects**. The host's `APIFOX_ACCESS_TOKEN` environment variable takes precedence over the saved key.
2. Open **Session panel → Apifox Docs** in a main session. Select a local PHP folder if the workspace contains several projects.
3. Click **Choose Apifox project**, select a project and choose **Link folder**. Other main sessions using the same local folder inherit this default. Existing folder bindings remain valid. If you used global targets or session-only bindings, link your folder and verify the destination before uploading.

**Switch for this session only** overrides the default until you restore it, the host releases the session, or the plugin reloads. Changing the folder default invalidates old plans and stops pending uploads for sessions using that default. Check Apifox for requests already sent. An explicit `root` uses the specified folder’s binding without changing the current selection. Folder records under `~/.dsh/apifox-docs/project-bindings/` contain no API keys.

## Preview and review changes

1. Use `apifox_docs_scan` to find endpoint IDs. Pass `full: true` to export the complete scan report.
2. Use `apifox_docs_preview` with selected `endpointIds` and `output: "file"` to export an OpenAPI 3.0.3 document. The default mode returns a summary. You can also import the exported JSON in Apifox. [Apifox import guide](https://docs.apifox.com/import-openapi-swagger)
3. Binding creates a local baseline automatically. Eligible endpoints remain `unpublished` until their first successful upload. After the first successful batch, newly discovered endpoints count as `added`. Only v2 baselines are reused. Development v1 data is replaced without migration or backup. Call `apifox_docs_diff` to see changes or initialize a missing baseline. Set `includeUncertain: true` to review uncertain results.

The panel, workbench and tools use the same counts. Pending includes unpublished endpoints and daily changes (added, modified, removed or failed). Each failure counts once. A removal requires a previous successful upload and a complete scan. Synced, ignored and uncertain endpoints contribute only to the overall total. Filtering and pagination leave these counts unchanged.

Use **Preview initial upload** in the session panel. When daily changes also exist, the main button opens those changes. Use **More actions** for the initial preview, failed uploads, pause, folder settings and diagnostics. Check the target and exclusions before confirming within five minutes. Each batch is recorded separately. Cancellation stops later batches. Use **Preview failed uploads** for known failures. For unknown outcomes, check Apifox first and confirm each retry from the endpoint detail. Interrupted jobs never resume automatically.

**Review changes** opens a dedicated tab in the current session’s right sidebar. Added and modified endpoints eligible for sync start selected across all pages. Filters preserve the selection. Use **Sync selected**, check the target and the full list, then **Confirm sync**. Changed versions require a fresh selection.

**View all** or **Open endpoint list** opens the catalog. Filter by method, state, controller or tag. Inspect request and response fields, source and the last confirmation. You can add individual endpoints to the selection from their details.

Under **Settings → Apifox Docs → Advanced options**, automatic incremental scanning caches parsed files for projects with at least 100 candidate files. Diagnostic comparison uses the full result. **More actions → Statistics and diagnostics** shows scan time and cache hits. Clearing this folder’s cache preserves baselines, upload confirmations and ignores.
4. Use `apifox_docs_baseline` with `show`, `ignore`, `unignore`, or `reset` to manage the baseline. Ignored endpoints reappear when their API definitions change.

Scan, preview, and diff run offline. Baselines live under `~/.dsh/apifox-docs/baselines/`. Git is optional. In Git repositories, baselines are scoped by repository, project directory, and branch. Outside Git, the project directory identifies the baseline. Baselines also distinguish the bound Apifox project and target branch.

## Watch files and sync

While DSH runs, bound sessions share directory watchers and matching scans. Up to eight directories are watched with two concurrent scans. Additional directories wait in order. Pausing a bound session persists across reloads. Only Resume in the session panel clears the pause. Uploads remain independent.

The watcher groups saves for 400 ms by default, with a maximum wait of 5 seconds during continuous editing. Automatic scans of the same folder start at least 2 seconds apart. **Check now** skips the wait and queues one follow-up check if a scan is running. Use `apifox_docs_watch` with `action: "check"` to request a check and `action: "status"` to read its progress. The panel retains previous results and marks them stale if a check fails.

Select the endpoint IDs you want to upload and confirm using `apifox_docs_sync`.

~~~json
{"endpointIds":["GET /v2/assets/{id}"],"confirm":true,"dryRun":true}
~~~

The example generates and validates the payload offline. Remove `dryRun` after review to upload. The default `AUTO_MERGE` strategy preserves existing folder assignments. Uploads require explicit confirmation. Handle remote removal of endpoints in Apifox. Successful uploads update the corresponding entries in an existing local baseline.

## Project suggestions and sync history

When you bind a folder or change its default project, the picker ranks accessible projects using local Git and Composer metadata, the folder name and your last explicit choice. Check the team and project ID before confirming. A temporary session override leaves the folder preference unchanged.

Open **Sync history** from the session panel’s **More** menu or the workbench. Filter by action or outcome and expand a record to inspect individual endpoints. **Refresh status** checks the local ledger for that operation without resending any request. If the outcome remains uncertain, check Apifox directly.

Neither feature calls a language model. Local history is limited to 90 days, 1,000 operations or 10 MiB per scope, whichever comes first, and 100 MiB overall. Clearing history only removes records for the current session and scope. Remote documents, confirmations and scan caches are preserved.

## Compatibility and limits

- Requires DSH 0.3.x (`^0.3.0-rc.2`). Restart the host after upgrading so the client and host use the same protocol.
- Static scanning can miss dynamic routes and runtime-generated response shapes. Review the scan diagnostics before syncing.
- In the session panel, open **Apifox Docs → Review changes** to filter changes, inspect field details and confirm selected uploads or local ignores. Remote deletion requires a separate preview with unique IDs and complete scan coverage. Verify uncertain outcomes in Apifox before retrying.

## Develop locally

~~~bash
npm ci
npm test
dsh plugin --profile web add .
~~~

See the design and verification process in the [development notes](https://github.com/winson-young/dsh-apifox-docs/blob/master/DEVELOPMENT.md).

## Change notifications

In **Settings → Apifox Docs → Change notifications**, enable **Notify me of new changes** and grant permission. Desktop notifications default to off for new configurations. The Apifox badge in supported session headers remains available if permission is denied. Its count includes unpublished endpoints. The unread dot and desktop alerts cover new daily changes and failed operations.

Sessions sharing a folder and target share one alert, with a default 45-second cooldown. Click the badge or notification to review changes. Opening a notification does not start an AI turn or upload anything. Desktop delivery depends on an active session header, a connected client and system settings. Blank sessions may hide the header.

## License

[MIT](<LICENSE>)
