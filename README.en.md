# Apifox Docs for DeepSeek Harness

[简体中文](README.md) · English

**Save a PHP file, review the field changes, and confirm which endpoints to sync to [Apifox](https://apifox.com).**

`dsh-apifox-docs` reads ThinkPHP, Laravel and webman source files directly. Scan, compare local changes and preview OpenAPI documents offline without starting the app or installing PHP or Composer. Checking the current Apifox document requires a connection.

[![npm](https://img.shields.io/npm/v/dsh-apifox-docs?color=cb3837)](https://www.npmjs.com/package/dsh-apifox-docs) [![DSH](https://img.shields.io/badge/DSH-0.3.x-416ae6)](https://github.com/deepseek-ai/deepseek-harness) ![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3-14804a) [![MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[Quick start](#quick-start) · [First publish](#first-publish) · [Local changes](#local-changes) · [Daily changes](#daily-changes) · [Needs attention](#needs-attention) · [Remote checks](#remote-checks) · [Sync history](#sync-history) · [Tool reference](#tool-reference)

Suppose `items[].quantity` in `POST /api/v2/orders/create` changes from `string` to `integer`. Open **Session panel → Apifox Docs → To sync** to review the field before sending anything. In this example, only one of 46 paths has been selected by hand.

![To sync shows the quantity type change, numbered pages and one order endpoint selected across pages](docs/images/workbench-en.png)

Screenshots use the 0.5.0 UI components with fictional project data. Download the [offline demo in Chinese](docs/demo.html) and open it in a browser for a walkthrough.

| Goal | Where to start |
| --- | --- |
| Publish for the first time | Use the **First publish** card in the session panel. If Apifox already has documentation, use **Check now** first. |
| See what changed on save | **Local changes** includes edits to unpublished endpoints. |
| Choose what to upload | **To sync** lists additions, changes and local removals. Nothing is selected by default. |
| Investigate parsing issues or an unknown outcome | In **Needs attention**, filter by reason and open the affected endpoint. |
| Find a definition or its source | **All endpoints** includes synced and ignored paths. Removed paths are hidden by default. |

## Quick start

### 1. Install and connect

Requires DeepSeek Harness (DSH) `^0.3.0-rc.2` and a host runtime with built-in `node:sqlite` support. We recommend Node.js 24. Replace `web` with your DSH profile name.

```bash
dsh plugin --profile web add dsh-apifox-docs
```

Create a system-level access token in your Apifox account settings. Open **Settings → Apifox Docs** in DSH, enter the **API key** and click **Connect and load projects**. The host environment variable `APIFOX_ACCESS_TOKEN` takes precedence over a saved key.

<details>
<summary>Show connection and notification settings</summary>

![Apifox connection settings with the API key field, change notifications and advanced options](docs/images/settings-en.png)

</details>

### 2. Link a local folder

Open **Session panel → Apifox Docs** in a main session. If several PHP projects share the workspace, select a local folder first. Click **Choose Apifox project**, search by name, team or ID, verify the destination and click **Link folder**.

![Link the local store-api folder to Store API in the Engineering team, project 12790](docs/images/binding-en.png)

Other main sessions in `store-api` inherit this choice. Each folder, clone and worktree has its own binding. For a temporary test, choose **Switch for this session only**.

> **This version starts with an empty database.** The first write creates `~/.dsh/apifox-docs/state.sqlite` (format 3). The plugin neither migrates old files nor overwrites incompatible databases. If you have an older database, stop all DSH instances using it and move the database and its journal files together to a backup directory. Restart DSH, relink the folder and check Apifox before uploading again. Confirmations, ignored versions, unresolved uploads and history do not carry over.

<a name="first-publish"></a>

### 3. Check for existing documentation before publishing

Linking starts a scan. In this example, **All endpoints 4**, **First publish 4** and **Local changes 0** mean the scan found four paths and no edits since tracking began. These counts do not prove that the Apifox project is empty.

![Session panel with the Check now icon beside Watching, four workbench shortcuts and the First publish card](docs/images/panel-en.png)

- **Existing documentation, or not sure?** Click the refresh icon (**Check now**) next to **Watching**. Wait for the check to finish. If it cannot verify the project, check permissions and the linked destination before proceeding.
- **Paths still unpublished?** Click **First publish → Review and publish**. This opens a preview without uploading anything. If there is no card, go to [Local changes](#local-changes) or [To sync](#daily-changes).

![First publish preview for project #12790, main branch, automatic merge, one parsing warning, four operations and two folders](docs/images/publish-en.png)

**Check the total at the bottom.** First publish includes all eligible unpublished paths. Searching or changing pages only changes what you see. This preview includes four operations, one with a [parsing warning](#incomplete-requests-or-responses).

1. Verify the project, local folder, Git branch and write mode. Expand **Branch, module and folder IDs** to check the Apifox destination. Automatic merge preserves existing folders.
2. Choose one method per path. The plugin prefers fully parsed methods, then POST, GET and other methods alphabetically. If you change a method, click **Refresh preview** and review the folders again.
3. Click **Choose folder** for a new endpoint and search by full folder path. **Change entire group** includes hidden items and other pages. Click **Apply and refresh preview** to review changes without uploading. Use **Show root items only** to review root destinations before approving them separately. Filters do not limit approval.
4. Click **Confirm upload** within five minutes. Preview again if the plan expires or the target or content changes. Remaining initial paths stay on the first-publish list. After the first successful upload, newly discovered eligible paths appear in **To sync**.

**Publishing just one endpoint?** Find it in **All endpoints**. If eligible, click **Add to selection** in its details and verify that the preview contains only that endpoint before confirming.

## Local changes

**Local changes compares versions of your source code, not the live Apifox document.** The first complete, stable scan after linking sets the starting point. Subsequent saves check routes, parameters, validation rules, response shapes and documentation comments. Logging or formatting changes alone usually produce no entries.

![Local changes shows when tracking began, the last trusted local and confirmed remote versions, and the order quantity type change](docs/images/local-en.png)

**Local changes shows one row per path and paginates by path.** Search by method or path and open a row to see field changes. For synced paths, only confirmed methods are tracked. If an unsynced path has multiple methods, use the **Request method** dropdown in the details to see the changes for each method.

Edits accumulate until handled. Reverting to the original definition clears the net change. If an unpublished endpoint goes from 3 parameters to 9, you see 6 additions without the endpoint becoming a daily sync task.

- **Publish just the selected method?** Click **View endpoint** or **Review sync changes**, then **Preview this method**. Only that method is uploaded, and only after you confirm. If you see **Review issue**, check the cause first.
- **Just clearing a local reminder?** **Mark handled locally** or **Mark all methods on this path handled** closes reminders for all methods on that path for the current version. It does not upload, ignore the endpoint or remove it from **To sync**. Review the path again if its version changes.
- **Undecided?** Close the view. Reading and previewing leave the entry open. A successful sync can clear the matching version but not newer edits.

## Daily changes

1. Open **To sync** and check **Overview and changes**. Clicking a path opens its details without selecting it. **Nothing is selected by default.** Use **More filters** to narrow the list by method or other criteria.
2. Select endpoints individually or click **Select safe on page**. Choose one method per path. Use **Selected method** to switch when several are available.
3. Check **Selected across pages** and click **Preview sync**. Below, only the order endpoint will go to project `#12790` in its original `Store/Orders` folder.
4. Verify the destination, branch, folders and count. You can change folders for new endpoints in the preview. To change the endpoint list, click **Back to selection**. Click **Confirm sync** before the deadline and check individual results in [Sync history](#sync-history).

![Preview sync (1) shows POST /api/v2/orders/create and its original folder, with Back to selection and Confirm sync actions](docs/images/confirm-en.png)

**Changing pages does not clear selections.** In the workbench, sync history and longer first-publish lists, click a page number or enter one in **Go to** and press Enter. Choose 10, 20 (default), 50 or 100 items per page. Changing filters or page size returns to page one. The `1 / 20` above the details is the position within the current page, not the page number.

Filtering, paging or reopening the same workbench preserves valid manual selections. New changes stay unselected. Select an endpoint again if its version changes. To send just one, check for selections on other pages and use **Clear selection** first if needed. You can ignore a change until the endpoint definition changes again.

**Locally removed paths** are not deleted by an upload. Verify that the endpoint was retired. Remote deletion is irreversible and requires a separate preview, a unique ID and confirmation. Ignoring a removal only affects local records.

### Incomplete requests or responses

If the scanner can identify the route and handler and only parts of the request or response are unclear, the endpoint can still appear in **First publish** or **To sync**. Check the parsing warnings in the preview.

- **Existing endpoints:** The plugin treats parameters, the request body and responses as separate sections. For each incomplete section, it keeps the entire section from the latest Apifox export for the same method and path. For example, if only the response is unclear, the plugin updates the request from source and keeps all remote responses.
- **Confirmed new endpoints:** The plugin keeps the request fields it recognized. If it cannot fully parse the response, OpenAPI includes only a `default` response with the required description and no body.

## Needs attention

Select a reason above the list to filter by it. Select it again to clear the filter. Each reason counts distinct paths. Different methods on the same path may have different issues, so the counts can overlap.

![Needs attention shows incomplete scan data and an unknown sync result. Check Apifox is available before retrying the invoice endpoint.](docs/images/issues-en.png)

| What you see | What to do |
| --- | --- |
| Incomplete scan data | Use **Open source** to check the route, handler and fields. Checking Apifox cannot fill gaps in the source. For incomplete fields, see [how sections are preserved](#incomplete-requests-or-responses). |
| Remote unverified or remote mismatch | Verify the project, branch and module, then [check the remote document](#remote-checks). A matching path alone does not prove the method and fields match. |
| Sync result unknown | As in the invoice example, click **Check Apifox** in the details. This does not resend anything. If still unresolved, inspect the remote document yourself. Only if the endpoint still needs syncing should you tick the verification box and click **Preview single retry**. |
| Confirmed failure | Check the cause in [Sync history](#sync-history). Once resolved, use **More actions → Preview failed uploads** in the session panel to review eligible retries. |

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
- **Which folders can I choose?** First publish, single and batch syncs, and retries offer folder choices only for eligible new endpoints. Pick from folders visible in the current Apifox export, including parents. Empty folders cannot be inferred. A fixed `folderId` in the sync tool disables per-endpoint choices and omits folder paths from the request. Automatic merge does not move existing endpoints. [Apifox folder reference](https://docs.apifox.com/x-apifox-folder)
- **Just this time or for future uploads?** Manual choices apply only to this upload by default. If the preview shows a URL prefix, you can remember a folder for it. For example, mapping `/marketing/dealer` to `Marketing/Dealers` makes that folder the preferred suggestion for a new `/marketing/dealer/export` endpoint. You can remember only one folder per prefix, never the root.
- **When is a rule saved?** Only after the entire upload succeeds. The new rule replaces the local rule for the same prefix in the same Apifox project, branch and module. If you see a warning that the rule was not saved, the upload succeeded. Do not upload again just to save the rule.
- **How are folders suggested?** The longest saved prefix matching whole URL segments takes priority. Without a matching rule, suggestions use other methods on the same path, previously used folders still visible, the same controller, the longest consistent path prefix and folder names matching URL segments. The plugin does not pick a folder if the saved destination disappears or the evidence conflicts. If the export fails, check permissions and connectivity and preview again. Cached suggestions are not reused.
- **Root requires separate approval.** Unmatched endpoints and endpoints explicitly assigned to root block the entire upload until approved. Review and approve them again after generating a new preview.
- **An upload receipt does not prove placement.** After uploading, the plugin reads a fresh export for successful items and compares exact methods and paths. Sync history separates the requested destination and its source from the last observed folder. If they differ, inspect or move the endpoint in Apifox, then click **Recheck folders** instead of uploading again.
- **Pending** means the evidence is insufficient. A failed export, missing method or folder field, or a fixed ID with no path mapping does not prove root placement. Folder checks never move endpoints, rewrite upload results or trigger retries.

## Sync history

Open **More actions → Sync history** in the session panel, or click **Sync history** at the top of **To sync**, **Needs attention** or **All endpoints**. Filter by action, result or time and expand a record to inspect individual endpoints.

![Dark theme with dated sync, ignore and retry records and controls for jumping between three pages](docs/images/history-en.png)

**History shows the original outcome, not the current remote state.** For an unconfirmed upload, click **Check Apifox**. Verification appears separately. Confirmation requires the same local version, matching method and path, and a remote definition matching the upload. If the export is unavailable, only local records are checked. See [Needs attention](#needs-attention) for unresolved items.

## Tool reference

Try asking DSH to scan the current PHP project and save an OpenAPI preview of the order endpoint locally without uploading it. This works offline without a key.

| DSH tool | Common use |
| --- | --- |
| `apifox_docs_status` | Check configuration, framework and binding. |
| `apifox_docs_scan` | Find endpoint IDs. Set `full: true` to save the complete scan report in SQLite. |
| `apifox_docs_preview` | Pass `endpointIds` to preview OpenAPI 3.0.3. The default is a summary. Use `output: "sqlite"` to save the full OpenAPI JSON. |
| `apifox_docs_diff` | List daily changes. Set `includeUncertain: true` to include uncertain paths. |
| `apifox_docs_local_changes` | Inspect local changes for the linked session. `action` defaults to `list`. Use `detail` for one method. Use `dismiss` only on explicit request: it marks all methods on that path handled locally for the current version. Both require the entry’s `id` and `version`. |
| `apifox_docs_baseline` | Use `show`, `ignore` or `unignore`. `reset` resets sync baseline observations for the next complete scan, not the separate local change records. |
| `apifox_docs_watch` | Use `status` for progress, `check` to request a check or `stop` to pause the session. |
| `apifox_docs_sync` | Pass one method ID per path. Use `dryRun: true` for offline validation or `previewFolders: true` for an online folder preview. Neither uploads. Do not combine them. |
| `apifox_docs_history` | Use `list`, `detail` or `summarize` to review sync history for the current session and project. For `list`, use a zero-based `offset` with `limit` for direct access or `cursor` to continue, never both. `verify` checks local records only. Use `checkFolders` with `operationId` to fetch current folders for successful items. Neither action resends an upload. |
| `apifox_docs_report` | Read a local report in chunks by `key`. Pass `offset` to continue. |

`apifox_docs_local_changes` actions `list` and `detail` are read-only and do not advance tracking. Filter `list` by search text (`query`), uppercase HTTP method (`method`), local status (`kind`) or parsing issue (`issue`).

- `items` contains one primary entry per path. Its `variants` list gives the `method`, `kind` and `syncState` of other changed methods on that path. To inspect a specific method, filter by `method` (e.g. `{"method":"POST"}`), then pass the returned primary entry’s `id` and `version` to `detail`. Open the panel for truncated details.
- `total` counts matching paths; `operations` counts matching methods. Pages are based on paths. Keep the same filters and pass `nextOffset` as `offset` and the top-level `version` as `expectedVersion`. If a version expires, reload the list and review the entry again.

**Read a full report.** Full scans, previews with `output: "sqlite"` and oversized scan, diff and sync results return `report: { key, database, bytes }` instead of a separate file. `database` is the local database path. The `key` (e.g. `scan:<uuid>`) identifies a row in the `reports` table whose `value` contains the full JSON.

Call `apifox_docs_report({key: report.key})`. If the result includes `nextOffset`, repeat with the same `key` and `offset: nextOffset`. Concatenate the `text` chunks in order before parsing the JSON. Use the complete OpenAPI preview for [manual import into Apifox](https://docs.apifox.com/import-openapi-swagger).

Reports stay on this machine. The database retains up to 100 reports totaling at most 128 MiB. When a new report would exceed either limit, the plugin removes the oldest reports first.

`apifox_docs_preview` and `dryRun` use local information only. They do not include remote sections. Avoid overwriting existing documentation with an incomplete offline preview. For a dry run of `apifox_docs_sync`, substitute an ID from your scan.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"dryRun":true}
```

**Preview folders online without uploading.** Replace `dryRun: true` with `previewFolders: true`. Keep the required `confirm: true`. Offline validation accepts neither `previewFolders: true` nor `folderChoices`.

1. Omit `folderChoices` on the first preview. Check `folderEditor.items` for eligible new endpoints and `folderEditor.paths` for available folders. Review root destinations in `rootIds` and conflicts in `conflictIds`. If `truncated: true`, use `apifox_docs_report` to read the full report first. If the full result has no `folderEditor`, omit manual choices.
2. To preview again, include all manual choices in `folderChoices` and omit unchanged rows. Use an exact listed folder `path` or `""` to explicitly select root. In the preview, `source: "manual"` marks a manual choice. A missing `path` means root for manual choices and no match otherwise.
3. Use `remember: true` only for a non-root folder on a row with a `prefix`. To save a rule, include that row even if you accept the suggestion. `previousPath` is the folder in the existing rule for that prefix.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"previewFolders":true,"folderChoices":[{"id":"POST /api/v2/orders/create","path":"Store/Orders","remember":true}]}
```

**To upload, keep the reviewed `folderChoices` and omit both `dryRun` and `previewFolders`.** `confirm: true` does not authorize root. On `ROOT_CONFIRM_REQUIRED`, review the list, pick folders or fix the export and preview again. Only pass `confirmRoot: true` with explicit approval for every endpoint going to root in this request. `mappingWarning: true` means the upload succeeded but the rule was not saved.

The `root` argument names a local folder, not an Apifox folder. Use the same `root` for scan, preview and sync. An explicit `root` uses that folder’s binding and leaves the session selection intact.

**Find uploads to a temporary destination.** If you set `folderId`, `schemaFolderId`, `branchId` or `moduleId` for an upload, use the original session, folder, project and Git branch. Pass the same IDs to `apifox_docs_history`, e.g. `{"action":"list","folderId":20,"branchId":22}`. Repeat them for each page, detail, summary or verification request. Omitted fields use the current binding. The panel only shows and clears history for the bound destination.

## Advanced settings

<details>
<summary>Request bodies, merging and interruptions</summary>

A controller can mix `v::input()` and `BaseValidator::validate()`. The scanner reads the input source and rules at each call. Unknown field types default to `string`; this does not establish a server-side constraint. Unresolved dynamic enum values are omitted.

Inferred PHP request bodies use `multipart/form-data`. Files retain `binary` format. Query parameters, path parameters and responses keep their formats. If only an old record shows JSON, [check the remote document](#remote-checks) first.

Comparisons and exports skip the global `Authorization` header, regardless of case. Other headers and query parameters with the same name are unaffected. Source locations, confidence and diagnostics stay local. Exported and synced documents omit `x-dsh-*` extensions.

All selected IDs must match a fresh scan. The default `AUTO_MERGE` mode preserves existing folders. Uploads are grouped by full folder path and sent sequentially in batches of up to 50 per group. Root and existing endpoints without an exported folder are kept separate. A fixed `folderId` applies to the whole upload without adding folder paths.

If a complete export was available before upload, each subsequent batch checks a fresh export. If the destination disappears, the remote method or contract changes, or the check fails, the plugin stops. Preview again before continuing. Cancellation stops future batches. Completed batches remain in Apifox. Interrupted jobs do not resume automatically.

`batches[].target` records the requested destination. `folderCheck` counts `matched`, `mismatch` and `pending` among successful uploads. Use `apifox_docs_history` with `detail` for individual observations or `{"action":"checkFolders","operationId":"<operation ID>"}` to update them. For results over 4 KiB, see the [tool reference](#tool-reference) to read the full report.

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

The folder index is scoped to the Apifox project, branch and module. It caches only observed folder paths and hashed prefix evidence, not the exported document. Every check still requires a fresh export. Explicit mappings are stored separately and are not evicted with the derived index.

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
