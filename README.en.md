# Apifox Docs for DeepSeek Harness

[简体中文](README.md) · English

**Save a PHP file, review the field changes, and confirm which endpoints to sync to [Apifox](https://apifox.com).**

`dsh-apifox-docs` reads ThinkPHP, Laravel and webman source files directly. Scan, compare and preview OpenAPI documents offline without starting the app or installing PHP or Composer.

[![npm](https://img.shields.io/npm/v/dsh-apifox-docs?color=cb3837)](https://www.npmjs.com/package/dsh-apifox-docs) [![DSH](https://img.shields.io/badge/DSH-0.3.x-416ae6)](https://github.com/deepseek-ai/deepseek-harness) ![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3-14804a) [![MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[Quick start](#quick-start) · [Daily changes](#daily-changes) · [Sync history](#sync-history) · [Tool reference](#tool-reference) · [Offline demo in Chinese](docs/demo.html)

![The workbench shows four selected paths and an order quantity changing from string to integer](docs/images/workbench-en.png)

The order endpoint now accepts `items[].quantity` as an `integer` instead of a `string`. Check the source location and field changes on the right before deciding what to publish. All screenshots show the plugin components with fictional store data.

## Quick start

### 1. Install and connect

Requires DeepSeek Harness (DSH) `^0.3.0-rc.2`. Replace `web` with your DSH profile name.

```bash
dsh plugin --profile web add dsh-apifox-docs
```

Create a system-level access token in your Apifox account settings. Open **Settings → Apifox Docs** in DSH, enter the **API key** and click **Connect and load projects**. The host environment variable `APIFOX_ACCESS_TOKEN` takes precedence over a saved key.

![Apifox connection settings with the API key field, change notifications and advanced options](docs/images/settings-en.png)

### 2. Link a local folder

Open **Session panel → Apifox Docs** in a main session. If several PHP projects share the workspace, select a local folder first. Click **Choose Apifox project**, search by name, team or ID, verify the destination and click **Link folder**.

![Link the local store-api folder to Store API in the Engineering team, project 12790](docs/images/binding-en.png)

Other main sessions in `store-api` inherit this choice. Each folder, clone and worktree has its own binding. For a temporary test, choose **Switch for this session only**.

### 3. Preview the initial upload

Linking a folder starts a scan and creates a local baseline. **If the project already has documentation, click Check now first** to compare existing paths. Choose **Preview initial upload**. When daily changes take priority, find the initial preview under **More actions**.

![Initial upload preview with four paths, their selected methods, the main branch and automatic merge](docs/images/publish-en.png)

- **Check the destination.** Verify the project ID, Git branch and write mode. Expand the branch, module and folder IDs to verify the Apifox target. Automatic merge preserves existing folder assignments.
- **Choose one method per path.** For `/api/v2/orders/create`, POST takes priority over GET. Other methods follow in alphabetical order. Preview again after changing a method.
- **Confirm upload** within five minutes. Preview again if the target or content changes. Remaining unpublished paths stay on the initial list. Review uncertain endpoints separately.

## Daily changes

Saving a source file triggers a local check of routes, parameters, validation rules, response shapes and documentation comments. Formatting or logging changes alone usually produce no entries. Saving, opening a notification and previewing are all read-only with respect to Apifox.

1. Click **Review changes** in the session panel or click the Apifox badge in the session header.
2. Open a path to inspect the field changes, request, response and source. Select the method to publish.
3. To send only the order endpoint shown above, click **Clear selection**, select that path and verify that the count across pages is **1**.
4. Click **Preview sync**, check the destination, folders and full selection, then click **Confirm sync**.

> **Filters and pagination preserve selections on other pages.** Eligible additions and modifications start selected across pages. Select an endpoint again if its version changes.

| State | Next step |
| --- | --- |
| Unpublished | Use the initial preview. New paths found after the first successful upload appear as additions. |
| Added or modified | Review and sync, or ignore locally until the definition changes again. |
| Uncertain | Check for missing dynamic parameters or response fields. Select manually if the route and handler are known. Resolve duplicate routes, incomplete scans and remote conflicts first. |
| Removed locally | Verify that the endpoint was retired. Remote deletion is irreversible and requires a separate preview, a unique ID and confirmation. |
| Failed | Review the operation in sync history. Check Apifox before retrying an unknown outcome. |

### What if a path already exists or was deleted in Apifox?

Click **Rescan** in the workbench or **Check now** in the session panel. These commands read the [OpenAPI export](https://apifox-openapi.apifox.cn/api-173411997) for the bound branch and module. Background checks on save read local files only.

- A path counts as synced if any method exists remotely. Changes to the synced method still appear.
- If the last remote method disappears, the local path returns as added or uncertain. Select it manually. A failed export keeps the previous comparison.
- Folder suggestions use the previous folder, matching paths, controllers or path prefixes. The preview may suggest `Store/Orders/Returns`. Empty groups cannot be inferred. An explicit destination folder ID takes priority. Preview again if the suggestion changes. [Apifox folder reference](https://docs.apifox.com/x-apifox-folder)

## Sync history

Open **Sync history** in the workbench or under **More actions** in the session panel. Filter by action, result or time and expand a record to inspect individual endpoints.

![Dark theme showing dated sync operations, outcome counts and filters](docs/images/history-en.png)

History reflects the outcome at the time of each operation. **Refresh status** checks local records without resending a request. Verify any remaining unknown outcomes in Apifox before retrying individually. For known failures, use **More actions → Preview failed uploads**.

## Tool reference

Try asking DSH to scan the current PHP project and export the order endpoint as OpenAPI without uploading it. This works offline without a key.

| DSH tool | Common use |
| --- | --- |
| `apifox_docs_status` | Check configuration, framework and binding. |
| `apifox_docs_scan` | Find endpoint IDs. Set `full: true` to export the report. |
| `apifox_docs_preview` | Pass `endpointIds` to preview OpenAPI 3.0.3. Use `output: "file"` for a [manually importable JSON file](https://docs.apifox.com/import-openapi-swagger). |
| `apifox_docs_diff` | List daily changes. Set `includeUncertain: true` to include uncertain paths. |
| `apifox_docs_baseline` | Use `show`, `ignore` or `unignore`. `reset` clears observations for the next complete scan. |
| `apifox_docs_watch` | Use `status` for progress, `check` to request a check or `stop` to pause the session. |
| `apifox_docs_sync` | Pass one method ID per path. Validate offline with `dryRun: true`. |

For a dry run of `apifox_docs_sync`, substitute an ID from your scan.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"dryRun":true}
```

**Removing `dryRun` sends the upload** when `confirm` is true. Use the same `root` for scan, preview and sync. An explicit `root` uses that folder’s binding and leaves the session selection intact.

## Advanced settings

<details>
<summary>Request bodies, merging and interruptions</summary>

Inferred PHP request bodies use `multipart/form-data`. Files retain `binary` format. Query parameters, path parameters and responses keep their formats. Rescanning can flag previously synced JSON bodies for review.

All selected IDs must match a fresh scan. The default `AUTO_MERGE` mode preserves existing folders. Batches of 50 run in sequence. Cancellation stops future batches. Completed batches remain in Apifox. Interrupted jobs do not resume automatically.

</details>

<details>
<summary>Counts and notifications</summary>

The session badge counts unpublished paths plus daily changes. Daily changes include added, modified, removed and failed paths. A failure counts once. Synced, ignored and uncertain paths contribute only to the overall count.

Enable **Settings → Apifox Docs → Change notifications → Notify me of new changes** to receive desktop alerts. They are off by default. Sessions sharing a folder and target share a 45-second cooldown. The unread dot and alerts cover new daily changes. Desktop delivery depends on an active header, a connected client and system permissions.

</details>

<details>
<summary>Watchers and caching</summary>

Bound sessions share directory watchers. Up to eight directories are watched with two concurrent scans. Extra directories queue. Saves are grouped over 400 ms by default, up to five seconds. Automatic scans of one folder start at least two seconds apart. A pause persists across reloads until you click **Resume watching**.

Under **Settings → Apifox Docs → Advanced options**, automatic incremental scanning caches parsed files from 100 candidate files onward. **Statistics and diagnostics** shows timings and cache hits. Clearing the scan cache preserves confirmations and ignores.

</details>

<details>
<summary>Bindings, upgrades and storage</summary>

Suggestions use Git and Composer metadata, folder names and past selections. Temporary overrides expire when the host releases the session or the plugin reloads. Changing a folder default invalidates affected plans and stops pending uploads. Verify any requests already sent.

Folder bindings under `~/.dsh/apifox-docs/project-bindings/` contain no keys. Relink if you used only legacy global or session targets. Baselines under `~/.dsh/apifox-docs/baselines/` distinguish local repository, subdirectory, Git branch, Apifox project and target branch. Without Git, the actual folder identifies the local project. Development v1 data is replaced without migration or backup.

Local history retains up to 90 days, 1,000 operations or 10 MiB per scope, whichever comes first, with a 100 MiB global limit. Clearing history affects only the current session and scope.

</details>

## Development

Run these commands from the repository root. Restart DSH after upgrading the host.

```bash
npm ci
npm test
dsh plugin --profile web add .
```

[Development notes](DEVELOPMENT.md) · [Baseline design](docs/auto-baseline-design.md) · [UX design](docs/ux-redesign/README.md) · [Endpoint counts](docs/ux-redesign/04-endpoint-state-and-metrics.md) · [MIT license](LICENSE)

Download the [offline HTML demo](docs/demo.html) to play it in a browser. The demo uses a simulated interface. The screenshots above show the current controls.
