# Apifox Docs for DeepSeek Harness

[简体中文](README.md) · English

**Save a PHP file, review the field changes, and confirm which endpoints to sync to [Apifox](https://apifox.com).**

`dsh-apifox-docs` reads ThinkPHP, Laravel and webman source files directly. Scan, compare local changes and preview OpenAPI documents offline without starting the app or installing PHP or Composer. Checking the current Apifox document requires a connection.

[![npm](https://img.shields.io/npm/v/dsh-apifox-docs?color=cb3837)](https://www.npmjs.com/package/dsh-apifox-docs) [![DSH](https://img.shields.io/badge/DSH-0.3.x-416ae6)](https://github.com/deepseek-ai/deepseek-harness) ![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3-14804a) [![MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[Quick start](#quick-start) · [First publish](#first-publish) · [Local changes](#local-changes) · [Daily changes](#daily-changes) · [Needs attention](#needs-attention) · [Remote checks](#remote-checks) · [Folder mappings](#folder-mappings) · [Sync history](#sync-history) · [Tool reference](#tool-reference)

Suppose `items[].quantity` in `POST /api/v2/orders/create` changes from `string` to `integer`. Open **Session panel → Apifox Docs → To sync** to review the field before sending anything.

![Review the order quantity type change in To sync and select the paths to upload](docs/images/workbench-en.png)

**0.7.1** recognizes strict mixed-type enums in Respect and response fields declared with PHPDoc `@return array{...}`. Local change details now identify unresolved fields when possible.

You can [manage folder mappings](#folder-mappings) and [verify upload destinations](#sync-history). Screenshots use fictional data. Download the [offline demo in Chinese](docs/demo.html) for a walkthrough of the basics.

| Goal | Where to start |
| --- | --- |
| Publish for the first time | Use the **First publish** card in the session panel. If Apifox already has documentation, use **Check now** first. |
| See what changed on save | **Local changes** includes edits to unpublished endpoints. |
| Choose what to upload | **To sync** lists additions, changes and local removals. Nothing is selected by default. |
| Investigate parsing issues or an unknown outcome | In **Needs attention**, filter by reason and open the affected endpoint. |
| Find a definition or its source | **All endpoints** includes synced and ignored paths. Removed paths are hidden by default. |
| Route new endpoints by URL | In **More actions → [Folder mappings](#folder-mappings)**, link a URL prefix to an Apifox folder. |
| Check where an upload landed | Open **[Sync history](#sync-history)** and compare the expected and actual folders. |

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

> **Upgrading?** The plugin reuses compatible `~/.dsh/apifox-docs/state.sqlite` databases (format 3). It does not migrate old files or overwrite incompatible databases. Only if the format is incompatible, stop all DSH instances using the database and move it and its journal files together to a backup directory. Restart DSH and relink the folder. Confirmations, ignored versions, unresolved uploads, mappings and history do not carry over to a new database. Check Apifox before uploading again.

<a name="first-publish"></a>

### 3. Check for existing documentation before publishing

Linking starts a scan. **First publish** counts paths not yet confirmed as published locally. It does not mean the Apifox project is empty.

![Session panel with the Check now icon beside Watching, four workbench shortcuts and the First publish card](docs/images/panel-en.png)

- **Existing documentation, or not sure?** Click the refresh icon (**Check now**) next to **Watching**. Wait for the check to finish. If it cannot verify the project, check permissions and the linked destination before proceeding.
- **Paths still unpublished?** Click **First publish → Review and publish**. This opens a preview without uploading anything. If there is no card, go to [Local changes](#local-changes) or [To sync](#daily-changes).

![First publish preview with the project, branch, parsing warnings and folders for new endpoints](docs/images/publish-en.png)

**Check the total at the bottom.** First publish includes all eligible unpublished paths. Searching or changing pages only changes what you see.

1. Verify the project, local folder, Git branch, write mode and [parsing warnings](#incomplete-requests-or-responses). Expand **Branch, module and folder IDs** to check the Apifox destination.
2. Choose one method per path. The plugin prefers fully parsed methods, then POST, GET and other methods alphabetically. If you change a method, click **Refresh preview**.
3. Review the [folders for new endpoints](#folder-mappings). Click **Apply and refresh preview** after edits. Root destinations require separate approval.
4. Click **Confirm upload** within five minutes. Preview again if the plan expires or the target or content changes. Remaining initial paths stay on the first-publish list. After the first successful upload, newly discovered eligible paths appear in **To sync**.

**Publishing just one endpoint?** Find it in **All endpoints**. If eligible, click **Add to selection** in its details and verify that the preview contains only that endpoint before confirming.

## Local changes

**Local changes compares versions of your source code, not the live Apifox document.** The first complete, stable scan after linking sets the starting point. Subsequent saves check routes, parameters, validation rules, response shapes and documentation comments. Logging or formatting changes alone usually produce no entries.

![Local changes shows field differences by path and the last confirmed version of the order endpoint](docs/images/local-en.png)

Each path appears once. Synced paths track only confirmed methods. For an unsynced path, switch **Request method** in the details. Edits accumulate until handled or fully reverted. If an unpublished endpoint goes from 3 parameters to 9, you see 6 additions without a new **To sync** task.

- **Publish one method:** Click **View endpoint** or **Review sync changes**, then **Preview this method**. Confirm to upload. If you see **Review issue**, check the cause first.
- **Clear a local reminder:** **Mark handled locally** or **Mark all methods on this path handled** closes the current version of the path without uploading, ignoring it or removing it from **To sync**.
- **Undecided?** Reading and previewing leave the entry open. A successful sync clears only the matching version, not newer edits.

## Daily changes

1. Open **To sync** and check **Overview and changes**. Clicking a path opens its details without selecting it. **Nothing is selected by default.** Use **More filters** to narrow the list by method or other criteria.
2. Select endpoints individually or click **Select safe on page**. Choose one method per path. Use **Selected method** to switch when several are available.
3. Check **Selected across pages** and click **Preview sync**. To edit the list, click **Back to selection**.
4. Verify the project, branch, [folders](#folder-mappings) and count. Click **Confirm sync**, then review individual results in [Sync history](#sync-history).

![Review endpoints and folders before going back to the selection or confirming the sync](docs/images/confirm-en.png)

**Filtering, paging and reopening the workbench preserve valid selections.** To send just one endpoint, use **Clear selection** first. New changes stay unselected. Select an endpoint again if its version changes. Ignored changes reappear if the definition changes.

In the workbench, sync history and longer first-publish lists, click a page number or enter one in **Go to** and press Enter. Choose 10, 20 (default), 50 or 100 items per page. The `1 / 20` above the details indicates the position within the current page.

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

Saving a PHP file compares the source with local records. If a teammate updated Apifox or a change looks stale, click **Rescan** in the workbench or **Check now** in the session panel. Both read the linked target’s [OpenAPI export](https://apifox-openapi.apifox.cn/api-173411997) without uploading.

- **Publication is tracked by path.** Any remote method counts. You need not publish the others. If the last remote method is removed, the local path returns as added or uncertain.
- **Fields are compared by method and path.** GET fields are never compared with POST fields. If Apifox already uses a form but lacks `note`, the check clears a stale JSON-to-form change and keeps the field difference.
- **If the export fails or is ambiguous**, earlier records remain available. Check the project, branch, module, permissions and connection, then rescan. [Incomplete endpoints](#incomplete-requests-or-responses) require proof that they are new or that the remote sections can be preserved safely. Preview again if the remote structure changes.

## Folder mappings

**Route new endpoints by URL.** Map `/api/v2/orders` to `Store/Orders` to suggest that folder for a new `/api/v2/orders/create` endpoint. Local rules are shared across sessions targeting the same Apifox project, branch and module. Editing a rule never uploads, moves or deletes existing endpoints.

1. Click **Folder mappings** above **To sync**, **Needs attention** or **All endpoints**, or open **Session panel → Apifox Docs → More actions → Folder mappings**. The panel reads the Apifox export on opening. Click **Refresh folders** to fetch it again. **Saved** lists local rules. **Learned** shows read-only suggestions from consistent paths in this export.
2. Click **Add mapping**, enter a static URL prefix (leading slash, no trailing slash, parameters or wildcards), choose a full folder path and click **Save**. Choose from exported folders and their parents. You cannot save the root or infer empty folders. [Apifox folder reference](https://docs.apifox.com/x-apifox-folder)
3. Under **Saved**, click **Edit** to change a prefix or folder, or **Delete → Confirm delete** to remove a rule. Adding or editing checks a fresh export. Viewing and removing saved rules work offline.

![Folder mappings shows saved URL prefixes and destinations with controls to refresh folders or add a mapping](docs/images/mappings-en.png)

![Add mapping: route new endpoints under /api/v2/returns to Store/Shipping](docs/images/mapping-edit-en.png)

If a folder is renamed or deleted while editing, click **Refresh folders and keep prefix**, choose a new folder and save. If another session changed the mappings, review the new version first. Each target can store up to 1,000 rules and 1 MiB in total.

**How does preview choose folders?** First publish, single and batch syncs, and retries use the same rules. Automatic merge keeps existing endpoints in place. A fixed `folderId` takes precedence for new endpoints and disables individual choices.

- **Suggestions:** The longest saved prefix matching whole URL segments wins. Otherwise the plugin considers other methods on the path, previous folders, the controller, shared URL prefixes and folder hierarchy. It does not guess from cache when evidence conflicts, a saved destination disappears or the export fails.
- **Manual changes:** Click **Choose folder** and search by full path. **Change entire group** includes other pages and filtered-out items. Changes apply once by default. If available, **Remember prefix** replaces the rule only after the entire upload succeeds. If saving the rule fails, add it in **Folder mappings** rather than uploading again.
- **Root approval:** After edits, click **Apply and refresh preview**. Use **Show root items only** to inspect unmatched endpoints and explicit root choices. Approval covers every root item, including hidden items and other pages. Without approval the entire upload is blocked. Each new preview requires fresh approval.

## Sync history

Open **Session panel → More actions → Sync history** or click **Sync history** at the top of **To sync**, **Needs attention** or **All endpoints**. Filter by action, result or time and open a record.

![Dark theme with dated sync, ignore and retry records](docs/images/history-en.png)

**Unknown upload result?** Click **Check Apifox**. Confirmation requires the same local version, matching method and path, and a remote definition matching the upload. If the export is unavailable, only local records are checked. See [Needs attention](#needs-attention) for unresolved items.

**Upload succeeded, but where did it land?** The plugin checks successful items against a fresh export by exact method and path. Filter the details by check result and compare the **Expected folder**, why it was chosen and the last observed **Actual folder**.

![Sync history details with expected and actual folders, result filters and Recheck folders](docs/images/folder-check-en.png)

| Result | Next step |
| --- | --- |
| Folder matches | The latest observation matches the intended folder. No action needed. |
| Folder mismatch | Inspect or move the endpoint in Apifox, then click **Recheck folders** instead of uploading again. |
| Folder check pending | A failed export, missing method or folder field, or unmapped folder ID does not prove root placement. Check Apifox directly or recheck later. |

Checks never move endpoints, resend uploads or rewrite original upload results.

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
| `apifox_docs_folder_mappings` | Manage [folder mappings](#folder-mappings) for the current binding. `list` reads local rules. `refresh` goes online. Use `add`, `edit` or `remove` only on explicit request. |
| `apifox_docs_history` | Review records with `list`, `detail` or `summarize`. `verify` checks only local records. Use `checkFolders` with `operationId` to fetch current folders for successful items. Neither action resends uploads. |
| `apifox_docs_report` | Read a local report in chunks by `key`. Pass `offset` to continue. |

<details>
<summary>Manage folder mappings for the current binding</summary>

1. Call `apifox_docs_folder_mappings` with `{"action":"refresh"}`. Review `mappings` (saved rules), `directories` (available folders) and `learned` (up to 1,000 suggestions from parent prefixes with at least two static URL segments). `remoteCheck: "unavailable"` means the export failed, not that the project has no folders. Read any `report` first. If you see `exportWarning`, the action succeeded. Check the panel instead of repeating the change.
2. Pass the latest `mappingRevision` with every change. Use this example as written only if the returned revision is `"empty"` and `directories` includes `Store/Orders`:

```json
{"action":"add","mappingRevision":"empty","prefix":"/api/v2/orders","path":"Store/Orders"}
```

3. For `edit`, also pass the previous `originalPrefix` and supply the new `prefix` and `path`. For `remove`, pass only `action`, `mappingRevision` and `prefix`. On `PLAN_CHANGED`, reload and review instead of overwriting. On `FOLDER_NOT_FOUND`, refresh and pick a visible folder.

</details>

<details>
<summary>Query local changes and read full reports</summary>

`apifox_docs_local_changes` actions `list` and `detail` are read-only. Filter by `query`, uppercase `method`, `kind` or `issue`. Each path has one primary entry in `items`; other changed methods appear in `variants`. To inspect a method, filter by `method`, then pass the primary entry’s `id` and `version` to `detail`. Open the panel for truncated details.

`total` counts paths; `operations` counts methods. To page by path, keep the filters and pass `nextOffset` as `offset` and the top-level `version` as `expectedVersion`. Reload if the version expires.

**Read a full report.** Full scans, previews with `output: "sqlite"` and oversized scan, diff, folder mapping and sync results return local reports. Pass `report.key` (e.g. `folders:<uuid>`) to `apifox_docs_report`. If you receive `nextOffset`, keep the same `key` and pass `offset: nextOffset`. Concatenate `text` chunks in order before parsing JSON. Use the complete OpenAPI preview for [manual import into Apifox](https://docs.apifox.com/import-openapi-swagger).

The local SQLite `reports` table retains up to 100 reports totaling at most 128 MiB. The oldest reports expire first.

</details>

<details>
<summary>Validate offline, preview folders and confirm sync</summary>

`apifox_docs_preview` and `dryRun` use local information only. They do not include remote sections. Avoid overwriting existing documentation with an incomplete offline preview. For a dry run of `apifox_docs_sync`, substitute an ID from your scan.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"dryRun":true}
```

**Preview folders online without uploading.** Replace `dryRun: true` with `previewFolders: true`. Keep `confirm: true`. Offline validation does not accept folder choices.

1. Omit `folderChoices` at first. Check `folderEditor.items` for eligible new endpoints, `folderEditor.paths` for destinations, `rootIds` for root items and `conflictIds` for conflicts. Read any `report` first. Omit manual choices if the full result has no `folderEditor`.
2. Preview again with all manual choices in `folderChoices`. Use a listed folder `path` or `""` for root. The preview marks manual choices with `source: "manual"`.
3. Use `remember: true` only on rows with a `prefix` and a non-root folder. Include the row even if you accept its suggestion. `previousPath` is the previous folder for that prefix.

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"previewFolders":true,"folderChoices":[{"id":"POST /api/v2/orders/create","path":"Store/Orders","remember":true}]}
```

**To upload, keep the reviewed `folderChoices` and omit both `dryRun` and `previewFolders`.** `confirm: true` does not authorize root. On `ROOT_CONFIRM_REQUIRED`, review the list, pick folders or fix the export and preview again. Only pass `confirmRoot: true` with explicit approval for every endpoint going to root in this request. `mappingWarning: true` means the upload succeeded but the rule was not saved.

The `root` argument names a local folder, not an Apifox folder. Use the same `root` for scan, preview and sync. An explicit `root` uses that folder’s binding and leaves the session selection intact.

**Find uploads.** For `apifox_docs_history` with `list`, pass a zero-based `offset` with `limit` for direct access or a `cursor` to continue, never both. If an upload specified `folderId`, `schemaFolderId`, `branchId` or `moduleId`, use the original session, folder, project and Git branch. Pass the same IDs on each query and check, e.g. `{"action":"list","folderId":20,"branchId":22}`. Omitted fields use the current binding. The panel only shows and clears history for the bound destination.

</details>

## Advanced settings

<details>
<summary>Request bodies, merging and interruptions</summary>

A controller can mix `v::input()` and `BaseValidator::validate()`. The scanner reads the input source and rules at each call. Unknown field types default to `string`; this does not establish a server-side constraint. Unresolved dynamic enum values are omitted.

Inferred PHP request bodies use `multipart/form-data`. Files retain `binary` format. Query parameters, path parameters and responses keep their formats. If only an old record shows JSON, [check the remote document](#remote-checks) first.

Comparisons and exports skip the global `Authorization` header, regardless of case. Other headers and query parameters with the same name are unaffected. Source locations, confidence and diagnostics stay local. Exported and synced documents omit `x-dsh-*` extensions.

The default `AUTO_MERGE` does not delete other endpoints or move existing ones. `overwriteBehavior` also accepts `OVERWRITE_EXISTING`, `KEEP_EXISTING` or `CREATE_NEW`. All selected IDs must match a fresh scan. Uploads run sequentially by full folder path in batches of up to 50. Root and unknown original folders stay separate. A fixed `folderId` omits folder paths.

If a complete export was available before upload, subsequent batches check fresh exports. A missing folder, changed method or contract, or failed check stops the upload until you preview again. Closing the panel does not cancel it. Cancellation stops future batches without rolling back completed ones. Interrupted jobs do not resume automatically. For partial failures, `ok` is `false`; see `errors`.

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

Watching starts when the baseline is ready and continues with the panel closed until the host releases the session. Sessions share scans for the same folder. Up to eight folders are watched with two concurrent scans. Extra folders queue. Saves are grouped over 400 ms by default, up to five seconds. Automatic scans of one folder start at least two seconds apart.

**Pause watching** or `stop` pauses the current session without cancelling confirmed uploads. The pause persists across reloads and relinking until you click **Resume watching**.

Under **Settings → Apifox Docs → Advanced options**, automatic incremental scanning caches parsed files from 100 candidate files onward. You can force it on or off or compare against a full scan, which uses the full result. Use **More actions → Statistics and diagnostics** to check timings and cache hits.

Click **Clear scan cache for this folder** in that dialog to reparse files on the next scan. This keeps baselines, confirmations and ignores. **Do not delete the database to clear the cache.** It also holds records for other projects.

</details>

<details>
<summary>Bindings, project suggestions and local storage</summary>

Suggestions use Git and Composer metadata, folder names and past selections. Temporary overrides expire when the host releases the session or the plugin reloads. Changing a folder default invalidates affected plans and stops pending uploads. Verify any requests already sent.

The plugin stores local state in `~/.dsh/apifox-docs/state.sqlite`: folder bindings, session preferences, project matching history, baselines, scan cache, watcher state, notification receipts, local changes, publish logs, sync history and tool reports. DSH still manages plugin settings and credentials.

The folder index is scoped to the Apifox project, branch and module. It caches only observed folder paths and hashed prefix evidence, not the exported document. Every check still requires a fresh export. Explicit mappings are stored separately and are not evicted with the derived index.

Baselines distinguish Git repository, subdirectory, Git branch, Apifox project, target branch, module and fixed endpoint and schema folder IDs. Without Git, the actual folder identifies the local project.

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
