# Apifox Docs for DeepSeek Harness

[简体中文](README.md) · English

**Save a PHP file, review the field changes, and confirm which endpoints to sync to [Apifox](https://apifox.com).**

`dsh-apifox-docs` reads ThinkPHP, Laravel and webman source files directly. Scan, compare local changes and preview OpenAPI documents offline without starting the app or installing PHP or Composer. Checking the current Apifox document requires a connection.

[![npm](https://img.shields.io/npm/v/dsh-apifox-docs?color=cb3837)](https://www.npmjs.com/package/dsh-apifox-docs) [![DSH](https://img.shields.io/badge/DSH-0.3.x-416ae6)](https://github.com/deepseek-ai/deepseek-harness) ![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3-14804a) [![MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[Quick start](#quick-start) · [Local changes](#local-changes) · [Daily changes](#daily-changes) · [Remote checks](#remote-checks) · [Sync history](#sync-history) · [Tool reference](#tool-reference) · [Offline demo in Chinese](docs/demo.html)

Open **Session panel → Apifox Docs**. The workbench starts on **Local changes**. Choose any other view directly, without setting a filter first.

| View | When to use it |
| --- | --- |
| Local changes | Review edits since tracking began, even before the first upload. |
| To sync | Preview additions and modifications, or check paths removed locally. |
| Needs attention | Review uncertain endpoints, failed operations and unconfirmed outcomes. |
| All endpoints | Browse in read-only mode, including synced and ignored paths. Removed paths are hidden by default. |

In **Needs attention**, select a reason to filter by it, then select it again to clear it. Use **More filters** to narrow the results by HTTP method and other criteria. **First publish** has its own card outside these views.

<details>
<summary>Example field change (older interface; follow the navigation above)</summary>

![The workbench shows four selected paths and an order quantity changing from string to integer](docs/images/workbench-en.png)

The order quantity `items[].quantity` changed from a `string` to an `integer`. Screenshots and the offline demo use fictional data.

</details>

## Quick start

### 1. Install and connect

Requires DeepSeek Harness (DSH) `^0.3.0-rc.2` and a host runtime with built-in `node:sqlite` support. We recommend Node.js 24. Replace `web` with your DSH profile name.

```bash
dsh plugin --profile web add dsh-apifox-docs
```

Create a system-level access token in your Apifox account settings. Open **Settings → Apifox Docs** in DSH, enter the **API key** and click **Connect and load projects**. The host environment variable `APIFOX_ACCESS_TOKEN` takes precedence over a saved key.

![Apifox connection settings with the API key field, change notifications and advanced options](docs/images/settings-en.png)

### 2. Link a local folder

> **Upgrading from file-based storage?** The plugin does not read, migrate or automatically delete old files. It does not restore previous bindings, confirmations, ignores, upload status or sync history. Relink the folder and use **Check now** to review the remote project before deciding what to publish.

Open **Session panel → Apifox Docs** in a main session. If several PHP projects share the workspace, select a local folder first. Click **Choose Apifox project**, search by name, team or ID, verify the destination and click **Link folder**.

![Link the local store-api folder to Store API in the Engineering team, project 12790](docs/images/binding-en.png)

Other main sessions in `store-api` inherit this choice. Each folder, clone and worktree has its own binding. For a temporary test, choose **Switch for this session only**.

### 3. Preview the initial upload

Linking a folder starts a scan and creates a local baseline. **If the project already has documentation, click Check now first** to compare existing paths. On the **First publish** card in the session panel, choose **Review and publish**. This opens a preview without uploading anything.

![Initial upload preview with four paths, their selected methods, the main branch and automatic merge](docs/images/publish-en.png)

- **Check the destination.** Verify the project ID, Git branch and write mode. Expand the branch, module and folder IDs to verify the Apifox target. Automatic merge preserves existing folder assignments.
- **Choose one method per path.** First publication and selection of safe items prefer fully resolved methods, then POST, GET, and other methods in alphabetical order. Manual choices take precedence. Preview again after changing a method.
- **Review [parsing warnings](#incomplete-requests-or-responses).** If the scanner cannot fully parse a new endpoint’s response, its first upload omits the response body.
- **Confirm upload** within five minutes. Preview again if the target or content changes. Remaining initial paths stay on this list. After the first successful upload, new eligible paths appear in **To sync**. Review uncertain endpoints in **Needs attention**.

## Local changes

**No upload is required to see what changed.** After linking a folder, the first complete, stable scan starts tracking silently. Existing unpublished and uncertain endpoints do not trigger alerts. Open **Local changes** to see **Tracking since**.

For example, if an unpublished endpoint goes from 3 parameters to 9, the details show the 6 additions. The endpoint stays unpublished, not a daily modification. Edits accumulate from the start of the outstanding change. Restoring the original definition clears the net change.

- Review additions, modifications, removals and items that need review by method and path. Details distinguish the last trusted local version from the last confirmed remote version. An unknown response does not hide reliable parameter changes. Missing information is not evidence of deletion, and a matching remote path does not prove the definitions match.
- **Mark handled locally** closes only that version. It neither syncs nor ignores the endpoint. A later edit can appear again. A successful upload of the matching version can clear the entry. Viewing, previewing, a failed upload or a successful upload of an older version cannot clear newer edits.
- The local list does not preselect, upload or delete endpoints. If a sync record is available, its status determines which action appears: **Review sync changes**, **Review issue** or **View endpoint**.

## Daily changes

Saving a source file triggers a local check of routes, parameters, validation rules, response shapes and documentation comments. Formatting or logging changes alone usually produce no entries. Saving, opening a notification and previewing are all read-only with respect to Apifox.

1. Open **To sync** and review added or modified fields under **Overview and changes**. **Nothing is selected by default.** New changes also stay unselected.
2. Choose individual endpoints or click **Select safe on page**. Use **Selected method** to switch methods. Only one method per path can be selected.
3. Check the count across pages, click **Preview sync**, review the destination, folders and endpoints, then click **Confirm sync**.

In the workbench, sync history and first-publish preview, click a page number or enter one in **Go to** and press Enter. Choose 10, 20 (default), 50 or 100 items per page. Changing a filter or page size returns to the first page.

> Filtering, changing pages or reopening the same workbench preserves your valid selections. Select an endpoint again if its version changes. You can ignore an endpoint until its definition changes again.

**Locally removed paths** are not deleted by an upload. Verify that the endpoint was retired. Remote deletion is irreversible and requires a separate preview, a unique ID and confirmation. Ignoring a removal only affects local records.

### Incomplete requests or responses

If the scanner can identify the route and handler and only parts of the request or response are unclear, the endpoint can still appear in **First publish** or **To sync**. Check the parsing warnings in the preview.

- **Existing endpoints:** The plugin treats parameters, the request body and responses as separate sections. For each incomplete section, it keeps the entire section from the latest Apifox export for the same method and path. For example, if only the response is unclear, the plugin updates the request from source and keeps all remote responses.
- **Confirmed new endpoints:** The plugin keeps the request fields it recognized. If it cannot fully parse the response, OpenAPI includes only a `default` response with the required description and no body.

### Endpoints that need attention

Each reason counts distinct paths. Different methods on a path can have different issues, so the counts may overlap.

- **Other parsing or matching issues:** The rule above does not apply to duplicate routes, missing handlers, incomplete scans or ambiguous remote matches. Resolve these first.
- **Failed or unconfirmed:** Inspect the original operation in [Sync history](#sync-history). If the outcome is unknown, use **Check Apifox** before retrying.

## Remote checks

**Apifox already shows a form, but the workbench still reports a change from JSON?** Verify the project, branch and module, then click **Rescan** in the workbench or **Check now** in the session panel. Neither action uploads anything.

| Action | What it reads | When to use it |
| --- | --- | --- |
| Save a PHP file | Local source and saved records | Review edits as you work |
| Rescan / Check now | Local source and the target’s [OpenAPI export](https://apifox-openapi.apifox.cn/api-173411997) | Check a teammate’s remote edit or a stale comparison |
| Sync history → Check Apifox | The bound project’s export and local upload records | Verify each outcome without resending or deleting endpoints |

Suppose the scanner infers `multipart/form-data` for `POST /api/orders`. The plugin checks whether the path exists, then compares the request format, parameters, required fields, types and response structure for unambiguous endpoints with **the same method and path**.

| Apifox result | What happens next |
| --- | --- |
| Already a form, all other fields match | The plugin corrects its local record and clears the format change. No upload is needed. |
| Still `application/json` | The format change remains. Preview and confirm only if you want to switch to a form. |
| Already a form, but missing `note` | The format change clears. The new field stays visible for review. |
| Export failed or part of the contract could not be read | Earlier records remain available for comparison. If the source is incomplete, the plugin will not upload unless it can verify the endpoint is new or safely preserve the remote sections. Check permissions, connectivity and the remote definition, then rescan. |

If a selected remote structure changes after preview, the plan expires. Rescan, review the changes and preview again.

### Paths, removals and folders

- A path counts as published if any method exists remotely. A GET definition cannot supply the previous fields of a POST.
- If the last remote method disappears, the local path returns as added or uncertain. Select it manually.
- Folder suggestions use the previous folder, matching paths, controllers or path prefixes. The preview may suggest `Store/Orders/Returns`. Empty groups cannot be inferred. An explicit destination folder ID takes priority. Preview again if the suggestion changes. [Apifox folder reference](https://docs.apifox.com/x-apifox-folder)

## Sync history

Open **Sync history** in the workbench or under **More actions** in the session panel. Filter by action, result or time and expand a record to inspect individual endpoints.

![Dark theme showing dated sync operations, outcome counts and filters](docs/images/history-en.png)

History preserves the original outcome. For unconfirmed uploads, use **Rescan** or **Check Apifox** in sync history. Only an unchanged local version with a matching remote method, path and document can be confirmed. Verification is shown separately. Check the workbench for discrepancies. If the export is unavailable, verification uses local records only. Verify in Apifox before retrying individually. For known failures, use **More actions → Preview failed uploads**.

## Tool reference

Try asking DSH to scan the current PHP project and save an OpenAPI preview of the order endpoint locally without uploading it. This works offline without a key.

| DSH tool | Common use |
| --- | --- |
| `apifox_docs_status` | Check configuration, framework and binding. |
| `apifox_docs_scan` | Find endpoint IDs. Set `full: true` to save the complete scan report in SQLite. |
| `apifox_docs_preview` | Pass `endpointIds` to preview OpenAPI 3.0.3. The default is a summary. Use `output: "sqlite"` to save the full OpenAPI JSON. |
| `apifox_docs_diff` | List daily changes. Set `includeUncertain: true` to include uncertain paths. |
| `apifox_docs_local_changes` | Inspect local changes for the linked session. `action` defaults to `list`. Use `detail` to inspect an item and `dismiss` only to mark it handled locally. Both require the item’s `id` and `version`. |
| `apifox_docs_baseline` | Use `show`, `ignore` or `unignore`. `reset` resets sync baseline observations for the next complete scan, not the separate local change records. |
| `apifox_docs_watch` | Use `status` for progress, `check` to request a check or `stop` to pause the session. |
| `apifox_docs_sync` | Pass one method ID per path. Validate offline with `dryRun: true`. |
| `apifox_docs_history` | Use `list`, `detail` or `summarize` to review sync history for the current session and project. For `list`, use a zero-based `offset` with `limit` for direct access or `cursor` to continue, never both. `verify` checks local records only and never resends an upload. |
| `apifox_docs_report` | Read a local report in chunks by `key`. Pass `offset` to continue. |

`apifox_docs_local_changes` actions `list` and `detail` are read-only and do not advance tracking. To filter `list`, use `query`, `method`, `kind` and `issue` for search text, uppercase HTTP method, local status and parsing issue, e.g. `{"method":"POST","issue":"responseUnknown"}`. Keep the same filters on the next page, passing `nextOffset` as `offset` and the top-level `version` as `expectedVersion`. If a version expires, reload and check the item again. Open the panel for truncated details.

**Read a full report.** Full scans, previews with `output: "sqlite"` and oversized scan, diff and sync results return `report: { key, database, bytes }` instead of a separate file. `database` is the local database path. The `key` (e.g. `scan:<uuid>`) identifies a row in the `reports` table whose `value` contains the full JSON.

Call `apifox_docs_report({key: report.key})`. If the result includes `nextOffset`, repeat with the same `key` and `offset: nextOffset`. Concatenate the `text` chunks in order before parsing the JSON. Use the complete OpenAPI preview for [manual import into Apifox](https://docs.apifox.com/import-openapi-swagger).

Reports stay on this machine. The database retains up to 100 reports totaling at most 128 MiB. When a new report would exceed either limit, the plugin removes the oldest reports first.

`apifox_docs_preview` and `dryRun` use local information only. They do not include remote sections. Avoid overwriting existing documentation with an incomplete offline preview. For a dry run of `apifox_docs_sync`, substitute an ID from your scan.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"dryRun":true}
```

**Removing `dryRun` sends the upload** when `confirm` is true. Use the same `root` for scan, preview and sync. An explicit `root` uses that folder’s binding and leaves the session selection intact.

## Advanced settings

<details>
<summary>Request bodies, merging and interruptions</summary>

A controller can mix `v::input()` and `BaseValidator::validate()`. The scanner reads the input source and rules at each call. Unknown field types default to `string`; this does not establish a server-side constraint. Unresolved dynamic enum values are omitted.

Inferred PHP request bodies use `multipart/form-data`. Files retain `binary` format. Query parameters, path parameters and responses keep their formats. If only an old record shows JSON, [check the remote document](#remote-checks) first.

Comparisons and exports skip the global `Authorization` header, regardless of case. Other headers and query parameters with the same name are unaffected. Source locations, confidence and diagnostics stay local. Exported and synced documents omit `x-dsh-*` extensions.

All selected IDs must match a fresh scan. The default `AUTO_MERGE` mode preserves existing folders. Batches of 50 run in sequence. Cancellation stops future batches. Completed batches remain in Apifox. Interrupted jobs do not resume automatically. For sync results over 4 KiB, see the [tool reference](#tool-reference) to read the full report.

</details>

<details>
<summary>Counts and notifications</summary>

**The session header badge counts distinct paths** across unpublished endpoints, additions, modifications, removals, failures and local changes. The session panel heading does not count local changes separately. An asterisk indicates a possibly stale count. Uncertain endpoints appear in **Needs attention** but do not count as sync tasks on their own. The views overlap, so their counts cannot be added together.

Enable **Settings → Apifox Docs → Change notifications → Notify me of new changes** and grant permission for desktop alerts. They are off by default. If permission is denied or notifications are unavailable, supported session headers still show the badge.

The unread dot and desktop alerts cover new daily and local changes. If the same method and path appear in both, only the daily category is reported. Alerts show only the project ID and nonzero category counts. The same version does not trigger repeat alerts. Sessions sharing a folder and target share a 45-second cooldown by default.

**Opening a current notification marks it read without closing tasks.** If local changes are present, the local list opens first. Otherwise, daily changes open **To sync**, or **Needs attention** if only failures remain. If only unpublished paths remain, the badge opens **All endpoints**. Start the upload from **First publish** in the session panel.

Desktop alerts require a connected client with a mounted session header. A blank session may have no header. Background checks can continue without a client, but delivery is not guaranteed. Check `capability`, `lastDeliveryResult` and `lastFailureCode` with `apifox_docs_watch` (`status`). A delivery result of `desktop` means the client accepted the notification, not that the OS displayed it.

</details>

<details>
<summary>Watchers and caching</summary>

Bound sessions share directory watchers. Up to eight directories are watched with two concurrent scans. Extra directories queue. Saves are grouped over 400 ms by default, up to five seconds. Automatic scans of one folder start at least two seconds apart. A pause persists across reloads until you click **Resume watching**.

Under **Settings → Apifox Docs → Advanced options**, automatic incremental scanning caches parsed files from 100 candidate files onward. Open **More actions → Statistics and diagnostics** in the session panel to check timings and cache hits.

Click **Clear scan cache for this folder** in that dialog to reparse files on the next scan. This keeps baselines, confirmations and ignores. **Do not delete the database to clear the cache.** It also holds records for other projects.

</details>

<details>
<summary>Bindings, project suggestions and local storage</summary>

Suggestions use Git and Composer metadata, folder names and past selections. Temporary overrides expire when the host releases the session or the plugin reloads. Changing a folder default invalidates affected plans and stops pending uploads. Verify any requests already sent.

The plugin stores local state in `~/.dsh/apifox-docs/state.sqlite`: folder bindings, session preferences, project matching history, baselines, scan cache, watcher state, notification receipts, local changes, publish logs, sync history and tool reports. DSH still manages plugin settings and credentials.

Baselines distinguish local repository, subdirectory, Git branch, Apifox project and target branch. Without Git, the actual folder identifies the local project.

Local changes are independent of the sync baseline and scoped by actual folder, Git branch, Apifox destination and scan scope. Tracking resumes after restart. When the parser version changes, the next complete, stable scan establishes a new starting point without keeping summaries of previous pending changes.

An incomplete scan retains previous results and cannot establish removals. Check disk space and permissions for storage errors, or narrow the scan scope if the tracking limit is reached. Rescan after resolving the issue. Do not reset the baseline or bulk upload to restore local notifications.

Sync history retains up to 90 days, 1,000 operations or 10 MiB per scope, whichever comes first, with a 100 MiB global limit. Clearing history affects only the current session and scope.

</details>

## Development

Run these commands from the repository root. Restart DSH after upgrading the host.

```bash
npm ci
npm test
dsh plugin --profile web add .
```

[Development notes](DEVELOPMENT.md) · [Baseline design](docs/auto-baseline-design.md) · [UX design](docs/ux-redesign/README.md) · [Endpoint counts](docs/ux-redesign/04-endpoint-state-and-metrics.md) · [MIT license](LICENSE)

In the [offline demo](docs/demo.html), try different remote results in chapter 4. Chapters 5–7 cover local changes, filters, the four views, sync confirmation and history. Download it and open it in a browser. Press Space to pause or ← / → to step through it. It makes no network requests.
