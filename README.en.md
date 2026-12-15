# dsh-apifox-docs

[简体中文](<README.md>) · English

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for scanning PHP HTTP APIs, previewing OpenAPI 3.0.3, and syncing selected endpoints to [Apifox](https://apifox.com) after confirmation. It supports ThinkPHP, Laravel, and webman. Scanning runs directly on source files without starting the application or installing PHP or Composer.

## Install and configure

Run the following in a terminal. Replace `web` with your DSH profile name if needed.

~~~bash
dsh plugin --profile web add dsh-apifox-docs
~~~

Start the selected profile and open the Apifox documentation plugin in the **Plugins** sidebar. To enable uploads, set the Apifox project ID and a system-level API access token from your Apifox account settings. The host's `APIFOX_ACCESS_TOKEN` environment variable takes precedence over the saved token. Saving an empty token field keeps the existing token.

Open the PHP project in a main DSH session and call `apifox_docs_status` to check the configuration. Call `apifox_docs_scan` to see the endpoints and scan diagnostics. The tools accept a `root` for projects in workspace subdirectories. Use the same `root` throughout the workflow.

## Preview and review changes

1. Use `apifox_docs_scan` to find endpoint IDs. Pass `full: true` to export the complete scan report.
2. Use `apifox_docs_preview` with selected `endpointIds` and `output: "file"` to export an OpenAPI 3.0.3 document. The default mode returns a summary. You can also import the exported JSON in Apifox. [Apifox import guide](https://docs.apifox.com/import-openapi-swagger)
3. Call `apifox_docs_diff` to create a local baseline. The first complete scan stores the detected endpoints and reports zero changes. Later scans report additions, modifications, and removals. Set `includeUncertain: true` to review uncertain results and their reasons.
4. Use `apifox_docs_baseline` with `show`, `ignore`, `unignore`, or `reset` to manage the baseline. Ignored endpoints reappear when their API definitions change.

Scan, preview, and diff run offline. Baselines live under `~/.dsh/apifox-docs/baselines/`. Git is optional. In Git repositories, baselines are scoped by repository, project directory, and branch. Outside Git, the project directory identifies the baseline.

## Watch files and sync

If watching is enabled, running `apifox_docs_diff` in the project's main session starts monitoring after it establishes or reads the baseline. You can also start it with `apifox_docs_watch` and `{"action":"start"}`. Save PHP files, then use `apifox_docs_status` or `apifox_docs_watch` with `{"action":"status"}` to check pending changes. By default, saves are grouped after 1.5 seconds of inactivity, with at least 60 seconds between scans. Use `{"action":"stop"}` to stop watching.

Select the endpoint IDs you want to upload and confirm using `apifox_docs_sync`.

~~~json
{"endpointIds":["GET /v2/assets/{id}"],"confirm":true,"dryRun":true}
~~~

The example generates and validates the payload offline. Remove `dryRun` after review to upload. The default `AUTO_MERGE` strategy preserves existing folder assignments. Uploads require explicit confirmation. Handle remote removal of endpoints in Apifox. Successful uploads update the corresponding entries in an existing local baseline.

## Compatibility and limits

- The package declares compatibility with DSH 0.2.0 through 0.3.0, including prerelease ranges starting at 0.2.0-rc.1.
- Static scanning can miss dynamic routes and runtime-generated response shapes. Review the scan diagnostics before syncing.
- Pending changes appear in the DSH tools. Reviewing and syncing changes from the settings page is on the roadmap.

## Develop locally

~~~bash
npm ci
npm test
dsh plugin --profile web add .
~~~

See the design and verification process in the [development notes](https://github.com/winson-young/dsh-apifox-docs/blob/master/DEVELOPMENT.md).

## License

[MIT](<LICENSE>)
