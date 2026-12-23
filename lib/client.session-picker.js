window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.session-picker.js',
  factory() {
    const section = 'conversation.session.panel.section';
    const locale = 'session.apifoxDocs';
    const copy = {
      title: ['Apifox 文档', 'Apifox Docs'],
      searchHint: ['输入项目名、团队或 ID', 'Project name, team or ID'],
      projectCount: ['{count} 个项目', '{count} projects'],
      searchPaths: ['搜索多方法路径', 'Search paths with multiple methods'],
      filterHint: ['搜索只筛选列表，上传范围不变。', 'Search filters this list only. The upload includes all paths in the preview.'],
      noPaths: ['没有匹配的路径。', 'No matching paths.'],
      destinationDetails: ['分支、模块与目录 ID', 'Branch, module and folder IDs'],
      pathChanges: ['已更改 {count} 条', '{count} changed'],
      totalPreview: ['将上传 {count} 个方法', '{count} operations to upload'],
      clearSearch: ['清空搜索', 'Clear search'],
      folderSearch: ['搜索目录', 'Search folders'],
      scanStats: ['扫描信息', 'Scan details'],
      previewBusy: ['正在生成上传预览…', 'Preparing upload preview…'],
      more: ["更多操作","More actions"],
      details: ["详细统计与诊断","Statistics and diagnostics"],
      copyInfo: ["复制脱敏信息","Copy redacted info"],
      copied: ["已复制","Copied"],
      copyError: ["复制失败，请手动选择内容。","Copy failed. Select the text manually."],
      localChanges: ['本地变化', 'Local changes'],
      toSync: ['待同步', 'To sync'],
      issues: ['需处理', 'Needs attention'],
      LOCAL_INCOMPLETE: ['扫描未完成，未更新本地变化。请检查后重新扫描。', 'Scan incomplete. Local changes were not updated. Check the cause and rescan.'],
      localNotStarted: ['扫描未完成，尚未开始跟踪本地变化。', 'Scan incomplete. Local tracking has not started.'],
      localRetained: ['扫描未完成，上次的本地变化仅供查看。', 'Scan incomplete. Previous local changes are read-only.'],
      routeUnsupported: ['暂不支持此路由调用', 'Unsupported route call'],
      routeDynamic: ['无法静态确定路由路径或请求方法', 'Dynamic route path or HTTP method'],
      routeDuplicate: ['同一请求方法与路径重复注册', 'Duplicate method and path'],
      routeUnresolved: ['无法完整解析路由定义', 'Could not fully resolve the route definition'],
      sourceRead: ['无法读取源码或项目配置', 'Could not read source or project configuration'],
      sourceSyntax: ['PHP 文件解析失败', 'PHP parsing failed'],
      sourceLimit: ['超出扫描文件数量或大小限制', 'Scan file count or size limit reached'],
      LOCAL_STORAGE: ['无法读写本地变化记录，请检查存储空间与权限。', 'Cannot access local changes. Check storage and permissions.'],
      LOCAL_LIMIT: ['已达到跟踪上限，本地变化可能不完整。请缩小扫描范围。', 'Tracking limit reached. Local changes may be incomplete. Narrow the scan scope.'],
      initialTitle: ['首次发布 {count}', 'First publish {count}'],
      initialCheck: ['本地未发布不代表远端没有文档。已有文档请先点「立即检查」。', 'Unpublished locally does not mean absent in Apifox. Use Check now before publishing existing endpoints.'],
      reviewPublish: ['查看并发布', 'Review and publish'],
      chooseProject: ["选择 Apifox 项目","Choose Apifox project"],
      setup: ["去设置","Open settings"],
      settingsPath: ["打开「设置 → Apifox 文档」连接账号。","Open Settings → Apifox Docs to connect."],
      reconnect: ["重试连接","Retry connection"],
      localOnly: ["暂时无法连接 Apifox，仍可查看本地结果。","Apifox is offline. Local results are still available."],
      remoteUnchecked: ['未能核对 Apifox 远端接口，当前显示本地结果。', 'Could not verify endpoints in Apifox. Showing local results.'],
      authExpired: ["访问令牌已失效，请在设置中更新。","Your token expired. Update it in settings."],
      readingStatus: ["正在读取项目状态…","Reading project status…"],
      folderHere: ["当前目录","Current folder"],
      catalog: ['全部接口', 'All endpoints'],
      cacheHits: ['缓存命中文件', 'Cache hits'],
      parsedFiles: ['重新解析文件', 'Parsed files'],
      durationMs: ['扫描耗时（毫秒）', 'Scan time (ms)'],
      fallback: ['已回退全量解析', 'Full scan fallback'],
      shadowMatch: ['与全量结果一致', 'Matches full scan'],
      clearCache: ['清理此目录的扫描缓存', 'Clear scan cache for this folder'],
      cleared: ['缓存已清理，下次扫描将重新解析。', 'Cache cleared. The next scan will parse files again.'],
      yes: ['是', 'Yes'], no: ['否', 'No'],
      diagnosticHint: ["仅复制状态、时间与数量。","Only status, time and counts are copied."],
      cancelInit: ["暂停初始化","Pause setup"],
      refreshHint: ["请刷新连接状态后再同步。","Refresh the connection before syncing."],
      lastUpload: ["上次上传","Last upload"],
      noticeExpired: ['这些变化已处理或已更新，请查看当前清单。', 'These changes were handled or updated. Review the current list.'],
      noticeInvalid: ['项目或会话已变化，原提醒已失效。', 'The project or session changed. This alert has expired.'],
      closeNotice: ['关闭', 'Close'],
      changes: ['变更工作台', 'Review changes'],
      refreshList: ['重新扫描', 'Rescan'],
      searchChanges: ['搜索接口', 'Search endpoints'],
      checkUncertain: ['请核对接口和扫描范围后重新扫描。', 'Check the endpoint and scan scope, then rescan.'],
      added: ['新增', 'Added'],
      modified: ['修改', 'Modified'],
      removedEndpoint: ['源码已移除', 'Removed from source'],
      clearPage: ['取消本页选择', 'Deselect page'],
      selected: ['跨页已选', 'Selected across pages'],
      clearSelection: ['清空选择', 'Clear selection'],
      previous: ['上一页', 'Previous'],
      next: ['下一页', 'Next'],
      pagination: ['分页', 'Pagination'],
      pageNumber: ['第 {count} 页', 'Page {count}'],
      pageTotal: ['共 {count} 条', '{count} total'],
      perPage: ['每页条数', 'Items per page'],
      pageSize: ['{count} 条/页', '{count} / page'],
      jumpTo: ['跳至', 'Go to'],
      jumpHint: ['输入页码，按回车跳转', 'Enter page number and press Enter'],
      pageRange: ['请输入 1 到 {count} 之间的整数。', 'Enter a whole number from 1 to {count}.'],
      emptyList: ['没有匹配的接口。', 'No matching endpoints.'],
      loadingChanges: ['正在读取变更…', 'Loading changes…'],
      listError: ['无法读取变更，请重新扫描。', 'Could not load changes. Rescan to try again.'],
      staleSelection: ['以下接口已变更或处理，已取消勾选', 'Deselected changed or processed endpoints'],
      mixed: ['请分开选择不同操作的接口。', 'Select endpoints for one operation at a time.'],
      limitSelection: ['最多可选择 5000 个方法。', 'Select up to 5,000 operations.'],
      source: ['查看源码', 'Open source'],
      sourceMissing: ['无法打开源码，请检查文件位置。', 'Cannot open source. Check the file location.'],
      endpoint: ['接口', 'Endpoint'],
      parameter: ['参数', 'Parameter'],
      requestBody: ['请求体', 'Request body'],
      response: ['响应', 'Response'],
      changeValue: ['已更改', 'Changed'],
      required: ['必填', 'Required'],
      optional: ['非必填', 'Optional'],
      sync: ['预览同步', 'Preview sync'],
      ignore: ['预览忽略', 'Preview ignore'],
      unignore: ['预览解除忽略', 'Preview restore'],
      delete: ['预览远端删除', 'Preview remote deletion'],
      confirmDelete: ['确认删除远端接口', 'Confirm remote deletion'],
      confirmIgnore: ['确认忽略', 'Confirm ignore'],
      confirmUnignore: ['确认解除忽略', 'Confirm restore'],
      ignoreHint: ['仅在本地忽略当前版本，不会删除或更新 Apifox 接口。', 'Ignore this version locally. Apifox endpoints will not be deleted or updated.'],
      restoreHint: ['恢复到待处理列表，不自动上传。', 'Restore to the pending list without uploading.'],
      deletionRisk: ['将删除下列 Apifox 远端接口，可能无法恢复。请核对项目、分支和远端 ID。', 'These Apifox endpoints will be deleted and may not be recoverable. Check the project, branch and remote IDs.'],
      deleteUnavailable: ['无法确认远端接口，请前往 Apifox 手动核对。', 'Cannot verify the remote endpoint. Check it manually in Apifox.'],
      remoteId: ['远端 ID', 'Remote ID'],
      deleted: ['已删除', 'Deleted'],
      remaining: ['未确认删除', 'Deletion not confirmed'],
      processed: ['操作已提交。', 'Submitted.'],
      changeFailed: ['操作未完成，请检查变更清单后重试。', 'Action incomplete. Review changes and try again.'],
      removedField: ['移除', 'Removed'],
      writeRisk: ['操作结果不明，请先核对再重试。', 'Outcome unknown. Verify before retrying.'],
      checking: ['正在检查基准…', 'Checking baseline…'],
      discovering: ['正在识别 PHP 项目…', 'Finding PHP projects…'],
      select: ['选择本地项目目录', 'Choose a local project folder'],
      changeRoot: ['更换本地目录', 'Change local folder'],
      discoveryLimit: ['项目目录过多，无法完整识别。请缩小工作区范围。', 'Too many folders to check. Narrow the workspace scope.'],
      baselineLimit: ['基准超过存储上限，请缩小扫描范围。', 'Baseline exceeds storage limits. Narrow the scan scope.'],
      noEndpoints: ['未发现可确认的接口，请检查路由和扫描范围。', 'No confirmed endpoints found. Check routes and scan scope.'],
      projectChanged: ['项目目录或分支已变化，请重新检查。', 'The project folder or branch changed. Check again.'],
      queued: ['扫描排队中', 'Scan queued'],
      waiting: ['等待监听', 'Waiting to watch'],
      paused: ['监听已暂停', 'Watching paused'],
      pauseWatch: ['暂停监听', 'Pause watching'],
      resumeWatch: ['继续监听', 'Resume watching'],
      pauseHint: ['仅暂停本会话的监听，已开始的上传会继续。', 'Only this session’s watcher is paused. Uploads in progress continue.'],
      initializing: ['正在建立基准…', 'Creating baseline…'],
      ready: ['本地就绪', 'Ready locally'],
      watching: ['监听中', 'Watching'],
      needsAttention: ['需要处理', 'Needs attention'],
      endpoints: ['接口总数', 'Endpoints'],
      unpublished: ['未发布', 'Unpublished'],
      synced: ['已同步', 'Synced'],
      pending: ['待处理', 'Pending'],
      changed: ['日常变更', 'Changes'],
      ignored: ['已忽略', 'Ignored'],
      failedCount: ['失败或待核实', 'Failed or unconfirmed'],
      pendingCheck: ['上传结果待核实', 'Upload unconfirmed'],
      verifyRemote: ['核对 Apifox', 'Check Apifox'],
      uploadFailures: ['上传失败', 'Upload failures'],
      preview: ['首次发布预览', 'First publish preview'],
      retryPlan: ['预览上传重试', 'Preview failed uploads'],
      checkDeletions: ['去「需处理」逐项核对远端结果', 'Review remote results in Needs attention'],
      confirm: ['确认上传', 'Confirm upload'],
      dismiss: ['放弃预览', 'Dismiss preview'],
      cancel: ['取消上传', 'Cancel upload'],
      cancelling: ['正在取消上传…', 'Cancelling upload…'],
      destination: ['目标项目', 'Destination project'],
      branch: ['Git 分支', 'Git branch'],
      branchId: ['Apifox 分支 ID', 'Apifox branch ID'],
      moduleId: ['模块 ID', 'Module ID'],
      targetEndpointFolderId: ['接口目录 ID', 'Endpoint folder ID'],
      targetSchemaFolderId: ['模型目录 ID', 'Schema folder ID'],
      defaultValue: ['默认', 'Default'],
      root: ['本地目录', 'Local folder'],
      overwriteBehavior: ['写入方式', 'Write mode'],
      AUTO_MERGE: ['自动合并', 'Automatic merge'],
      OVERWRITE_EXISTING: ['覆盖已有内容', 'Overwrite existing content'],
      excluded: ['本次不上传', 'Excluded from upload'],
      uncertain: ['待确认', 'Uncertain'],
      uploadTotal: ['本次上传', 'Endpoints to upload'],
      partialCount: ['其中 {count} 个方法未能完整解析。', 'Operations with incomplete source data: {count}.'],
      partialExcluded: ['未能核对远端，已跳过 {count} 个解析不完整的接口。', 'Could not verify Apifox data. Endpoints skipped due to incomplete parsing: {count}.'],
      partialPolicy: ['解析不完整的部分以远端为准，无法核实时不覆盖。若远端没有此接口，保留已识别的请求字段，未完整识别的响应不写入返回体。',
        'Sync keeps the Apifox version of incomplete sections and blocks unverified overwrites. New endpoints include recognized request fields and omit the body of any incomplete response.'],
      chooseMethods: ['同一路径只上传一种方法', 'Upload one method per path'],
      oneMethodHint: ['Apifox 中同一路径已有任一方法，就算已发布。', 'A path counts as published if any method already exists in Apifox.'],
      previewInterrupted: ['重新预览失败，已保留方法选择。请检查连接后重试。', 'Preview failed. Your method selections are saved. Check your connection and retry.'],
      previewMethods: ['重新预览', 'Refresh preview'],
      methodsChanged: ['方法已更改，请重新预览并核对目录。', 'Methods changed. Refresh the preview to check folders.'],
      remoteInventory: ['正在核对 Apifox 接口和目录…', 'Checking Apifox endpoints and folders…'],
      uploadFolders: ['接口目录', 'Endpoint folders'],
      folderCount: ['{count} 个方法', 'Operations: {count}'],
      keptFolders: ['保留原目录', 'Keep existing folders'],
      fixedFolderHint: ['指定目录仅用于新接口，已有接口保留原目录。', 'The folder ID applies only to new endpoints. Existing endpoints stay in their folders.'],
      unmatchedFolders: ['未匹配到目录', 'No matching folder'],
      folderExisting: ['保留原目录', 'Keep original folder'], folderSibling: ['同路径的其他方法', 'Other methods on this path'],
      folderController: ['同一控制器', 'Same controller'],
      sharedPrefix: ['自动学习的最长一致路径前缀', 'Longest consistent prefix learned from existing paths'],
      folderHierarchy: ['URL 目录层级', 'URL folder hierarchy'], folderMapping: ['已保存的路径映射', 'Saved path mapping'],
      folderConflict: ['目录依据冲突', 'Conflicting folder matches'],
      folderConflictHint: ['其中 {count} 个方法的目录依据冲突，未自动归类。',
        'Conflicting matches prevented automatic folder assignment. Affected operations: {count}.'],
      folderPrevious: ['上次同步目录', 'Previous sync folder'],
      folderManual: ['手动选择', 'Manual selection'],
      editorTitle: ['新接口目录', 'Folders for new endpoints'],
      editorSearch: ['搜索方法、接口路径或当前目录', 'Search methods, endpoints or current folders'],
      chooseFolder: ['选择目录', 'Choose folder'],
      chooseGroup: ['更改整组（全部 {count} 项）', 'Change entire group (all {count})'],
      folderGroupHint: ['整组更改包含其他页和搜索隐藏的项。', 'Group changes include other pages and hidden results.'],
      selectPath: ['搜索完整目录路径', 'Search full folder paths'],
      apifoxRoot: ['Apifox 根目录', 'Apifox root folder'],
      confirmEditorRoot: ['本次允许将这 {count} 个方法放入 Apifox 根目录', 'Use the Apifox root folder for all {count} listed operations this time'],
      rememberPrefix: ['记住前缀 {prefix}', 'Remember prefix {prefix}'],
      replacePrefix: ['将替换原规则：{path}', 'Will replace the rule pointing to {path}'],
      rememberHint: ['全部上传成功后，规则保存在本机，仅用于当前 Apifox 项目、分支和模块下以后同前缀的新接口。',
        'Rules are saved locally only if all uploads succeed. They apply to future endpoints with that prefix in this Apifox project, branch and module.'],
      rememberedCleared: ['目标目录已变化，已取消 {count} 项记忆，请重新核对前缀：', 'Folder changed. Review prefixes for the {count} unchecked rules:'],
      originalGroup: ['原分组：{name}', 'Original group: {name}'],
      showRootItems: ['只看根目录项（{count}）', 'Show root items only ({count})'],
      showEditorItems: ['查看全部新接口', 'Show all new endpoints'],
      rootScope: ['当前页显示根目录项 {shown} / {total}，勾选将授权全部 {total} 项（含其他页和隐藏项）。',
        'Root items on this page: {shown} / {total}. Approval covers all {total}, including hidden items and other pages.'],
      prefixConflict: ['同一前缀不能记住两个目录：{prefix}。请统一目录或取消一项记忆。',
        'Choose a single folder to remember for {prefix} or uncheck one of the rules.'],
      folderInvalid: ['目录选择无效，请重新核对目录和前缀规则。', 'Invalid selection. Check the folders and prefix rules.'],
      mappingWarning: ['已上传，但未保存目录规则。下次同步请重新选择，无需重传。',
        'Upload succeeded, but the folder rules were not saved. Choose them again next time. Do not re-upload.'],
      applyFolders: ['应用并重新预览', 'Apply and refresh preview'],
      undoFolders: ['撤销目录修改', 'Discard folder edits'],
      folderInterrupted: ['重新预览失败，已保留目录修改，请重试。', 'Preview failed. Your folder edits are kept. Please try again.'],
      folderMethodSearch: ['搜索目录中的方法或路径', 'Search methods or paths in this folder'],
      rootFilter: ['匹配 {shown} / {total}。勾选将授权全部 {total} 项。', 'Matches: {shown} / {total}. Approval covers all {total} operations.'],
      rootAlternative: ['不使用根目录？可返回工作台另选接口，或通过同步工具的 folderId 指定目录。',
        'To avoid root, select other endpoints in the workbench or specify folderId in the sync tool.'],
      confirmUntil: ['确认有效期至', 'Confirm before'],
      unmatchedSearch: ['搜索未匹配的方法或路径', 'Search unmatched methods or paths'],
      rootUnchecked: ['未能核对 Apifox 远端目录。下列未匹配的接口可能已存在，请先在 Apifox 核对。',
        'Could not verify remote folders. Unmatched endpoints may already exist. Check them in Apifox first.'],
      confirmRoot: ['本次允许将这 {count} 个未匹配的方法放入 Apifox 根目录',
        'Use the Apifox root folder for all {count} unmatched operations this time'],
      rootRequired: ['未确认使用根目录，本次未上传。请重新预览并核对未匹配的接口。',
        'Root folder not confirmed. Nothing was uploaded. Preview again and review the unmatched endpoints.'],
      syncPrepare: ['正在准备上传', 'Preparing upload'],
      syncWait: ['等待 Apifox 回执', 'Waiting for Apifox'],
      syncSave: ['正在保存同步结果', 'Saving results'],
      checkingFolders: ['正在核对 Apifox 目录', 'Checking Apifox folders'],
      folderCheckSummary: ['上传后目录核对 · 一致 {matched} · 不一致 {mismatch} · 待核对 {pending}',
        'Post-upload folder check · Matched {matched} · Mismatched {mismatch} · Pending {pending}'],
      latestFolderCheck: ['最近目录核对 · 一致 {matched} · 不一致 {mismatch} · 待核对 {pending}',
        'Latest folder check · Matched {matched} · Mismatched {mismatch} · Pending {pending}'],
      folderNext: ['已成功的接口无需重传。可到「同步历史」查看详情或重新核对目录。',
        'Do not resend successful uploads. Open Sync history for details or to recheck folders.'],
      syncFinish: ['正在汇总结果', 'Finalizing results'],
      syncBatch: ['批次 {count}', 'Batch {count}'],
      syncSize: ['本批 {count} 个接口', '{count} in this batch'],
      syncOther: ['请在发起上传的客户端和会话中取消。', 'Cancel this upload in the original app instance and session.'],
      syncDone: ['已处理 {count}', 'Processed {count}'],
      syncLeft: ['剩余 {count}', '{count} remaining'],
      running: ['正在上传', 'Uploading'],
      completed: ['上传完成', 'Upload complete'],
      partial: ['部分上传成功', 'Partially uploaded'],
      cancelled: ['上传已取消', 'Upload cancelled'],
      interrupted: ['上传已中断', 'Upload interrupted'],
      uploadFailed: ['上传失败，请核对目标和网络连接。', 'Upload failed. Check the destination and connection.'],
      succeeded: ['本次已确认', 'Confirmed in this upload'],
      risk: ['已发送的请求可能已在 Apifox 生效，重试前请先核对。', 'Sent requests may have taken effect in Apifox. Check before retrying.'],
      planChanged: ['预览已失效，请重新预览并核对目标。', 'Preview expired. Preview again and check the destination.'],
      syncBusy: ['已有上传在进行，请稍后再试。', 'Another upload is running. Try again later.'],
      notReady: ['请等本地基准就绪后再试。', 'Wait for the local baseline to be ready.'],
      sourceIncomplete: ['未能完整读取源码，请检查扫描范围和权限。', 'Incomplete source scan. Check scope and permissions.'],
      configMissing: ['请在设置中检查 Apifox 连接和上传配置。', 'Check the Apifox connection and upload settings.'],
      nothing: ['没有符合本次上传条件的接口。', 'No eligible endpoints for this upload.'],
      storageError: ['本地上传记录读写失败，请检查权限和磁盘空间。', 'Cannot access upload records. Check permissions and disk space.'],
      uploadTimeout: ['上传请求超时。', 'Upload request timed out.'],
      responseError: ['未收到 Apifox 的有效确认。', 'No valid confirmation from Apifox.'],
      preserveFailed: ['无法安全保留远端内容，本次未上传。请检查 Apifox 导出权限和接口定义后重试。',
        'Nothing was uploaded because the remote content could not be preserved. Check Apifox export permissions and endpoint definitions, then retry.'],
      invalidSpec: ['文档格式校验失败，请检查接口定义。', 'Document validation failed. Check the endpoint definitions.'],
      cancelRisk: ['取消不会撤回已发请求。', 'Cancelling cannot undo sent requests.'],
      lastCheck: ['上次检测', 'Last checked'],
      justChecked: ['刚刚检查', 'Checked just now'],
      checkNow: ['立即检查', 'Check now'],
      checkingNow: ['检查中…', 'Checking…'],
      detecting: ['正在检测改动…', 'Checking for changes…'],
      checkQueued: ['已加入检查队列', 'Check queued'],
      checkWaiting: ['等待执行', 'Waiting to start'],
      checkScanning: ['正在扫描本地源码', 'Scanning local source files'],
      checkExporting: ['正在读取 Apifox 文档', 'Reading Apifox docs'],
      checkComparing: ['正在比对接口定义', 'Comparing endpoint definitions'],
      checkApplying: ['正在更新检查结果', 'Updating check results'],
      checkDone: ['Apifox 核对完成', 'Apifox checked'], checkRecovered: ['本次新确认', 'Newly confirmed'],
      checkPending: ['上传结果待核实', 'Unconfirmed uploads'], checkStopped: ['未完成核对', 'Check incomplete'],
      checkContracts: ['远端契约待核对', 'Unverified contracts'],
      checkConfig: ['请检查项目绑定和 API 密钥。', 'Check the selected project and API key.'],
      checkAccess: ['Apifox 拒绝导出，请检查密钥和项目权限。', 'Export denied. Check the API key and project permissions.'],
      checkLimit: ['Apifox 请求过于频繁，请稍后核对。', 'Rate limited. Check again later.'],
      checkNetwork: ['无法连接 Apifox，请检查网络。', 'Cannot reach Apifox. Check your connection.'],
      checkService: ['Apifox 导出请求失败，请检查目标项目或稍后重试。', 'Export failed. Check the target project or try later.'],
      checkTimeout: ['读取 Apifox 超过 30 秒，请稍后核对。', 'Apifox export timed out after 30 seconds.'],
      checkExport: ['导出文档不完整、格式不支持或超过 32 MiB。', 'Incomplete, unsupported or oversized export (32 MiB limit).'],
      checkNotReady: ['本地记录暂不可用或正在上传，请稍后核对。', 'Records unavailable or upload in progress. Try later.'],
      checkSave: ['已读取 Apifox，但本地未能完成比对或保存。', 'Export received, but comparison or saving failed.'],
      checkChanged: ['核对期间项目或记录已变化，请重新扫描。', 'Project or records changed. Rescan.'],
      checkUnavailable: ['无法读取 Apifox，请检查配置后重试。', 'Cannot read Apifox. Check settings and retry.'],
      checkSource: ['本地扫描不完整，未确认任何上传。', 'Local scan incomplete. No uploads confirmed.'],
      checkScope: ['扫描范围与上传时不同，请检查目录及扫描设置。', 'Scan scope changed. Check the directory and scan settings.'],
      scanLimit: ['等待其他项目检查完成', 'Waiting for other projects to finish'],
      waitingDirectory: ['正在等待可用的目录监听名额', 'Waiting for an available folder watcher'],
      checkFailed: ['检查失败，请重试。', 'Check failed. Try again.'],
      outdated: ['上次结果可能已过期', 'Previous results may be out of date'],
      retry: ['重试', 'Retry'],
      reread: ['重新读取状态', 'Reload status'],
      working: ['正在处理…', 'Working…'],
      unavailableStatus: ['暂时无法读取本地状态。', 'Local status unavailable.'],
      noProject: ['未找到受支持的 PHP 项目，请检查会话工作目录。', 'No supported PHP project found. Check the session folder.'],
      incomplete: ['部分源码无法读取或解析，未建立新基准。', 'Some source files could not be read or parsed. No new baseline was created.'],
      corrupt: ['本地基线记录无效，已保留原记录。请检查后重试。', 'Invalid local baseline. Check the preserved record before retrying.'],
      reset: ['本地基准已重置，点击重试可重新建立。', 'Local baseline reset. Retry to rebuild it.'],
      watchFailed: ['监听未能启动，请检查目录后重试。', 'Could not start watching. Check the folder and retry.'],
      degraded: ['部分目录无法监听，请检查目录权限或文件数量。', 'Some folders cannot be watched. Check permissions and file limits.'],
      watchDisabled: ['请在设置中开启文件监听。', 'Enable file watching in settings.'],
      stopped: ['监听已停止。', 'Watching stopped.'],
      failed: ['本地准备失败，请重试。', 'Local setup failed. Try again.'],
      rootMissing: ['项目目录已失效，请检查后重试。', 'Project folder unavailable. Check the folder and retry.'],
      disabled: ['Apifox 文档已停用。', 'Apifox Docs is disabled.'],
      loading: ['正在读取目录绑定…', 'Loading folder binding…'],
      refreshing: ['正在刷新项目…', 'Refreshing projects…'],
      saving: ['正在更新项目…', 'Updating project…'],
      saved: ['已保存目录默认项目。', 'Folder default saved.'],
      removed: ['已解除目录绑定。', 'Folder binding removed.'],
      switched: ['已切换本次会话的项目。', 'Project changed for this session.'],
      restored: ['已恢复使用目录默认绑定。', 'Folder default restored.'],
      temporary: ['临时项目 · 仅本次会话', 'Temporary project · This session only'],
      unbound: ['尚未绑定项目', 'No project linked'],
      unavailable: ['当前项目已不可用。请刷新项目或更换目标。', 'Current project unavailable. Refresh the list or change the destination.'],
      bind: ['绑定到 Apifox 项目', 'Link to an Apifox project'],
      change: ['更换此目录的项目', 'Change folder default'],
      switchProject: ['仅本次会话切换项目', 'Switch for this session only'],
      restore: ['恢复使用目录默认绑定', 'Restore folder default'],
      remove: ['解除目录绑定', 'Remove folder binding'],
      folderHint: ['使用此目录的会话会沿用该项目。', 'Sessions in this folder use this project by default.'],
      temporaryHint: ['仅影响本次会话，目录默认项目保持不变。', 'Only this session changes. The folder default stays the same.'],
      cancelHint: ['切换后，原项目未完成的上传将取消。', 'Pending uploads to the previous project will be cancelled.'],
      removeHint: ['使用此默认项目的会话将解除绑定，未完成的上传将取消。', 'Sessions using this default will be unlinked. Pending uploads will be cancelled.'],
      confirmBind: ['确认绑定目录', 'Link folder'],
      confirmChange: ['确认更换默认项目', 'Confirm default change'],
      confirmSwitch: ['确认临时切换', 'Confirm temporary switch'],
      confirmRemove: ['确认解除目录绑定', 'Confirm removal'],
      confirmRestore: ['确认恢复默认项目', 'Confirm restore'],
      afterRestore: ['恢复后使用', 'After restoring'],
      fromProject: ['当前项目', 'Current project'],
      back: ['取消', 'Cancel'],
      search: ['搜索项目', 'Search projects'],
      suggestedProjects: ['推荐项目', 'Suggested projects'],
      similarProjects: ['有多个相似项目，请确认团队和项目 ID。', 'Similar projects found. Check the team and project ID.'],
      syncHistory: ['同步历史', 'Sync history'],
      folderMappings: ['目录映射', 'Folder mappings'],
      matchingProject: ['正在匹配项目，可直接手动选择…', 'Matching projects. You can also choose manually…'],
      matchFailed: ['暂时无法推荐，请手动选择项目。', 'Recommendations unavailable. Choose a project manually.'],
      matchHistory: ['上次使用', 'Previously used'],
      matchGit: ['Git 仓库名匹配', 'Git repository name matches'],
      matchComposer: ['Composer 包名匹配', 'Composer package name matches'],
      matchDirectory: ['目录名匹配', 'Folder name matches'],
      matchDescription: ['项目描述相似', 'Similar description'],
      matchFramework: ['框架匹配', 'Framework matches'],
      project: ['选择项目', 'Choose a project'],
      choose: ['请选择', 'Select a project'],
      empty: ['没有可访问的项目。', 'No accessible projects.'],
      noMatch: ['没有匹配的项目。', 'No matching projects.'],
      refresh: ['刷新项目', 'Refresh projects'],
      damaged: ['目录绑定记录已损坏或版本不受支持。原记录已保留，请检查本地数据库后刷新。', 'Folder binding damaged or unsupported. The record was preserved. Check the local database and refresh.'],
      invalidRoot: ['项目目录不可用或已移出工作区，请刷新后重新选择。', 'Folder unavailable or outside the workspace. Refresh and choose again.'],
      bindingStorage: ['无法读写目录绑定，请检查本地文件权限和磁盘空间。', 'Cannot access the folder binding. Check permissions and disk space.'],
      tokenMissing: ['请先在 Apifox 文档设置里连接 Apifox。', 'Connect Apifox in the Apifox Docs settings first.'],
      authFailed: ['Apifox 拒绝了当前凭据。请在 Apifox 文档设置检查连接。', 'Apifox rejected the saved credential. Check the connection in the Apifox Docs settings.'],
      inaccessible: ['此项目已不可用。请刷新后重新选择。', 'This project is unavailable. Refresh the list and choose again.'],
      conflict: ['绑定已在别处更改。请核对目录和当前项目后再确认。', 'Binding changed elsewhere. Check the folder and current project before confirming.'],
      forbidden: ['当前连接无权访问此会话的 Apifox 项目。', 'This connection cannot access the session’s Apifox project.'],
      error: ['未能完成操作。请刷新项目后重试。', 'The action could not be completed. Refresh the projects and try again.'],
      hostFailure: ['无法与 DSH 的 Apifox 插件通信。请重新加载插件后刷新。', 'Cannot reach the Apifox plugin in DSH. Reload the plugin and refresh.'],
      openFailure: ['右栏未就绪或会话已切换，请回到原会话重试。', 'The sidebar is not ready or the session changed. Retry in the original session.'],
      rateLimited: ['Apifox 请求过于频繁，请稍后刷新。', 'Apifox rate limit reached. Retry later.'],
      serviceError: ['Apifox 服务暂时异常，请稍后刷新。', 'Apifox service unavailable. Retry later.'],
      invalidResponse: ['Apifox 返回的项目列表格式异常。', 'Unexpected project list from Apifox.'],
      network: ['DSH 无法连接 Apifox，请检查网络代理。', 'Check the DSH network proxy.'],
      timeout: ['获取项目超时，请稍后刷新。', 'Project request timed out.'],
    };
    const dictionaries = Object.fromEntries(['zh', 'en'].map((language, index) => [language,
      Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]])),
    ]));
    const errors = new Map([
      ['TOKEN_MISSING', 'tokenMissing'],
      ['RATE_LIMITED', 'rateLimited'],
      ['SERVICE_ERROR', 'serviceError'],
      ['INVALID_RESPONSE', 'invalidResponse'],
      ['NETWORK', 'network'],
      ['TIMEOUT', 'timeout'],
      ['AUTH_FAILED', 'authFailed'],
      ['PROJECT_NOT_AVAILABLE', 'inaccessible'],
      ['BINDING_CHANGED', 'conflict'],
      ['BINDING_CORRUPT', 'damaged'],
      ['ROOT_REQUIRED', 'select'],
      ['PROJECT_ROOT_INVALID', 'invalidRoot'],
      ['NO_PROJECT', 'noProject'],
      ['DISCOVERY_LIMIT', 'discoveryLimit'],
      ['STORAGE_ERROR', 'bindingStorage'],
      ['FORBIDDEN', 'forbidden'],
      ['ACCESS_DENIED', 'forbidden'],
    ]);
    const css = `
      .apifox-session-picker { min-width:0; white-space:normal; text-align:start; }
      .apifox-session-picker.apx-host { box-sizing:border-box; height:100%; min-height:0; overflow:auto; display:flex; flex-direction:column; gap:12px; padding:12px 16px; }
      .apifox-session-picker.apx-host > .apx-stage { flex:1; min-height:240px; overflow:auto; }
      .apifox-session-picker.aps-picker, .apifox-session-picker .aps-status, .apifox-session-picker .aps-dialog, .apifox-session-picker .aps-bar { font-size:13px; line-height:1.5; color:var(--dsw-alias-label-primary); overflow-wrap:anywhere; }
      .apifox-session-picker.aps-picker { display:grid; gap:8px; padding:4px 0; }
      .apifox-session-picker .aps-stack { min-width:0; display:grid; gap:8px; align-content:start; }
      .apifox-session-picker .aps-line { display:flex; min-width:0; align-items:center; gap:8px; }
      .apifox-session-picker .aps-split { justify-content:space-between; flex-wrap:wrap; }
      .apifox-session-picker .aps-muted { color:var(--apx-muted); font-size:12px; font-weight:400; }
      .apifox-session-picker .aps-text { min-width:0; margin:0; }
      .apifox-session-picker .aps-title { font-size:15px; font-weight:600; line-height:1.4; }
      .apifox-session-picker .aps-tag { display:inline-flex; align-items:center; gap:4px; padding:2px 8px; border-radius:8px; font-size:12px; font-variant-numeric:tabular-nums; color:var(--apx-accent); background:var(--apx-soft); }
      .apifox-session-picker .aps-state { display:flex; align-items:center; gap:4px; flex-wrap:wrap; font-size:12px; color:var(--apx-muted); }
      .apifox-session-picker .aps-state > strong { display:inline-flex; align-items:center; gap:4px; font-weight:500; }
      .apifox-session-picker .aps-good { color:var(--apx-good); }
      .apifox-session-picker .aps-note { margin:0; font-size:12px; overflow-wrap:anywhere; padding:8px 12px; background:var(--apx-subtle); border-radius:8px; }
      .apifox-session-picker .aps-warn { color:var(--apx-warn); background:color-mix(in srgb,var(--apx-warn) 8%,transparent); }
      .apifox-session-picker .aps-error { color:var(--apx-danger); background:color-mix(in srgb,var(--apx-danger) 8%,transparent); }
      .apifox-session-picker .aps-progress { width:100%; height:5px; accent-color:var(--apx-accent); }
      .apifox-session-picker .aps-project { display:grid; gap:4px; min-width:0; }
      .apifox-session-picker .aps-root { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .apifox-session-picker .aps-chip { display:grid; place-items:center; width:32px; height:32px; flex:none; background:var(--apx-soft); color:var(--apx-accent); border-radius:8px; }
      .apifox-session-picker .aps-caption { display:flex; align-items:center; gap:4px; color:var(--apx-muted); font-size:12px; min-width:0; }
      .apifox-session-picker .aps-summary { display:grid; gap:4px; }
      .apifox-session-picker .aps-shortcuts { flex-wrap:wrap; justify-content:space-between; gap:0 4px; }
      .apifox-session-picker .aps-shortcuts .aps-link { padding-inline:2px; font-variant-numeric:tabular-nums; }
      .apifox-session-picker .aps-job { padding:12px; border-radius:12px; background:var(--apx-subtle); }
      .apifox-session-picker .aps-sync { container:aps-sync / inline-size; box-sizing:border-box; flex:1 1 100%; min-width:0; max-width:100%; font-variant-numeric:tabular-nums; }
      .aps-sync[data-active=true] { padding:10px 13px; border:1px solid color-mix(in srgb,var(--apx-accent) 24%,var(--apx-border)); border-radius:12px; background:linear-gradient(115deg,var(--apx-soft),var(--apx-subtle)); }
      .aps-sync .aps-sync-row { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px; font-size:12px; color:var(--apx-muted); }
      .aps-sync .aps-sync-title { display:inline-flex; align-items:center; gap:7px; color:var(--apx-ink); font-size:13px; font-weight:600; }
      .aps-sync .aps-sync-title::before { content:''; flex:none; width:12px; height:12px; border:2px solid var(--apx-border); border-top-color:var(--apx-accent); border-right-color:var(--apx-accent); border-radius:50%; animation:aps-sync-spin 1s linear infinite; }
      .aps-sync .aps-sync-percent { margin-inline-start:auto; color:var(--apx-accent); font-weight:650; font-size:18px; line-height:1.3; letter-spacing:-.02em; }
      .aps-sync .aps-sync-track { position:relative; overflow:hidden; height:7px; margin-block:8px; background:color-mix(in srgb,var(--apx-ink) 10%,transparent); border-radius:9px; }
      .aps-sync .aps-sync-fill { height:100%; border-radius:inherit; background:linear-gradient(90deg,color-mix(in srgb,var(--apx-accent) 70%,var(--apx-good)),var(--apx-accent)); transition:width 560ms cubic-bezier(.2,.75,.25,1); }
      .aps-sync[data-active=true] .aps-sync-track::after { content:''; position:absolute; inset:0 auto 0 0; width:36%; background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--apx-accent) 32%,transparent),transparent); animation:aps-sync-glide 1.9s ease-in-out infinite; }
      .aps-sync .aps-sync-count { color:var(--apx-ink); font-weight:550; }
      .aps-sync .aps-sync-action { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; margin-inline-start:auto; justify-content:flex-end; }
      .aps-sync .aps-sync-percent[data-start=true] { font-size:14px; color:var(--apx-muted); }
      .aps-sync .aps-sync-meta { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; }
      .aps-sync[data-check] .aps-sync-row { justify-content:space-between; overflow-wrap:anywhere; }
      .aps-sync[data-check] .aps-sync-track { margin-block-end:0; }
      .aps-sync[data-check] .aps-sync-track::after { background:linear-gradient(90deg,transparent,var(--apx-accent),transparent); }
      @container aps-sync (max-width:400px) {
        .aps-sync .aps-sync-meta { order:1; flex-basis:100%; }
        .aps-sync .aps-sync-action { flex-basis:100%; justify-content:space-between; }
      }
      .apifox-session-picker .aps-sync .aps-sync-action button { min-height:26px; padding:2px 9px; font-size:12px; }
      .aps-sync .aps-sync-native { position:absolute; clip-path:inset(50%); width:1px; height:1px; }
      .aps-sync[data-active=false] { flex-basis:auto; padding:0; transition:padding .25s .55s; }
      .aps-sync[data-active=false] .aps-sync-track { height:0; margin-block:0; transition:height .22s .6s,margin .22s .6s; }
      .aps-sync[data-active=false] .aps-sync-fill { background:var(--apx-good); }
      .aps-sync .aps-sync-receipt { margin:0; display:flex; align-items:center; gap:5px; font-size:12px; color:var(--apx-good); }
      @keyframes aps-sync-spin { to { transform:rotate(1turn); } }
      @keyframes aps-sync-glide { from { transform:translateX(-100%); } to { transform:translateX(280%); } }
      @media (prefers-reduced-motion:reduce) {
        .aps-sync .aps-sync-title::before,.aps-sync[data-active=true] .aps-sync-track::after { animation:none; }
        .aps-sync[data-check] .aps-sync-track::after { width:100%; opacity:.55; }
        .aps-sync[data-active=false],.aps-sync .aps-sync-fill,.aps-sync[data-active=false] .aps-sync-track { transition:none; }
      }
      .apifox-session-picker .aps-actions { display:grid; min-width:0; gap:4px; }
      .apifox-session-picker .aps-actions + .aps-actions, .apifox-session-picker .aps-actions > .aps-actions { border-top:1px solid var(--apx-border); padding-top:4px; }
      .apifox-session-picker .aps-more { min-width:0; border-top:1px solid var(--apx-border); padding-top:4px; }
      .apifox-session-picker .aps-toggle { display:flex; gap:8px; align-items:center; min-height:32px; list-style:none; cursor:pointer; border-radius:8px; }
      .apifox-session-picker .aps-toggle::-webkit-details-marker { display:none; }
      .apifox-session-picker .aps-toggle:hover { color:var(--apx-accent); }
      .apifox-session-picker .aps-chevron { margin-inline-start:auto; display:inline-flex; }
      .apifox-session-picker details[open] > .aps-toggle > .aps-chevron { transform:rotate(180deg); }
      .apifox-session-picker :is(.aps-btn,.aps-input) { color:inherit; box-sizing:border-box; min-width:0; max-width:100%; min-height:34px; border:1px solid var(--dsw-alias-border-l2,var(--apx-border)); background:var(--apx-surface); border-radius:8px; font:inherit; padding:6px 12px; }
      .apifox-session-picker .aps-input { width:100%; }
      .apifox-session-picker .aps-btn.aps-tree-path { justify-content:flex-start; text-align:start; }
      .apifox-session-picker .aps-btn.aps-tree-path[aria-pressed=true] { background:var(--apx-soft); color:var(--apx-accent); font-weight:600; }
      .apifox-session-picker .aps-btn { display:inline-flex; align-items:center; justify-content:center; gap:8px; text-align:center; cursor:pointer; white-space:normal; overflow-wrap:anywhere; }
      .apifox-session-picker :is(.aps-btn,.aps-input):disabled { cursor:default; opacity:.55; }
      .apifox-session-picker :is(.aps-input,.aps-btn,.aps-toggle):focus-visible { outline:2px solid var(--apx-accent); outline-offset:-2px; }
      .apifox-session-picker .aps-plain, .apifox-session-picker .aps-actions > .aps-btn { border-color:transparent; background:transparent; padding:4px 8px; }
      .apifox-session-picker .aps-actions > .aps-btn { justify-content:flex-start; text-align:start; }
      .apifox-session-picker .aps-icon { width:32px; min-height:32px; padding:0; flex:none; }
      .apifox-session-picker .aps-link { color:var(--apx-accent); font-size:12px; }
      .apifox-session-picker .aps-danger { color:var(--apx-danger); }
      .apifox-session-picker .aps-btn:enabled:hover { background:var(--apx-soft); }
      .apifox-session-picker .aps-btn.aps-main { font-weight:600; min-height:36px; border-color:transparent; background:var(--dsw-alias-button-primary-fill,var(--apx-ink)); color:var(--dsw-alias-label-primary-foreground,var(--apx-surface)); }
      .apifox-session-picker .aps-btn.aps-main:enabled:hover { background:color-mix(in srgb,var(--dsw-alias-button-primary-fill,var(--apx-ink)) 90%,var(--dsw-alias-label-primary)); }
      .apifox-session-picker .aps-btn.aps-main:focus-visible { outline-color:var(--dsw-alias-label-primary-foreground,var(--apx-surface)); outline-offset:-4px; }
      .apifox-session-picker .aps-btn.aps-danger:enabled:hover { background:color-mix(in srgb,var(--apx-danger) 10%,transparent); }
      .apifox-session-picker .aps-bar { padding-bottom:8px; border-bottom:1px solid var(--apx-border); }
      .apifox-session-picker .aps-dialog { box-sizing:border-box; width:min(520px,94vw); max-width:94vw; max-height:90dvh; margin:auto; padding:0; border-radius:12px; border:1px solid var(--apx-border); background:var(--apx-surface); overflow:auto; text-align:start; }
      .apifox-session-picker .aps-dialog.aps-wide { width:min(680px,94vw); }
      .apifox-session-picker .aps-dialog.aps-settings { width:min(920px,94vw); }
      .apifox-session-picker .aps-settings .aps-body > * { width:100%; }
      .apifox-session-picker .aps-dialog[open] { display:flex; flex-direction:column; }
      .apifox-session-picker .aps-dialog::backdrop { background:color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent); }
      .apifox-session-picker .aps-head, .apifox-session-picker .aps-foot { padding:12px 20px; flex:none; }
      .apifox-session-picker .aps-head { border-bottom:1px solid var(--apx-border); }
      .apifox-session-picker .aps-foot { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; border-top:1px solid var(--apx-border); }
      .apifox-session-picker .aps-body { min-width:0; min-height:64px; overflow:auto; overscroll-behavior:contain; padding:16px 20px; display:flex; flex-direction:column; gap:16px; }
      .apifox-session-picker .aps-body > * { flex-shrink:0; }
      .apifox-session-picker .aps-search { display:flex; align-items:center; position:relative; flex:1 1 220px; color:var(--apx-muted); min-width:0; }
      .apifox-session-picker .aps-search > svg { position:absolute; inset-inline-start:12px; pointer-events:none; }
      .apifox-session-picker .aps-search > input { padding-inline-start:36px; color:var(--dsw-alias-label-primary); }
      .apifox-session-picker .aps-match { justify-content:space-between; text-align:start; padding:8px 12px; }
      .apifox-session-picker .aps-match[aria-pressed=true] { background:var(--apx-soft); border-color:var(--apx-accent); }
      .apifox-session-picker .aps-match > span { display:grid; gap:2px; }
      .apifox-session-picker .aps-list { max-height:32vh; overflow:auto; min-width:0; }
      .apifox-session-picker .aps-stats { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); gap:8px 12px; align-items:baseline; margin:0; }
      .apifox-session-picker .aps-stats dt { color:var(--apx-muted); font-size:12px; }
      .apifox-session-picker .aps-stats dd { text-align:end; font-variant-numeric:tabular-nums; margin:0; }
      .apifox-session-picker .aps-data { padding:12px; background:var(--apx-subtle); border-radius:8px; }
      .apifox-session-picker .aps-data > .aps-stats:first-child > dd:first-of-type { font-weight:600; }
      .apifox-session-picker .aps-method { display:grid; align-items:center; grid-template-columns:minmax(0,1fr) min(44%,116px); gap:8px; padding:8px 0; border-top:1px solid var(--apx-border); }
      .apifox-session-picker .aps-method code { font:13px/1.5 ui-monospace,Consolas,monospace; white-space:normal; overflow-wrap:anywhere; }
      .apifox-session-picker .aps-method .aps-input { font-size:12px; font-weight:600; }
      .apifox-session-picker .aps-method[data-changed=true] .aps-input { background:var(--apx-soft); border-color:var(--apx-accent); }
      .apx-pager { container:apx-pages / inline-size; min-width:0; font-size:12px; font-variant-numeric:tabular-nums; color:var(--apx-muted); padding-block:6px; }
      .apx-pager :is(.apx-pager-row,.apx-steps,.apx-jump) { display:flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:6px; }
      .apx-pager .apx-steps { gap:3px; color:var(--apx-ink); }
      .apx-pager :is(button,input,select) { box-sizing:border-box; width:auto; min-width:28px; min-height:30px; padding:3px 5px; font:inherit; color:var(--apx-ink); background:var(--apx-surface); border:1px solid var(--apx-border); border-radius:6px; }
      .apx-pager button { display:inline-flex; align-items:center; justify-content:center; border-color:transparent; background:transparent; }
      .apx-pager :is(button,select):enabled { cursor:pointer; }
      .apx-pager button:enabled:hover { background:var(--apx-subtle); border-color:var(--apx-border); }
      .apx-pager :disabled { opacity:.5; cursor:default; }
      .apx-pager button[aria-current=page] { opacity:1; color:var(--apx-accent); background:var(--apx-soft); border-color:currentColor; font-weight:600; }
      .apx-pager input { width:6ch; min-width:44px; text-align:center; }
      .apx-pager :focus-visible { outline:2px solid var(--apx-accent); outline-offset:-2px; }
      .apx-pager .apx-small-gap { display:none; }
      @container apx-pages (width < 540px) { .apx-pager .apx-steps { flex-basis:100%; } }
      @container apx-pages (width < 324px) {
        .apx-pager .apx-steps { gap:2px; }
        .apx-pager .apx-steps button { min-width:24px; padding-inline:2px; }
      }
      @container apx-pages (width < 250px) {
        .apx-pager .apx-steps .apx-neighbor { display:none; }
        .apx-pager .apx-small-gap { display:inline; }
      }
      .apifox-session-picker .aps-foot > .aps-note { flex-basis:100%; }
      @media (max-width:480px), (max-height:500px) {
        .apifox-session-picker .aps-dialog { max-height:96dvh; }
        .apifox-session-picker .aps-head, .apifox-session-picker .aps-foot { padding:8px 12px; }
        .apifox-session-picker .aps-body { padding:12px; gap:12px; }
      }
      @media (forced-colors:active) {
        .apifox-session-picker .aps-btn { border-color:ButtonText; }
        .apifox-session-picker .aps-match[aria-pressed=true], .apifox-session-picker .aps-main { outline:2px solid Highlight; outline-offset:-3px; }
      }
    `;

    const phases = new Set(['unbound', 'discovering', 'select', 'queued', 'initializing', 'ready', 'watching', 'waiting', 'paused', 'error']);
    const watchActions = new Set(['pauseWatch', 'resumeWatch']);
    const preparing = new Set(['discovering', 'queued', 'initializing']);
    const issues = new Map([
      ['NO_PROJECT', 'noProject'], ['INCOMPLETE_SOURCE', 'incomplete'], ['BASELINE_INVALID', 'corrupt'],
      ['WATCH_DISABLED', 'watchDisabled'], ['STOPPED', 'stopped'],
      ['RESET', 'reset'], ['WATCH_START_FAILED', 'watchFailed'], ['WATCH_DEGRADED', 'degraded'],
      ['FAILED', 'failed'], ['ROOT_MISSING', 'rootMissing'], ['DISABLED', 'disabled'],
      ['DISCOVERY_LIMIT', 'discoveryLimit'], ['BASELINE_LIMIT', 'baselineLimit'],
      ['NO_ENDPOINTS', 'noEndpoints'], ['PROJECT_CHANGED', 'projectChanged'],
      ['BINDING_CHANGED', 'conflict'], ['ACCESS_DENIED', 'forbidden'],
      ['CHECK_FAILED', 'checkFailed'],
      ['STORAGE_ERROR', 'storageError'],
    ]);

    const uploadErrors = new Map([
      ...errors, ['PLAN_CHANGED', 'planChanged'], ['SYNC_BUSY', 'syncBusy'], ['NOT_READY', 'notReady'],
      ['ROOT_CONFIRM_REQUIRED', 'rootRequired'], ['INVALID_TARGET', 'folderInvalid'],
      ['SOURCE_INCOMPLETE', 'sourceIncomplete'], ['CONFIG_MISSING', 'configMissing'], ['NO_ENDPOINTS', 'nothing'],
      ['STORAGE_ERROR', 'storageError'], ['TIMEOUT', 'uploadTimeout'], ['INVALID_RESPONSE', 'responseError'],
      ['UNCONFIRMED_BATCH', 'pendingCheck'], ['REMOTE_PRESERVE_FAILED', 'preserveFailed'],
      ['LEDGER_WRITE_FAILED', 'storageError'], ['INVALID_OPENAPI', 'invalidSpec'],
    ]);
    const eligible = (status) => ['watching', 'ready'].includes(status?.phase) && status.job?.phase !== 'running'
      && !status.scan?.outdated && !checking(status.scan) && !['disconnected', 'error', 'loading'].includes(status.statusKey);
    const checkable = (status) => ['watching', 'ready'].includes(status?.phase) && Boolean(status.revision);
    const checking = (scan) => ['dirty', 'queued', 'scanning', 'scanningDirty'].includes(scan?.phase);
    const checkStages = new Map([
      ['queued', 'checkWaiting'], ['scanning', 'checkScanning'], ['exporting', 'checkExporting'],
      ['comparing', 'checkComparing'], ['applying', 'checkApplying'],
    ]);
    const queueReasons = new Map([['remote', 'remoteInventory'], ['scan-limit', 'scanLimit'], ['waiting-directory', 'waitingDirectory']]);

    function lastCheckText(t, time, language) {
      const seconds = Math.floor((Date.now() - time.getTime()) / 1000);
      if (seconds <= 30) return t('justChecked');
      const [unit, size] = seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60]
        : seconds < 86400 ? ['hour', 3600] : ['day', 86400];
      return new Intl.RelativeTimeFormat(language).format(-Math.floor(seconds / size), unit);
    }

    const breakdown = ['unpublished', 'added', 'modified', 'removed', 'failed', 'ignored', 'uncertain'];
    const metricLabels = { total: 'endpoints', removed: 'removedEndpoint', failed: 'failedCount' };

    function diagnosticText(issue, t) {
      const at = issue.line ? `${issue.file}:${issue.line}` : issue.file;
      return [at, t(issue.code), issue.call].filter(Boolean).join(' · ');
    }

    function localWarning(status, t) {
      if (!status?.code) return;
      if (status.code !== 'LOCAL_INCOMPLETE' || !status.diagnostic) return t(status.code);
      return `${t(status.startedAt ? 'localRetained' : 'localNotStarted')} ${diagnosticText(status.diagnostic, t)}`;
    }

    function noticeKindFor({ localChanges, counts }) {
      if (localChanges?.total > 0) return 'local';
      if (counts.sync ?? (counts.added || counts.modified || counts.removed)) return 'sync';
      if (counts.issues ?? (counts.failed || counts.uncertain)) return 'issues';
      return counts.unpublished > 0 ? 'catalog' : 'local';
    }

    function validConflicts({ conflictIds, rootIds }) {
      if (conflictIds === undefined) return true;
      if (!Array.isArray(conflictIds)) return false;
      const remaining = new Set(rootIds);
      for (const id of conflictIds) if (typeof id !== 'string' || !id || !remaining.delete(id)) return false;
      return true;
    }

    const folderReasons = new Map(Object.entries({ existing: 'folderExisting', controller: 'folderController', sibling: 'folderSibling',
      prefix: 'sharedPrefix', hierarchy: 'folderHierarchy', mapping: 'folderMapping', previous: 'folderPrevious', manual: 'folderManual' }));
    function validEditor(plan, requested = []) {
      if (plan.folderEditor === undefined) return !requested.length;
      const { items, paths } = plan.folderEditor ?? {};
      const text = value => typeof value === 'string' && value.trim().length > 0;
      if (plan.targetEndpointFolderId != null || !Array.isArray(items) || !items.length || items.length > plan.total
        || !Array.isArray(paths) || !paths.length || !paths.every(text)) return false;
      const roots = new Set(plan.rootIds), visible = new Set(paths), seen = new Set();
      const allowed = plan.ids && new Set(plan.ids);
      const choices = new Map(requested.map(row => [row.id, row]));
      for (const item of items) {
        if (!item || !text(item.id) || seen.has(item.id) || (allowed && !allowed.has(item.id))) return false;
        seen.add(item.id);
        const { id, path, source, prefix, remember, previousPath } = item;
        if (source === 'existing' || (source !== 'root' && !folderReasons.has(source))
          || (roots.has(id) ? path !== undefined || !['manual', 'root'].includes(source) : !visible.has(path) || source === 'root')
          || (prefix !== undefined && !text(prefix)) || (previousPath !== undefined && (!text(previousPath) || !prefix))
          || (remember !== undefined && (remember !== true || !prefix || !path))) return false;
        const row = choices.get(id);
        if (source === 'manual' ? !row || row.path !== (path ?? '') || row.remember !== remember : row || remember) return false;
        choices.delete(id);
      }
      return choices.size === 0;
    }

    // A re-preview replaces the whole plan. Carry forward manual rows, never the inferred ones.
    function manualRows(plan) {
      return (plan.folderEditor?.items ?? []).filter(item => item.source === 'manual')
        .map(({ id, path, remember }) => ({ id, path: path ?? '', ...(remember && { remember }) }));
    }

    // Expiry and method changes both require a new preview, but only switched methods lose their folder evidence.
    function publishEditor(plan) {
      if (!plan?.folderEditor || !plan.draft) return plan;
      const removed = new Set(plan.choices.filter((item, i) => item.selected !== plan.draft[i]).map(item => item.selected));
      if (!removed.size) return plan;
      const keep = row => !removed.has(row.id);
      return { ...plan, folderEditor: { ...plan.folderEditor, items: plan.folderEditor.items.filter(keep) },
        folderDraft: plan.folderDraft && { ...plan.folderDraft, choices: plan.folderDraft.choices.filter(keep) } };
    }

    function observeLocalStatus(element, api, sessionId, projectId, context, publish) {
      let visible = typeof IntersectionObserver === 'undefined';
      let disposed = false;
      let timer;
      let current;
      let status;
      let unsubscribe, manual, checkFailed, readAgain;
      let plan, warning, lastAction, cancelling;
      const render = () => publish({ status, plan, warning, lastAction, cancelling, manual, checkFailed });
      let expiry;
      function expire(planId) {
        if (disposed || plan?.planId !== planId || plan.draft) return;
        plan = { ...plan, draft: plan.choices.map(item => item.selected), rootConfirmed: false };
        warning = 'planChanged';
        render();
      }
      const shown = () => visible && !globalThis.document?.hidden && !disposed;
      function notify() {
        if (!shown()) return;
        if (current) readAgain = true;
        else void request();
      }
      async function request(action = 'autoStatus', value) {
        const reading = action === 'autoStatus';
        const check = action === 'checkNow';
        if (!shown() || (current && (reading || current.writing))) return;
        if (check && (manual || !checkable(status) || value !== status.revision || plan)) return;
        if (plan && !plan.draft && plan.expiresAt <= Date.now() && ['publishConfirm', 'confirmRoot'].includes(action)) {
          return expire(plan.planId);
        }
        if (action === 'dismiss') { clearTimeout(expiry); plan = null; warning = null; render(); return; }
        if (action === 'chooseFolder') {
          if (!plan?.folderEditor || value.plan !== plan) return;
          plan = { ...plan, folderDraft: value.draft, rootConfirmed: false };
          if (warning !== 'planChanged') warning = null;
          render();
          return;
        }
        if (action === 'confirmRoot') {
          if (!plan?.rootIds?.length || plan.draft || plan.folderDraft || value.plan !== plan) return;
          plan = { ...plan, rootConfirmed: value.checked === true };
          render();
          return;
        }
        if (action === 'chooseMethod') {
          if (!plan || plan.folderDraft?.conflict || value.planId !== plan.planId || !plan.choices[value.index]?.options.includes(value.id)) return;
          const draft = plan.choices.map((item, index) => index === value.index ? value.id : plan.draft?.[index] ?? item.selected);
          plan = { ...plan, draft, rootConfirmed: false };
          render();
          return;
        }
        if (action === 'publishConfirm' && (!plan || plan.draft || plan.folderDraft || value !== plan || (plan.rootIds?.length && !plan.rootConfirmed))) return;
        const draftPlan = action === 'publishPlan' && plan?.retry === value && (plan.draft || plan.folderDraft) ? plan : null;
        if (draftPlan?.folderDraft?.conflict) return;
        const choices = draftPlan?.draft ?? draftPlan?.choices.map(item => item.selected);
        const editor = publishEditor(draftPlan);
        const folderChoices = editor?.folderDraft?.choices ?? (editor ? manualRows(editor) : []);
        if (watchActions.has(action) && (!value || value !== status?.revision)) return;
        const uploading = action.startsWith('publish');
        if (!reading) { clearTimeout(expiry); plan = null; warning = null; lastAction = action; }
        clearTimeout(timer);
        const task = { writing: !reading };
        let retryRead = false;
        current = task;
        if (check) {
          manual = true;
          checkFailed = false;
          render();
        } else if (!reading) publish({ status, working: true, plan: draftPlan, lastAction });
        try {
          const params = reading ? { sessionId } : { sessionId, projectId };
          if (watchActions.has(action) || check) params.revision = value;
          if (action === 'publishPlan') params.retry = value;
          if (choices) params.choices = choices;
          if (folderChoices.length) params.folderChoices = folderChoices;
          if (action === 'publishConfirm') {
            params.planId = value.planId;
            if (value.rootIds?.length && value.rootConfirmed) params.confirmRoot = true;
          }
          if (action === 'publishCancel') params.jobId = value;
          const result = await api[action](params);
          if (current !== task) return;
          if (uploading) {
            if ((draftPlan?.folderDraft || folderChoices.length) && !result?.ok && ['INVALID_TARGET', 'STORAGE_ERROR'].includes(result?.code)) {
              plan = draftPlan;
              warning = uploadErrors.get(result.code);
            } else if (draftPlan && (!result || (!result.ok && ['NETWORK', 'TIMEOUT', 'SERVICE_ERROR', 'SYNC_FAILED'].includes(result.code)))) {
              plan = draftPlan;
              warning = plan.folderDraft ? 'folderInterrupted' : 'previewInterrupted';
            } else if (!result?.ok) warning = uploadErrors.get(result?.code) ?? 'uploadFailed';
            else if (action === 'publishPlan') {
              const next = result.plan;
              if (!next?.planId || next.projectId !== projectId || next.retry !== value || !Array.isArray(next.choices)
                || !Number.isFinite(next.expiresAt) || next.expiresAt <= Date.now()
                || (next.folders != null && (!Array.isArray(next.folders) || next.folders.some(folder => !Array.isArray(folder.methods))))
                || (next.rootIds != null && (!Array.isArray(next.rootIds) || next.rootIds.length > next.total
                  || (next.rootIds.length && next.targetEndpointFolderId != null) || new Set(next.rootIds).size !== next.rootIds.length
                  || next.rootIds.some(id => typeof id !== 'string' || !id)))
                || !validConflicts(next) || !validEditor(next, folderChoices)
                || (choices && (choices.length !== next.choices.length
                  || choices.some((id, index) => next.choices[index].selected !== id)))) warning = 'planChanged';
              else {
                plan = { ...next, rootConfirmed: false, folderDraft: null };
                expiry = setTimeout(() => expire(next.planId), Math.max(0, next.expiresAt - Date.now()));
              }
            } else if (result.job) {
              status = { ...status, job: result.job };
              if (action === 'publishCancel') cancelling = value;
            } else warning = 'hostFailure';
            render();
            return;
          }
          const { bindingRevision, directoryRevision, reload } = context.current;
          const changedRevision = result && Object.hasOwn(result, 'bindingRevision') && result.bindingRevision !== bindingRevision;
          const bindingChanged = ((reading || check) && changedRevision)
            || (check && (result?.code === 'BINDING_CHANGED' || (result?.revision && result.revision !== value)));
          const directoryChanged = reading && result && Object.hasOwn(result, 'directoryRevision') && result.directoryRevision !== directoryRevision;
          // Changing a default underneath an override does not invalidate its current upload preview.
          if (bindingChanged || directoryChanged) reload({ bindingChanged, directoryChanged });
          if (bindingChanged) {
            // Never display the new folder's counts under the old project, even when IDs match.
            plan = null;
            status = null;
            manual = checkFailed = false;
            publish({ status: { phase: 'checking' } });
          } else if (check && (!phases.has(result?.phase) || result.code === 'CHECK_FAILED')
            && (result?.projectId === undefined || result.projectId === projectId)) {
            manual = false;
            checkFailed = true;
            render();
          } else if (result?.phase === 'unbound' && result.projectId === null && !status && projectId !== null) {
            // The binding may still be loading after a host restart.
            status = { phase: 'checking' };
            publish({ status });
          } else if (!phases.has(result?.phase) || result.projectId !== projectId) {
            plan = null;
            status = { phase: 'error' };
            publish({ failure: issues.get(result?.code) ?? (result?.projectId !== undefined ? 'conflict' : 'unavailableStatus') });
          } else {
            if (plan && (!eligible(result) || result.root !== status.root)) {
              plan = null;
              warning = 'planChanged';
            }
            if (result.phase === 'paused' || !checking(result.scan)) manual = false;
            if (!checkable(result) || result.lastCheckedAt !== status?.lastCheckedAt || checking(result.scan)) checkFailed = false;
            status = result;
            render();
          }
        } catch {
          if (current !== task) return;
          if (!reading || !(plan?.draft || plan?.folderDraft)) plan = draftPlan;
          if (check) { manual = false; checkFailed = true; render(); }
          else if (uploading) { warning = draftPlan?.folderDraft ? 'folderInterrupted' : draftPlan ? 'previewInterrupted' : 'hostFailure'; render(); }
          else {
            retryRead = true;
            publish({ status, failure: 'unavailableStatus', manual });
          }
        } finally {
          if (current === task) {
            current = null;
            if (readAgain) {
              readAgain = false;
              notify();
            } else if (shown() && (retryRead || !unsubscribe || status?.job?.phase === 'running' || status?.phase === 'checking')) {
              timer = setTimeout(notify, 1000);
            }
          }
        }
      }
      function update() {
        clearTimeout(timer);
        if (!shown()) {
          unsubscribe?.();
          unsubscribe = undefined;
          return;
        }
        unsubscribe ??= api.subscribeStatus?.(sessionId, notify);
        if (!current) notify();
      }
      const observer = visible ? null : new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        update();
      });
      observer?.observe(element);
      globalThis.document?.addEventListener('visibilitychange', update);
      update();
      return { request, dispose() {
        disposed = true;
        current = null;
        unsubscribe?.();
        clearTimeout(timer);
        clearTimeout(expiry);
        observer?.disconnect();
        globalThis.document?.removeEventListener('visibilitychange', update);
      } };
    }

    function optionLabel(project) {
      const name = project.name || `#${project.id}`;
      const team = project.teamName ? ` · ${project.teamName}` : '';
      return project.name ? `${name}${team} (#${project.id})` : `${name}${team}`;
    }

    const matchReasons = new Map([
      ['history', 'matchHistory'], ['git-remote', 'matchGit'], ['composer-name', 'matchComposer'],
      ['directory-name', 'matchDirectory'], ['description', 'matchDescription'], ['framework', 'matchFramework'],
    ]);

    function projectSuggestions(result, source) {
      if (!result?.ok || result.candidateId !== source.candidateId || !Array.isArray(result.candidates)) return null;
      // Only the visible catalog can supply a project, its current name and its team.
      const available = new Map(source.projects.map((project) => [project.id, project]));
      available.delete(source.binding?.id);
      const ranked = [];
      for (const item of result.candidates.slice(0, 5)) {
        const project = available.get(item?.projectId);
        if (!project || !['high', 'medium', 'low'].includes(item.confidence)) continue;
        available.delete(project.id);
        const reasons = Array.isArray(item.reasonCodes) ? item.reasonCodes.map((code) => matchReasons.get(code)).filter(Boolean) : [];
        ranked.push({ project, reasons, confidence: item.confidence });
      }
      if (!ranked.length) return null;
      const first = ranked[0];
      const preselect = !source.binding && !result.ambiguity && first.confidence === 'high' && first.reasons.length
        && first.project.id === result.selectedDefault;
      return { ranked, ambiguity: result.ambiguity, value: preselect ? String(first.project.id) : '' };
    }

    function registerSessionPicker(ctx, React, api, loadChanges) {
      const { createElement: h, useEffect, useRef, useState } = React;
      ctx.effect(() => ctx.locale.register(locale, dictionaries));
      const t = ctx.locale.bind(locale);

      const icon = (name, size) => api.icon?.(name, size);
      const muted = { className: 'aps-text aps-muted' };
      const main = { className: 'aps-btn aps-main' };
      const progress = label => h('progress', { className: 'aps-progress', 'aria-label': label });
      const iconButton = (name, label, onClick, disabled = false) => h('button', { type: 'button',
        className: 'aps-btn aps-plain aps-icon', title: label, 'aria-label': label, disabled, onClick }, icon(name));
      const disclosure = (label, glyph, count) => h('summary', { className: 'aps-toggle' }, icon(glyph), label,
        count != null && h('span', { className: 'aps-tag' }, count),
        h('span', { className: 'aps-chevron' }, icon('chevronDown', 14)));
      const searchField = (label, placeholder, value, onChange, options) => h('span', { className: 'aps-search' },
        icon('search'), h('input', { className: 'aps-input', type: 'search', 'aria-label': label, placeholder, value,
          onChange: event => onChange(event.target.value), ...options }));
      const rows = items => h('dl', { className: 'aps-stats' }, ...Object.entries(items).flatMap(([key, value]) => [
        h('dt', { key }, t(metricLabels[key] ?? key)),
        h('dd', { key: key + '-value' }, value ?? t('defaultValue')),
      ]));

      // Keep first, current and last in narrow containers; never build a button per result page.
      function Pager({ page, size, total, onChange, disabled = false }) {
        if (!total) return null;
        const last = Math.ceil(total / size);
        const current = Math.max(1, Math.min(page, last));
        const go = (target) => {
          if (!disabled && target !== current && target >= 1 && target <= last) onChange(target, size);
        };
        const arrow = (key, glyph, target) => h('button', { type: 'button', title: t(key), 'aria-label': t(key),
          disabled: disabled || target < 1 || target > last, onClick: () => go(target) }, icon(glyph, 14));
        const numbers = [];
        const start = last <= 7 || current <= 4 ? 1 : Math.min(current - 1, last - 4);
        const end = last <= 7 || current >= last - 3 ? last : Math.max(5, current + 1);
        const gap = (key, compact) => h('span', { key, 'aria-hidden': true, className: compact ? 'apx-small-gap' : '' }, '…');
        function number(n) {
          const active = n === current;
          numbers.push(h('button', { key: n, type: 'button', disabled: disabled || active,
            className: !active && n !== 1 && n !== last ? 'apx-neighbor' : '',
            'aria-current': active ? 'page' : undefined, 'aria-label': t('pageNumber', { count: n }),
            onClick: () => go(n) }, n));
        }
        number(1);
        if (current > 2) numbers.push(gap('before', start === 1));
        for (let n = Math.max(2, start); n <= Math.min(end, last - 1); n++) number(n);
        if (current < last - 1) numbers.push(gap('after', end === last));
        if (last > 1) number(last);
        function jump(event) {
          if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          const input = event.currentTarget;
          const target = Number(input.value);
          if (!/^\d+$/.test(input.value.trim()) || target < 1 || target > last) {
            input.setCustomValidity(t('pageRange', { count: last }));
            input.reportValidity();
            return;
          }
          input.setCustomValidity('');
          input.value = '';
          go(target);
        }
        return h('nav', { className: 'apx-pager', 'aria-label': t('pagination') },
          h('div', { className: 'apx-pager-row' },
            last > 1 && h('span', { className: 'apx-steps' }, arrow('previous', 'left', current - 1),
              ...numbers, arrow('next', 'right', current + 1)),
            h('span', { role: 'status' }, t('pageTotal', { count: total })),
            total > 10 && h('select', { value: size, disabled, 'aria-label': t('perPage'),
              onChange: event => onChange(1, Number(event.target.value)) },
              ...[10, 20, 50, 100].map(n => h('option', { key: n, value: n }, t('pageSize', { count: n })))),
            last > 1 && h('label', { className: 'apx-jump' }, t('jumpTo'),
              h('input', { key: `${current}:${size}:${total}`, type: 'text', inputMode: 'numeric', enterKeyHint: 'go',
                disabled, placeholder: String(current), 'aria-label': t('jumpHint'), title: t('jumpHint'),
                onChange: event => event.currentTarget.setCustomValidity(''), onKeyDown: jump }), ` / ${last}`)));
      }

      function Dialog({ title, close, children, size = '', busy, glyph }) {
        const ref = useRef(null);
        useEffect(() => {
          const dialog = ref.current;
          dialog.showModal();
          dialog.querySelector('[data-initial]')?.focus({ preventScroll: true });
          return () => dialog.close();
        }, []);
        return h('dialog', { ref, className: `aps-dialog ${size}`, 'aria-label': title, 'aria-busy': !!busy,
          onCancel: event => { event.preventDefault(); if (!busy) close(); },
          onKeyDown: event => { if (event.key === 'Escape') event.stopPropagation(); },
        }, h('header', { className: 'aps-line aps-head' }, icon(glyph),
          h('strong', { className: 'aps-title', style: { flex: 1 } }, title),
          iconButton('close', t('closeNotice'), close, busy)), children);
      }

      // Search and paging affect presentation only. Keep the original index for every edit.
      const compactPreview = 8;
      function previewList(items, filter, change, render, searchKey) {
        const { query = '', page = 1, size = 20 } = filter ?? {};
        const search = query.trim().toLowerCase();
        const indexes = [];
        items.forEach((item, index) => { if ((item.path ?? item.id ?? item).toLowerCase().includes(search)) indexes.push(index); });
        const current = Math.max(1, Math.min(page, Math.ceil(indexes.length / size)));
        const label = t(searchKey);
        return h('div', { className: 'aps-stack' },
          items.length > compactPreview && searchField(label, label, query, value => change({ query: value, size })),
          searchKey === 'searchPaths' && items.length > compactPreview && h('p', muted, t('filterHint')),
          searchKey === 'unmatchedSearch' && items.length > compactPreview && h('p', muted,
            t('rootFilter', { shown: indexes.length, total: items.length })),
          !indexes.length && h('div', { className: 'aps-line' }, h('span', muted, t('noPaths')),
            h('button', { className: 'aps-btn aps-plain aps-link', type: 'button', onClick: () => change({ size }) }, t('clearSearch'))),
          h('div', { className: 'aps-list', key: JSON.stringify([current, query, size]) },
            ...indexes.slice((current - 1) * size, current * size).map(index => render(items[index], index))),
          items.length > compactPreview && h(Pager, { page: current, size, total: indexes.length,
            onChange: (page, size) => change({ query, page, size }) }));
      }

      // Both editors select from exported paths. Only a one-time upload can target the root.
      function folderPicker(paths, { filter = '', current = 1, limit = 10, selected }, update, select, disabled, preview) {
        const needle = filter.trim().toLowerCase();
        const results = needle ? paths.filter(path => path.toLowerCase().includes(needle)) : paths;
        return h('div', { className: 'aps-stack aps-note', role: 'group', 'aria-label': t('chooseFolder') },
          preview?.group && h('small', muted, t('folderGroupHint')),
          searchField(t('selectPath'), t('selectPath'), filter, filter => update({ filter, current: 1 }), { disabled, autoFocus: !!preview }),
          !results.length && h('small', muted, t('noPaths')),
          ...results.slice((current - 1) * limit, current * limit).map(path => h('button', { key: path, type: 'button',
            className: 'aps-btn aps-plain aps-tree-path', disabled, onClick: () => select(path),
            'aria-pressed': selected === undefined ? undefined : selected === path,
            style: { paddingInlineStart: 8 + 12 * Math.min(5, path.replaceAll('\\/', '').split('/').length - 1) } }, path)),
          results.length > 10 && h(Pager, { page: current, size: limit, total: results.length, disabled,
            onChange: (current, limit) => update({ current, limit }) }),
          preview && h('div', { className: 'aps-line aps-split' }, preview.actions));
      }

      // One picker per preview, with bounded result pages even for very large exports.
      function renderFolders(plan, state = {}, setState, edit, disabled, labels) {
        const { paths, items } = plan.folderEditor;
        const { query = '', page = 1, size = 20, picker, rootsOnly = false, cleared } = state;
        const { folderDraft } = plan;
        const originals = manualRows(plan);
        const choices = new Map((folderDraft?.choices ?? originals).map(row => [row.id, row]));
        const conflicts = new Set(plan.conflictIds);
        const groups = new Map();
        for (const item of items) {
          const key = item.path ? 'path:' + item.path : item.source === 'manual' ? 'apifoxRoot'
            : conflicts.has(item.id) ? 'folderConflict' : 'unmatchedFolders';
          if (!groups.has(key)) groups.set(key, { key, title: item.path ?? t(key), rows: [] });
          groups.get(key).rows.push(item);
        }
        const matches = [];
        const search = query.trim().toLowerCase();
        const destination = item => choices.get(item.id)?.path ?? item.path;
        const roots = items.filter(item => !destination(item)).length;
        // Keep group membership stable while editing. Search and pages only limit the rendered rows.
        const ordered = [...groups.values()].sort((a, b) => Number(!!a.rows[0].path) - Number(!!b.rows[0].path));
        for (const group of ordered) for (const item of group.rows) {
          const path = destination(item);
          if (rootsOnly && path) continue;
          if (!search || [item.id, group.title, item.prefix, path || t('apifoxRoot')].some(value => value?.toLowerCase().includes(search))) {
            matches.push({ group, item });
          }
        }
        function change(rows, path, remember) {
          const next = new Map(choices);
          const removed = [];
          for (const item of rows) {
            const prior = choices.get(item.id);
            const keep = remember ?? (prior?.remember && prior.path === path);
            if (prior?.remember && prior.path !== path) removed.push(item.prefix);
            if (!keep && item.source !== 'manual' && path === item.path) next.delete(item.id);
            else next.set(item.id, { id: item.id, path, ...(keep && { remember: true }) });
          }
          const rules = new Map();
          let conflict;
          for (const { id, prefix } of items) {
            const choice = next.get(id);
            if (!choice?.remember) continue;
            if (rules.has(prefix) && rules.get(prefix) !== choice.path) conflict = prefix;
            rules.set(prefix, choice.path);
          }
          const same = originals.length === next.size && originals.every(({ id, path, remember }) =>
            next.get(id)?.path === path && next.get(id).remember === remember);
          edit(same ? null : { choices: [...next.values()], conflict });
          setState({ ...state, picker: null, cleared: removed, ...(rootsOnly && path && { rootsOnly: false, page: 1 }) });
        }
        const button = (label, click, props) => h('button', { type: 'button', className: 'aps-btn aps-plain aps-link',
          onClick: click, disabled, ...props }, label);
        const open = (key, label, name) => button(label, () => setState({ ...state, picker: picker?.key === key ? null : { key } }),
          { 'aria-label': label + ' · ' + name, 'aria-expanded': picker?.key === key });
        function select(key, rows) {
          if (picker?.key !== key) return null;
          const update = patch => setState({ ...state, picker: { ...picker, ...patch } });
          return folderPicker(paths, picker, update, path => change(rows, path), disabled, { group: rows.length > 1,
            actions: h(React.Fragment, null, button(t('apifoxRoot'), () => change(rows, '')),
              button(t('back'), () => setState({ ...state, picker: null }))) });
        }
        const current = Math.min(page, Math.ceil(matches.length / size) || 1);
        const visible = matches.slice((current - 1) * size, current * size);
        return h('section', { className: 'aps-stack' },
          h('div', { className: 'aps-line aps-split' }, h('strong', null, t('editorTitle'), ' · ', items.length),
            folderDraft && button(t('undoFolders'), () => { setState({ size }); edit(null); })),
          cleared?.length > 0 && h('small', { className: 'aps-warn', role: 'status' },
            t('rememberedCleared', { count: cleared.length }), ' ', [...new Set(cleared)].slice(0, 5).join(', '),
            new Set(cleared).size > 5 && '…'),
          items.some(item => item.prefix) && h('small', muted, t('rememberHint')),
          (roots > 0 || rootsOnly) && h('div', { className: 'aps-line aps-split' },
            button(rootsOnly ? t('showEditorItems') : t('showRootItems', { count: roots }), () => setState({ size, rootsOnly: !rootsOnly })),
            roots > 0 && !folderDraft && !plan.draft && h('small', { className: 'aps-warn' }, t('rootScope', {
              shown: visible.filter(({ item }) => !destination(item)).length, total: plan.rootIds.length }))),
          items.length > compactPreview && searchField(t('editorSearch'), t('editorSearch'), query, query => setState({ query, size, rootsOnly })),
          !visible.length && h('small', muted, t('noPaths')),
          ...visible.map(({ group, item }, i) => {
            const { id, source, prefix, previousPath } = item;
            const choice = choices.get(id);
            const path = choice?.path ?? item.path;
            const groupKey = 'group:' + group.key;
            const rowKey = 'item:' + id;
            const changed = choice && (source !== 'manual' || (item.path ?? '') !== path || item.remember !== choice.remember);
            const reason = conflicts.has(id) ? 'folderConflict' : folderReasons.get(source) ?? 'unmatchedFolders';
            return h('div', { className: 'aps-stack', key: id },
              visible[i - 1]?.group !== group && h('div', { className: 'aps-stack aps-more' },
                h('div', { className: 'aps-line aps-split' }, h('strong', null, icon('folder'), ' ',
                  folderDraft ? t('originalGroup', { name: group.title }) : group.title, ' · ', group.rows.length),
                  group.rows.length > 1 && open(groupKey, t('chooseGroup', { count: group.rows.length }), group.title)),
                select(groupKey, group.rows)),
              h('div', { className: 'aps-line aps-split' }, h('code', null, id), open(rowKey, t('chooseFolder'), id)),
              h('small', { className: conflicts.has(id) ? 'aps-warn' : 'aps-muted' },
                labels?.get(id), labels && ' · ', !item.path && !changed && t('apifoxRoot') + ' · ', t(reason), item.path && ' · ' + item.path,
                changed && h('strong', { className: 'aps-tag' }, ' → ', path || t('apifoxRoot'))),
              select(rowKey, [item]),
              prefix && path && h('label', { className: 'aps-line' }, h('input', { type: 'checkbox', checked: !!choice?.remember,
                disabled, onChange: event => change([item], path, event.target.checked) }), t('rememberPrefix', { prefix })),
              choice?.remember && previousPath && previousPath !== path && h('small', { className: 'aps-warn' }, t('replacePrefix', { path: previousPath })));
          }),
          matches.length > 10 && h(Pager, { page: current, size, total: matches.length, onChange: (page, size) => setState({ query, page, size, rootsOnly }) }));
      }

      function uploadPreview(view, action, request, canUpload, filters, setFilters) {
        const { status, plan, warning, working } = view;
        const excluded = Object.fromEntries(Object.entries(plan.excluded).filter(([, value]) => value > 0));
        const showFolders = plan.targetEndpointFolderId == null && !plan.draft;
        const editorPlan = publishEditor(plan);
        const editing = editorPlan.folderEditor?.items.length ? editorPlan.folderEditor : null;
        const editable = new Set(editing ? editing.items.map(item => item.id) : []);
        const folders = !showFolders ? [] : !editing ? plan.folders ?? [] : (plan.folders ?? []).map(({ path, methods }) =>
          ({ path, methods: methods.filter(item => !editable.has(item.id)) })).filter(folder => folder.methods.length);
        const rootIds = showFolders ? plan.rootIds ?? [] : [];
        const otherRoots = rootIds.filter(id => !editable.has(id));
        const conflicts = new Set(plan.conflictIds?.filter(id => !editable.has(id)));
        const draft = plan.folderDraft;
        const fixedFolder = plan.targetEndpointFolderId != null;
        const choices = plan.choices;
        const count = plan.draft?.filter((id, i) => id !== choices[i].selected).length;
        const folderRow = ({ path, methods }, index) => h('details', { className: 'aps-more', key: path },
          disclosure(path, 'folder', t('folderCount', { count: methods.length })),
          previewList(methods, filters.methods?.[index], filter => setFilters({ ...filters, methods: { ...filters.methods, [index]: filter } }),
            ({ id, source }) => h('div', { key: id, className: 'aps-line aps-split' }, h('code', null, id),
              h('span', muted, t(folderReasons.get(source)))), 'folderMethodSearch'));
        const methodRow = ({ path, selected, options }, index) => {
          const value = plan.draft?.[index] ?? selected;
          return h('label', { key: path, className: 'aps-method', 'data-changed': selected !== value }, h('code', null, path),
            h('select', { className: 'aps-input', 'aria-label': path, value, disabled: !canUpload || !!draft?.conflict,
              onChange: event => void request('chooseMethod', { planId: plan.planId, index, id: event.target.value }),
            }, ...options.map(id => h('option', { key: id, value: id }, id.split(' ', 1)[0]))));
        };
        const remoteUnchecked = (plan.remoteCheck ?? status.remoteCheck) === 'unavailable';
        return h(Dialog, { title: t(plan.retry ? 'retryPlan' : 'preview'), glyph: 'upload', size: 'aps-wide',
          close: () => void request('dismiss'), busy: working },
          h('div', { className: 'aps-body apifox-session-picker__publish' },
            h('div', { className: 'aps-stack aps-data' },
              rows({ destination: `${plan.projectName || 'Apifox'} (#${plan.projectId})`, root: plan.root,
                branch: plan.branch || '—', ...(fixedFolder && { targetEndpointFolderId: plan.targetEndpointFolderId }),
                overwriteBehavior: t(plan.overwriteBehavior), uploadTotal: plan.total }),
              fixedFolder && h('small', muted, t('fixedFolderHint')),
              h('details', { className: 'aps-more' }, disclosure(t('destinationDetails'), 'layers'),
                rows({ branchId: plan.branchId, moduleId: plan.moduleId,
                  targetSchemaFolderId: plan.targetSchemaFolderId }))),
            remoteUnchecked && h('p', { className: 'aps-note aps-warn', role: 'status' }, t(rootIds.length ? 'rootUnchecked' : 'remoteUnchecked')),
            !plan.draft && plan.partialExcluded > 0 && h('p', { className: 'aps-note aps-warn', role: 'status' },
              t('partialExcluded', { count: plan.partialExcluded })),
            !plan.draft && plan.partialCount > 0 && h('p', { className: 'aps-note aps-warn', role: 'status' },
              t('partialCount', { count: plan.partialCount }), ' ', t('partialPolicy')),
            !plan.retry && h('p', muted, t('oneMethodHint')),
            plan.retry && h('p', { className: 'aps-note aps-warn' }, t('risk')),
            choices.length > 0 && h('details', { open: choices.length <= compactPreview, className: 'aps-more' },
              disclosure(t('chooseMethods'), 'code', choices.length),
              previewList(choices, filters.paths, paths => setFilters({ ...filters, paths }), methodRow, 'searchPaths')),
            editing && renderFolders(editorPlan, filters.editor, editor => setFilters({ ...filters, editor }),
              draft => void request('chooseFolder', { plan, draft }), !canUpload),
            folders.length > 0 && h('details', { open: folders.length <= 5, className: 'aps-more' },
              disclosure(t('uploadFolders'), 'folder', folders.length),
              previewList(folders, filters.folders, folders => setFilters({ ...filters, folders }), folderRow, 'folderSearch')),
            showFolders && plan.keptCount > 0 && h('p', muted, t('keptFolders'), ' · ', t('folderCount', { count: plan.keptCount })),
            otherRoots.length > 0 && h('details', { open: true, className: 'aps-more' },
              disclosure(t('unmatchedFolders'), 'folder', otherRoots.length),
              conflicts.size > 0 && h('p', { className: 'aps-note aps-warn', role: 'status' }, t('folderConflictHint', { count: conflicts.size })),
              h('p', muted, t('rootAlternative')),
              previewList(otherRoots, filters.roots, roots => setFilters({ ...filters, roots }), id => h('div', { key: id }, id,
                conflicts.has(id) && h('strong', { className: 'aps-warn' }, ' · ', t('folderConflict'))), 'unmatchedSearch')),
            Object.keys(excluded).length > 0 && h('details', { className: 'aps-more' },
              disclosure(t('excluded'), 'minus', Object.values(excluded).reduce((n, count) => n + count, 0)), rows(excluded)),
            !plan.draft && h('small', muted, t('confirmUntil'), ' ', new Date(plan.expiresAt).toLocaleTimeString()),
            plan.total === 0 && h('p', { className: 'aps-note' }, t('nothing'))),
          h('footer', { className: 'aps-foot' },
            !draft && rootIds.length > 0 && h('label', { className: 'aps-line aps-note aps-warn' },
              h('input', { type: 'checkbox', disabled: !canUpload, checked: plan.rootConfirmed,
                onChange: event => void request('confirmRoot', { plan, checked: event.target.checked }) }),
              t(editing ? 'confirmEditorRoot' : 'confirmRoot', { count: rootIds.length })),
            draft?.conflict && h('p', { className: 'aps-note aps-warn', role: 'alert' }, t('prefixConflict', { prefix: draft.conflict })),
            draft && !plan.draft && warning && h('p', { className: 'aps-note aps-warn', role: 'alert' }, t(warning)),
            working && progress(t('previewBusy')),
            plan.draft && h('p', { className: 'aps-note', role: warning ? 'alert' : 'status' },
              t(working ? 'previewBusy' : warning ?? 'methodsChanged')),
            h('strong', { style: { marginInlineEnd: 'auto' } },
              count ? t('pathChanges', { count }) : t('totalPreview', { count: plan.total })),
            action(t('dismiss'), 'dismiss'), plan.total > 0 && (plan.draft || draft
              ? action(t(draft ? 'applyFolders' : 'previewMethods'), 'publishPlan', plan.retry, { ...main, disabled: !canUpload || !!draft?.conflict })
              : action(t('confirm'), 'publishConfirm', plan, { ...main, disabled: !canUpload || (rootIds.length > 0 && !plan.rootConfirmed) }))));
      }

      function checkProgress(stage, mode) {
        const title = t(checkStages.get(stage) ?? (mode === 'verify' ? 'checkExporting' : 'checkScanning'));
        const action = t(mode === 'verify' ? 'verifyRemote' : 'refreshList');
        return h('div', { className: 'aps-sync', 'data-active': true, 'data-check': mode },
          h('div', { className: 'aps-sync-row', role: 'status', 'aria-atomic': true },
            h('strong', { className: 'aps-sync-title' }, title),
            h('span', { className: 'aps-tag' }, action)),
          h('div', { className: 'aps-sync-track', 'aria-hidden': true }),
          h('progress', { className: 'aps-sync-native', 'aria-label': `${action} · ${title}` }));
      }

      function folderReceipt(check) {
        return check && h('p', { className: check.mismatch || check.pending ? 'aps-note aps-warn' : 'aps-note', role: 'status' },
          t('folderCheckSummary', check), (check.mismatch || check.pending) > 0 && h('small', null, h('br'), t('folderNext')));
      }

      // Keep the same track through the final acknowledgement so even a single batch fills smoothly.
      function uploadProgress(job, cancelling, cancel, receipt) {
        const { total, succeeded, failed, activity } = job;
        const active = job.phase === 'running';
        const done = succeeded + failed;
        const ratio = total ? done / total : 0;
        const percent = ratio === 1 ? 100 : Math.min(99, Math.round(ratio * 100));
        const stopping = cancelling === job.jobId || job.cancelling;
        const checkingFolders = activity?.stage === 'checkingFolders';
        const stage = checkingFolders ? 'checkingFolders' : stopping ? 'cancelling' : done === total ? 'syncFinish'
          : activity?.stage === 'waiting' ? 'syncWait' : activity?.stage === 'saving' ? 'syncSave'
          : activity ? 'syncPrepare' : 'running';
        const handled = t('syncDone', { count: `${done} / ${total}` });
        const batch = activity && !checkingFolders && t('syncBatch', { count: `${activity.index} / ${activity.batchCount}` });
        return h('div', { key: job.jobId, className: 'aps-sync', 'data-active': active },
          active ? h('div', { className: 'aps-sync-row', role: 'status', 'aria-atomic': true },
            h('strong', { className: 'aps-sync-title' }, t(stage)),
            batch && h('span', { className: 'aps-sync-meta' },
              h('span', { className: 'aps-tag' }, batch), t('syncSize', { count: activity.size })),
            h('span', { className: 'aps-sync-percent', 'data-start': !done }, `${percent}%`)) : receipt,
          !active && folderReceipt(job.folderCheck),
          job.mappingWarning && h('p', { className: 'aps-note aps-warn', role: 'alert' }, t('mappingWarning')),
          h('div', { className: 'aps-sync-track', 'aria-hidden': true },
            h('div', { className: 'aps-sync-fill', style: { width: `${ratio * 100}%` } })),
          active && h('progress', { className: 'aps-sync-native', 'aria-label': t(stage), 'aria-valuetext': handled, value: done, max: total }),
          active && h('div', { className: 'aps-sync-row' },
            h('span', { className: 'aps-sync-count' }, handled),
            h('span', null, t('syncLeft', { count: total - done })),
            !checkingFolders && done < total && h('div', { className: 'aps-sync-action' }, job.canCancel === false ? t('syncOther') : t('cancelRisk'),
              !stopping && job.canCancel !== false && !(activity?.stage === 'saving' && activity.index === activity.batchCount) && cancel)));
      }

      function uploadWarning({ warning, lastAction }) {
        return warning && h('p', { className: 'aps-note aps-error', role: 'alert' }, t(warning),
          lastAction !== 'publishPlan' && ['hostFailure', 'storageError', 'uploadFailed'].includes(warning) && ' ' + t('risk'));
      }

      function uploadStatus(view, action) {
        const job = view.status?.job;
        if (!job) return null;
        if (job.code === 'REMOTE_PRESERVE_FAILED' && job.phase === 'failed' && !job.succeeded && !job.failed) {
          return h('p', { className: 'aps-note aps-error', role: 'alert' }, t('preserveFailed'));
        }
        const unknown = job.unconfirmed ?? 0;
        const phase = unknown && unknown === job.failed ? 'pendingCheck' : job.phase === 'failed' ? 'uploadFailed' : job.phase;
        if (phase === 'running' || phase === 'completed') return uploadProgress(job, view.cancelling,
          action(t('cancel'), 'publishCancel', job.jobId),
          h('p', { className: 'aps-sync-receipt', role: 'status' }, icon('checkCircle'),
            t('lastUpload'), ' · ', t('completed'), ` (${job.succeeded}/${job.total})`));
        return h('div', { className: 'aps-stack aps-job', key: job.jobId },
          h('strong', { role: 'status' }, t(phase), ` · ${job.succeeded + job.failed}/${job.total}`),
          rows({ succeeded: job.succeeded, uploadFailures: job.failed - unknown, ...(unknown && { pendingCheck: unknown }) }),
          folderReceipt(job.folderCheck),
          job.code && uploadErrors.has(job.code) && h('p', muted, t(uploadErrors.get(job.code))),
          job.failures?.length > 0 && h('details', null, disclosure(t(unknown ? 'failedCount' : 'uploadFailures'), 'alert'),
            ...job.failures.map(({ id, code }) => h('p', { ...muted, key: id }, id, ' · ', t(uploadErrors.get(code) ?? 'uploadFailed'), ` (${code})`))),
          h('p', muted, t('risk')));
      }

      function ChangeSection({ t, ...props }) {
        const [module, setModule] = useState(null);
        useEffect(() => {
          let active = true;
          void loadChanges().then(({ createPanel }) => {
            if (active) setModule({ Panel: createPanel(ctx, React, api, uploadErrors, uploadProgress, checkProgress, Pager,
              { render: renderFolders, valid: validEditor, Dialog, folderPicker }) });
          }).catch(() => { if (active) setModule({ error: true }); });
          return () => { active = false; };
        }, []);
        if (!module?.Panel) return h('p', { role: 'status' }, t(module?.error ? 'hostFailure' : 'loadingChanges'));
        return h(module.Panel, { ...props, t, loadContract: api.loadContract });
      }

      function diagnosticRows(status, t) {
        const counts = status?.counts;
        const rows = [];
        if (counts) for (const key of ['total', 'pending', 'changed', 'synced', ...breakdown]) {
          if (Number.isSafeInteger(counts[key])) rows.push([key, t(metricLabels[key] ?? key), counts[key]]);
        }
        const date = new Date(status?.lastScan ?? NaN);
        if (Number.isFinite(date.getTime())) rows.push(['time', t('lastCheck'), date.toLocaleString()]);
        const metrics = status?.scanMetrics;
        for (const key of ['parsedFiles', 'cacheHits', 'durationMs', 'shadowMatch', 'fallback']) {
          const value = metrics?.[key];
          if (Number.isFinite(value)) rows.push([key, t(key), Math.round(value)]);
          if (typeof value === 'boolean') rows.push([key, t(key), t(value ? 'yes' : 'no')]);
        }
        return rows;
      }

      function Diagnostics({ status, t, close, sessionId }) {
        const [busy, setBusy] = useState(false);
        async function clear() {
          if (busy) return;
          setBusy(true);
          try {
            const result = await api.clearCache({ sessionId, projectId: status.projectId, revision: status.revision });
            setMessage(result.ok ? 'cleared' : issues.get(result.code) ?? 'storageError');
          } catch { setMessage('hostFailure'); }
          finally { setBusy(false); }
        }
        const [message, setMessage] = useState(null);
        const rows = diagnosticRows(status, t);
        const summary = rows.map(([, label, value]) => `${label} ${value}`).join('\n');
        async function copySummary() {
          try { await navigator.clipboard.writeText(summary); setMessage('copied'); }
          catch { setMessage('copyError'); }
        }
        const scanKeys = new Set(['time', 'parsedFiles', 'cacheHits', 'durationMs', 'shadowMatch', 'fallback']);
        const stats = subset => subset.length > 0 && h('dl', { className: 'aps-stats' },
          ...subset.flatMap(([key, label, value]) => [
            h('dt', { key }, label), h('dd', { key: key + '-value' }, value),
          ]));
        const scan = rows.filter(([key]) => scanKeys.has(key));
        const error = message && !['cleared', 'copied'].includes(message);
        return h(Dialog, { title: t('details'), glyph: 'activity', close },
          h('div', { className: 'aps-body' },
            status.root && h('p', { className: 'aps-line aps-note' }, icon('folder'), status.root),
            stats(rows.filter(([key]) => !scanKeys.has(key))),
            scan.length > 0 && h('div', { className: 'aps-stack aps-data' }, h('strong', null, t('scanStats')), stats(scan)),
            h('p', muted, t('diagnosticHint')),
            busy && progress(t('working')),
            message && h('p', { className: error ? 'aps-note aps-error' : 'aps-note', role: error ? 'alert' : 'status' }, t(message))),
          h('footer', { className: 'aps-foot' },
            status.revision && h('button', { className: 'aps-btn aps-plain', type: 'button', disabled: busy, onClick: clear },
              icon('trash'), t('clearCache')),
            h('button', { ...main, type: 'button', disabled: !rows.length, onClick: copySummary }, icon('copy'), t('copyInfo'))));
      }

      function LocalStatus({ sessionId, projectId, bindingRevision, directoryRevision, reload, element, t, expanded,
        children, openSettings, reconnect, changeProject, disconnected, locked, route, initialKind, workspaceState, close }) {
        const controller = useRef(null);
        const context = useRef(null);
        const menu = useRef(null);
        const noticeKind = useRef(null);
        const [view, setView] = useState({});
        const [filters, setFilters] = useState({});
        const [details, setDetails] = useState(false);
        const [openFailed, setOpenFailed] = useState(false);
        useEffect(() => { context.current = { bindingRevision, directoryRevision, reload }; },
          [bindingRevision, directoryRevision, reload]);
        useEffect(() => {
          const reader = observeLocalStatus(element.current, api, sessionId, projectId, context, setView);
          controller.current = reader;
          return () => { reader.dispose(); controller.current = null; };
        }, [sessionId, projectId]);
        useEffect(() => {
          if (expanded && view.status?.phase === 'paused') close();
        }, [expanded, view.status?.phase]);
        if (projectId === null) return null;
        const { failure, working, status, plan } = view;
        const { phase, counts, scan, revision, job, statusKey, primaryAction } = status ?? {};
        const code = status?.error?.code ?? status?.code;
        const active = job?.phase === 'running';
        const paused = phase === 'paused';
        const ready = ['watching', 'ready', 'waiting'].includes(phase);
        const offline = disconnected || statusKey === 'disconnected' || code === 'PROJECT_NOT_AVAILABLE';
        const scanActive = checking(scan);
        const scanning = !paused && (view.manual || scanActive);
        // A new manual request can briefly retain the previous idle or failed snapshot.
        const checkStage = scanActive && checkStages.has(status.checkStage) ? status.checkStage
          : scan?.phase === 'queued' ? 'queued' : 'scanning';
        const queued = scanning && checkStage === 'queued';
        const failed = !scanning && (view.checkFailed || scan?.phase === 'failed' || code === 'CHECK_FAILED');
        const outdated = Boolean(failure || scanning || failed || scan?.outdated);
        const canUpload = !offline && !outdated && !locked && !working && eligible(status) && !!counts;
        const canToggle = revision && !['DISABLED', 'WATCH_DISABLED'].includes(code);
        const time = new Date(status?.lastScan ?? NaN);
        const request = (method, value) => {
          if (method === 'chooseMethod') setFilters({ paths: filters.paths });
          if (method === 'publishPlan') setFilters(plan?.draft || plan?.folderDraft ? { paths: filters.paths } : {});
          return controller.current?.request(method, value);
        };
        const button = (label, click, { glyph, ...options } = {}) => h('button', { type: 'button', className: 'aps-btn',
          disabled: Boolean(locked || working), onClick: click, ...options }, glyph && icon(glyph), label);
        const action = (label, method, value, options) => button(label, () => void request(method, value), {
          disabled: Boolean(locked || working || (active && method !== 'publishCancel' && !watchActions.has(method))),
          glyph: { pauseWatch: 'pause', resumeWatch: 'play', publishPlan: 'upload', publishConfirm: 'upload',
            retry: 'retry', checkNow: 'refresh', autoStatus: 'refresh', publishCancel: 'close' }[method],
          ...options,
        });
        const checkLabel = t(view.manual ? 'checkingNow' : 'checkNow');
        const check = checkable(status) && !plan && iconButton('refresh', checkLabel,
          () => void request('checkNow', revision), !!(working || locked || view.manual || active));
        const openReview = (initialKind) => {
          const target = { route: { sessionId, projectId, revision: bindingRevision, scopeKey: status.scopeKey },
            initialKind, directoryRevision };
          setOpenFailed(!api.openWorkspace(target));
        };
        const showFirst = canUpload && counts.unpublished > 0 && !plan;
        const showReview = ready && counts;
        const local = status?.localChanges;
        const link = { className: 'aps-btn aps-plain aps-link' };
        const entry = (kind, label, count, style = link) => button(count == null ? t(label) : `${t(label)} ${count}`,
          () => openReview(kind), style);
        const showRetry = canUpload && counts.failed > 0 && status.canRetryUpload && !plan;
        let primary;
        if (!plan && !working && (!active || paused) && !scanning) {
          if (failure) primary = action(t('reread'), 'autoStatus', undefined, main);
          else if (paused) primary = action(t('resumeWatch'), 'resumeWatch', revision, main);
          else if (failed && checkable(status)) primary = action(t('retry'), 'checkNow', revision, main);
          else if (primaryAction === 'settings' && openSettings) primary = button(t('setup'), openSettings, main);
          else if (primaryAction === 'change' && changeProject) primary = button(t('change'), changeProject, main);
          else if (primaryAction === 'refresh' && reconnect) primary = button(t('reconnect'), reconnect, main);
          else if (primaryAction === 'retry') primary = action(t('retry'), 'retry', undefined, main);
          else if (primaryAction === 'checkNow') primary = action(t('retry'), 'checkNow', revision, main);
          else if (offline && reconnect) primary = button(t('reconnect'), reconnect, main);
        }
        const taskLabel = view.lastAction === 'publishPlan' ? 'previewBusy' : 'working';
        const stateText = failure ?? (working ? taskLabel : queued ? 'checkQueued' : scanning ? 'detecting'
          : failed ? 'checkFailed' : paused ? 'paused' : phase === 'error' ? 'needsAttention' : phase ?? 'readingStatus');
        const problem = code === 'AUTH_FAILED' ? 'authExpired' : code === 'TOKEN_MISSING' ? 'tokenMissing'
          : code === 'PROJECT_NOT_AVAILABLE' ? 'unavailable' : offline ? 'localOnly'
          : statusKey === 'error' && !failed ? issues.get(code) ?? 'failed' : null;
        const remoteUnchecked = status?.remoteCheck === 'unavailable';
        const diagnostic = details && status && h(Diagnostics, { sessionId, t, status, close: () => setDetails(false) });
        const upload = plan && uploadPreview(view, action, request, canUpload, filters, setFilters);
        if (expanded && showReview && status.scopeKey !== route.scopeKey) return h('p', { role: 'alert' }, t('noticeInvalid'));
        const fromNotice = expanded && route.signature !== undefined;
        // Daily-only notices do not specify a tab. Choose once, not on each live update.
        if (fromNotice && showReview && !initialKind) noticeKind.current ??= noticeKindFor(status);
        if (expanded && showReview) return h('div', { className: 'apx-stage' },
          !plan && working && h('div', { className: 'aps-stack', role: 'status' }, t(taskLabel), progress(t(taskLabel))),
          !plan && !working && uploadWarning(view),
          h(ChangeSection, { sessionId, projectId, status, t, initialKind: initialKind ?? noticeKind.current ?? 'local', fromNotice, workspaceState,
            localWarning: localWarning(local, t),
            mappingLocked: failure ? 'statusFailed' : working || active ? 'SYNC_BUSY' : false,
            focusId: route.focusId, offline: Boolean(offline || failure), disabled: Boolean(plan || working || active || outdated),
            refresh: () => void request('autoStatus'), manual: view.manual, checkFailed: failed, outdated,
            scanStage: scanning ? checkStage : null,
            uploadFeedback: () => !plan && uploadStatus(view, action),
            check: checkable(status) ? () => void request('checkNow', revision) : undefined,
            onPause: canToggle ? () => void request('pauseWatch', revision) : undefined,
            onFirstPublish: showFirst ? () => void request('publishPlan', false) : undefined,
            onDiagnostics: () => setDetails(true),
          }), diagnostic, upload);
        const caution = failed || failure || phase === 'error' || problem;
        const healthy = ready && phase !== 'waiting' && !caution && !scanning && !working;
        return h('div', { className: 'aps-status aps-stack', 'aria-busy': Boolean(working) },
          h('div', { className: 'aps-line aps-split' },
            h('div', { className: 'aps-state', role: 'status' },
              h('strong', { className: healthy ? 'aps-good' : undefined },
                icon(caution ? 'alert' : paused ? 'pause' : healthy ? 'activity' : 'clock', 14), t(stateText)),
              !outdated && !paused && Number.isFinite(time.getTime()) && h('time', { dateTime: time.toISOString(),
                title: time.toLocaleString() }, ' · ', lastCheckText(t, time, ctx.locale.getSnapshot?.().active))), check),
          !active && (scanning && !working && !failure ? checkProgress(checkStage, 'scan')
            : (working || preparing.has(phase)) && progress(t(stateText))),
          queued && queueReasons.has(scan.queueReason) && h('p', muted, t(queueReasons.get(scan.queueReason))),
          problem && !(remoteUnchecked && problem === 'localOnly') && h('p', { className: 'aps-note aps-warn', role: 'alert' },
            t(problem), phase === 'error' && status.diagnostic && ' ' + diagnosticText(status.diagnostic, t)),
          !plan && !active && !paused && !outdated && status?.checkReport && h('p', {
            className: 'aps-note' + (status.checkReport.error || status.checkReport.pending || status.checkReport.unverified ? ' aps-warn' : ''), role: 'status',
          }, new Date(status.checkReport.checkedAt).toLocaleTimeString(), ' · ', status.checkReport.error ? t(status.checkReport.error)
            : [`${t('checkRecovered')} ${status.checkReport.recovered}`, `${t('checkPending')} ${status.checkReport.pending}`,
              status.checkReport.unverified && `${t('checkContracts')} ${status.checkReport.unverified}`].filter(Boolean).join(' · ')),
          !plan && !scanning && !failed && !status?.checkReport && remoteUnchecked && h('p', { className: 'aps-note aps-warn', role: 'status' }, t('remoteUnchecked')),
          outdated && counts && h('p', muted, t('outdated')),
          paused && h('p', muted, t('pauseHint')),
          primary,
          !plan && !active && showReview && h('div', { className: 'aps-summary', 'aria-live': 'polite' },
            entry('local', 'localChanges', local?.total, { ...(!primary && main), glyph: 'activity' }),
            local?.code && h('p', { className: 'aps-note aps-warn' }, localWarning(local, t)),
            h('div', { className: 'aps-line aps-shortcuts' },
              entry('sync', 'toSync', counts.sync), entry('issues', 'issues', counts.issues), entry('catalog', 'catalog', counts.catalog))),
          !plan && !active && !outdated && showReview && counts.unpublished > 0 && h('div', { className: 'aps-note' },
            h('div', { className: 'aps-line aps-split' },
              h('strong', null, t('initialTitle', { count: counts.unpublished })),
              showFirst && action(t('reviewPublish'), 'publishPlan', false, link)),
            showFirst && check && !scanning && status.remoteCheck !== 'checked' && h('small', null, t('initialCheck'))),
          counts?.failed > 0 && !status.canRetryUpload && !outdated && !active && !plan && showReview
            && entry('issues', 'checkDeletions'),
          !plan && uploadWarning(view), upload || uploadStatus(view, action),
          !expanded && !plan && h('details', { className: 'aps-more', ref: menu, onKeyDown(event) {
            if (event.key === 'Escape') { event.stopPropagation(); menu.current.open = false; menu.current.querySelector('summary').focus(); }
          } }, disclosure(t('more'), 'more'),
            h('div', { className: 'aps-actions', onClick(event) {
              if (event.target.closest('button')) { menu.current.open = false; menu.current.querySelector('summary').focus(); }
            } },
              showRetry && action(t('retryPlan'), 'publishPlan', true),
              showReview && button(t('syncHistory'), () => openReview('history'), { glyph: 'history' }),
              showReview && status.scopeKey && button(t('folderMappings'), () => openReview('folders'), { glyph: 'folder' }),
              counts && button(t('details'), () => setDetails(true), { glyph: 'activity' }),
              canToggle && !paused && action(t(phase === 'initializing' ? 'cancelInit' : 'pauseWatch'), 'pauseWatch', revision),
              children)),
          diagnostic,
          openFailed && h('p', { className: 'aps-note aps-error', role: 'alert' }, t('openFailure')));
      }

      // The session panel can unmount when the sidebar enters fullscreen. Each host owns its reader.
      const workspaces = new Map();
      function workspaceFor(route) {
        const { sessionId, projectId, revision, scopeKey } = route;
        const key = JSON.stringify([projectId, revision, scopeKey]);
        const previous = workspaces.get(sessionId);
        const state = previous?.key === key ? previous : { key };
        workspaces.delete(sessionId);
        workspaces.set(sessionId, state);
        if (workspaces.size > 24) workspaces.delete(workspaces.keys().next().value);
        return state;
      }

      function WorkspaceHost({ target, close }) {
        const element = useRef(null);
        const [invalid, setInvalid] = useState(false);
        const { route, expired, directoryRevision, initialKind = route?.signature === undefined ? 'local' : undefined } = target;
        return h('div', { ref: element, className: 'apifox-session-picker apx-host' },
          h('style', null, (api.uiCss ?? '') + css),
          h('div', { className: 'aps-line aps-split aps-bar' },
            h('div', { className: 'aps-line' }, icon('layers', 18), h('strong', { className: 'aps-title' }, t('title')),
              route && h('span', { className: 'aps-tag' }, `#${route.projectId}`)),
            iconButton('close', t('closeNotice'), close)),
          expired && h('p', { className: 'aps-note', role: 'status' }, t('noticeExpired')),
          (!route || invalid) ? h('p', { role: 'status' }, t('noticeInvalid')) : h(LocalStatus, {
            sessionId: route.sessionId, projectId: route.projectId, bindingRevision: route.revision, directoryRevision,
            reload: ({ bindingChanged }) => { if (bindingChanged) setInvalid(true); },
            element, t, expanded: true, route, initialKind, close, workspaceState: workspaceFor(route),
          }));
      }


      const kind = 'apifox-docs-workspace';
      const tabId = 'dsh-apifox-docs/workspace';
      const tabSlot = 'sidebar.right.pane.tab';
      function WorkspaceTab({ sessionId, useTabInfo }) {
        const { tab } = useTabInfo();
        const target = tab.navigation?.params;
        if (!tab.visible) return null;
        if (target?.route?.sessionId !== sessionId) return h('p', { role: 'alert' }, t('noticeInvalid'));
        return h(WorkspaceHost, { key: tab.navigation.revision, target, close: () => {
          ctx.sidebarRight.exitFullscreen();
          tab.actions.close();
        } });
      }
      const removeTab = ctx.sidebarRightTabs.register({ id: tabId, kind, title: () => t('changes') });
      const removePane = ctx.slots.inject(tabSlot, () =>
        ctx.slots.register({ name: tabSlot, key: tabId }, WorkspaceTab));
      api.openWorkspace = (target) => {
        const sidebar = ctx.sidebarRight;
        if (!target.route || sidebar.mounted.getSnapshot() !== target.route.sessionId) return false;
        try {
          sidebar.openContent(kind, target, { key: 'apifox-docs', destination: 'sidebar' });
          sidebar.enterFullscreen();
          return true;
        } catch { return false; }
      };

      function Picker({ sessionId, t, renderFactorySlot }) {
        const [snapshot, setSnapshot] = useState(null);
        const [editor, setEditor] = useState(null);
        // null permits a suggested default. An explicit empty selection must stay empty.
        const [candidate, setCandidate] = useState(null);
        const [suggestions, setSuggestions] = useState(null);
        const matchRequest = useRef(null);
        const [query, setQuery] = useState('');
        const [pending, setPending] = useState('loading');
        const [notice, setNotice] = useState(null);
        const active = useRef(null);
        const element = useRef(null);
        const draftMode = useRef('directory');
        const [focusAfterCancel, setFocusAfterCancel] = useState(null);
        const binding = snapshot?.binding ?? null;
        const temporary = binding?.source === 'session-override';
        const candidateId = snapshot?.candidateId ?? null;
        const revision = binding?.revision ?? null;
        const directoryRevision = snapshot?.directoryBinding?.revision ?? null;

        function resetEditor() {
          draftMode.current = 'directory';
          setEditor(null);
          setCandidate(null);
          setQuery('');
        }

        async function recommend(source) {
          if (!source.ok || !source.connected || !source.candidateId || !source.projects.length
            || matchRequest.current?.source === source) return;
          const request = { source };
          matchRequest.current = request;
          setSuggestions({ notice: 'matchingProject' });
          try {
            const result = await api.recommend({ sessionId, candidateId: source.candidateId });
            if (matchRequest.current === request) setSuggestions(result?.ok ? projectSuggestions(result, source) : { notice: 'matchFailed' });
          } catch {
            if (matchRequest.current === request) setSuggestions({ notice: 'matchFailed' });
          }
        }

        function choose(value) {
          matchRequest.current = null;
          setCandidate(value);
        }

        async function run(action, values = {}) {
          if (active.current !== null) return;
          matchRequest.current = null;
          setSuggestions(null);
          const request = {};
          active.current = request;
          const writing = action === 'bind';
          const switching = action === 'selectRoot';
          setPending(writing ? 'saving' : switching ? 'discovering' : action === 'refresh' ? 'refreshing' : 'loading');
          setNotice(null);
          try {
            const result = await api[action]({ sessionId, ...values });
            if (active.current !== request) return;
            const complete = Array.isArray(result?.projects) && Object.hasOwn(result, 'binding');
            const failure = errors.get(result?.code) ?? 'error';
            if (!complete) {
              setNotice({ key: failure, error: true, stale: true });
              return;
            }
            setSnapshot(result);
            if (!result.binding || (editor === 'directory' && !writing)) void recommend(result);
            const rootChanged = snapshot && result.candidateId !== candidateId;
            const pauseChanged = binding && result.binding?.id === binding.id && result.binding.source === binding.source
              && result.binding.paused !== binding.paused;
            const changed = snapshot && ((result.directoryBinding?.revision ?? null) !== directoryRevision
              || (!pauseChanged && (result.binding?.revision ?? null) !== revision));
            if (writing && result.bindingSaved) {
              resetEditor();
              const key = values.mode === 'restore' ? 'restored' : values.mode === 'session-override' ? 'switched'
                : values.projectId === null ? 'removed' : 'saved';
              setNotice({ key, warning: result.ok ? null : failure });
              return;
            }
            if (rootChanged || (switching && result.ok)) resetEditor();
            else if (changed || result.code === 'BINDING_CHANGED') {
              // An override draft must never become a new directory default after an unlink.
              if (!result.binding && draftMode.current === 'session-override') resetEditor();
              else setEditor(null);
            }
            if (!result.ok) setNotice({ key: failure, error: true });
            else if (changed && !switching) setNotice({ key: 'conflict', error: true });
          } catch {
            // A lost response can follow a successful write. Keep the draft and reload before retrying.
            if (active.current === request) setNotice({ key: 'hostFailure', error: true, stale: true });
          } finally {
            if (active.current === request) {
              active.current = null;
              setPending(null);
            }
          }
        }

        useEffect(() => {
          void run('overview');
          return () => { active.current = null; matchRequest.current = null; };
        }, []);

        const busy = pending !== null;
        const locked = busy || notice?.stale === true;
        const connected = snapshot?.connected === true;
        const candidates = snapshot?.candidates ?? [];
        const root = binding?.localRoot ?? candidates.find((item) => item.id === candidateId)?.root;
        const otherRoots = candidates.filter((item) => item.id !== candidateId);
        const chooseRoot = !candidateId || editor === 'root';
        const blocked = ['BINDING_CORRUPT', 'PROJECT_ROOT_INVALID', 'DISCOVERY_LIMIT'].includes(snapshot?.code);
        const choosing = editor === 'directory' || editor === 'session-override';
        const mode = editor === 'session-override' || editor === 'restore' ? editor : 'directory';
        const bind = (projectId) => void run('bind', {
          projectId, previousProjectId: binding?.id ?? null, mode, revision, candidateId,
        });
        const glyphs = { change: 'edit', switchProject: 'arrowUpDown', setup: 'settings', refresh: 'refresh', changeRoot: 'folder',
          remove: 'unlink', confirmRemove: 'unlink', restore: 'back', confirmRestore: 'check', chooseProject: 'link', reconnect: 'retry' };
        const button = (key, click, disabled = locked, autoFocus = false, style = '') => h('button', {
          type: 'button', disabled, autoFocus, 'data-initial': autoFocus || undefined, onClick: click,
          className: `aps-btn ${['remove', 'confirmRemove'].includes(key) ? 'aps-danger' : style}`,
        }, glyphs[key] && icon(glyphs[key]), t(key));
        const begin = (value) => {
          if (value === 'directory' || value === 'session-override') {
            if (draftMode.current !== value) resetEditor();
            draftMode.current = value;
            if (value === 'directory' && candidate === null) void recommend(snapshot);
          }
          setFocusAfterCancel(null);
          setEditor(value);
        };
        const edit = (key, value) => button(key, () => begin(value), locked, focusAfterCancel === value);
        const closing = () => { if (!busy) { setFocusAfterCancel(editor); resetEditor(); } };
        const back = editor && button('back', closing, busy, editor === 'remove' || editor === 'restore');
        const refresh = () => void run('refresh');
        const refreshButton = button('refresh', refresh, busy);
        const feedback = (pending || notice) && h('p', { className: notice?.error ? 'aps-note aps-error' : 'aps-text aps-muted',
          role: notice?.error ? 'alert' : 'status' }, t(pending ?? notice.key));
        const foot = (...actions) => h('footer', { className: 'aps-foot' },
          busy && progress(t(pending)), (busy || notice?.error) && feedback, ...actions);
        const location = root && h('div', { className: 'aps-stack aps-data' }, rows({
          root: root === '.' ? t('folderHere') : root, ...(binding && { fromProject: optionLabel(binding) }),
          ...(editor === 'restore' && { afterRestore: snapshot.directoryBinding ? optionLabel(snapshot.directoryBinding) : t('unbound') }),
        }));

        function projectEditor() {
          const search = query.trim().toLowerCase();
          const matches = !search && mode === 'directory' ? suggestions : null;
          const ranked = matches?.ranked ?? [];
          const cards = ranked.filter((item) => item.confidence !== 'low' && item.reasons.length).slice(0, 3);
          const previous = ranked.find((item) => item.reasons.includes('matchHistory'));
          if (previous && cards.length === 3 && !cards.includes(previous)) cards[2] = previous;
          const priority = new Set(ranked.map(({ project }) => project.id));
          const projects = [...ranked.map(({ project }) => project), ...snapshot.projects.filter((p) => !priority.has(p.id))];
          const matching = projects.filter((project) => optionLabel(project).toLowerCase().includes(search));
          const value = candidate ?? matches?.value ?? '';
          const selected = matching.find((project) => String(project.id) === value);
          const override = mode === 'session-override';
          const confirm = override ? 'confirmSwitch' : binding ? 'confirmChange' : 'confirmBind';
          return h(Dialog, { title: t(!binding ? 'bind' : override ? 'switchProject' : 'change'), glyph: 'link', busy, close: closing },
            h('div', { className: 'aps-body' },
              h('div', { className: 'aps-stack' }, location, h('p', muted, t(override ? 'temporaryHint' : 'folderHint'))),
              h('div', { className: 'aps-stack' },
                h('div', { className: 'aps-line aps-split' }, h('strong', null, t('project')),
                  h('span', { ...muted, role: 'status' }, t('projectCount', { count: matching.length }))),
                h('div', { className: 'aps-line' },
                  searchField(t('search'), t('searchHint'), query, next => {
                    setQuery(next);
                    const keep = candidate && selected && optionLabel(selected).toLowerCase().includes(next.trim().toLowerCase());
                    choose(keep ? candidate : '');
                  }, { disabled: busy, 'data-initial': true }),
                  iconButton('refresh', t('refresh'), refresh, busy)),
                h('select', { 'aria-label': t('project'), className: 'aps-input', title: selected && optionLabel(selected),
                  value: selected ? value : '', disabled: busy || matching.length === 0,
                  // A native select may already be open before its change event arrives.
                  onFocus: () => { matchRequest.current = null; if (matches?.notice) setSuggestions(null); },
                  onChange: event => choose(event.target.value),
                }, h('option', { value: '' }, t('choose')),
                ...matching.map(project => h('option', { key: project.id, value: String(project.id) }, optionLabel(project)))),
                matching.length === 0 && h('p', { ...muted, role: 'status' }, t(projects.length === 0 ? 'empty' : 'noMatch'))),
              matches?.notice && matchRequest.current && h('p', { ...muted, role: 'status' }, t(matches.notice)),
              cards.length > 0 && h('div', { className: 'aps-stack', role: 'group', 'aria-label': t('suggestedProjects') },
                h('strong', null, t('suggestedProjects')),
                matches.ambiguity && h('p', muted, t('similarProjects')),
                ...cards.map(({ project, reasons }) => h('button', {
                  type: 'button', key: project.id, className: 'aps-btn aps-match', disabled: locked,
                  'aria-pressed': selected?.id === project.id, onClick: () => choose(String(project.id)),
                }, h('span', null, optionLabel(project), h('small', muted, reasons.slice(0, 2).map(reason => t(reason)).join(' · '))),
                selected?.id === project.id && icon('check')))),
              binding && h('p', { className: 'aps-note aps-warn' }, t('cancelHint'))),
            foot(selected && h('span', { className: 'aps-root aps-muted', title: optionLabel(selected),
              style: { marginInlineEnd: 'auto' } }, optionLabel(selected)), back,
            h('button', { ...main, type: 'button', disabled: locked || !selected || selected.id === binding?.id,
              onClick: () => { choose(value); bind(selected.id); },
            }, icon('check'), t(confirm))));
        }

        const openSettings = () => begin('settings');
        const closeSettings = () => { resetEditor(); refresh(); };
        const primary = (key, onClick) => button(key, onClick, locked, false, 'aps-main');
        const settingsHint = h('p', muted, t('settingsPath'));
        const settings = editor === 'settings' && h(Dialog, { title: t('title'), glyph: 'settings', size: 'aps-settings', close: closeSettings },
          h('div', { className: 'aps-body' },
            renderFactorySlot?.('settings.section.view', { id: 'apifox-docs', close: closeSettings }, { fallback: settingsHint }) ?? settingsHint));
        const projectActions = h('div', { className: 'aps-actions' },
          binding && connected && edit('switchProject', 'session-override'),
          binding && !temporary && connected && edit('change', 'directory'),
          otherRoots.length > 0 && edit('changeRoot', 'root'),
          refreshButton, button('setup', openSettings),
          binding && (temporary ? edit('restore', 'restore') : edit('remove', 'remove')));
        const chooseFolder = h('div', { className: 'aps-stack' },
          h('strong', null, t(otherRoots.length ? 'select' : 'noProject')),
          h('div', { className: 'aps-actions aps-list' }, ...otherRoots.map(({ id, root, framework }) => h('button', {
            className: 'aps-btn', type: 'button', key: id, disabled: locked, onClick: () => void run('selectRoot', { candidateId: id }),
          }, icon('folder'), [root, framework].filter(Boolean).join(' · ')))), !editor && refreshButton);
        const editing = editor && editor !== 'settings';
        const linkDialog = editing && (choosing && connected && !blocked ? projectEditor()
          : h(Dialog, { title: t(editor === 'root' ? 'changeRoot' : choosing ? 'bind' : editor),
            glyph: editor === 'root' ? 'folder' : editor === 'remove' ? 'unlink' : 'link', busy, close: closing },
          editor === 'root' || choosing
            ? h('div', { className: 'aps-body' }, editor === 'root' ? chooseFolder : h('p', muted, t('refreshHint')))
            : h('div', { className: 'aps-body' }, location, h('p', { className: 'aps-note aps-warn' }, t(editor === 'remove' ? 'removeHint' : 'cancelHint'))),
          foot((editor === 'root' || choosing || notice?.stale) && refreshButton, back,
            binding && ['remove', 'restore'].includes(editor) && primary(editor === 'remove' ? 'confirmRemove' : 'confirmRestore', () => bind(null)))));
        const needsSettings = ['TOKEN_MISSING', 'AUTH_FAILED'].includes(snapshot?.code);
        const setupAction = needsSettings ? primary('setup', openSettings) : primary('reconnect', refresh);
        const unbound = snapshot && !binding && !editing && !blocked && !notice?.stale && (
          !connected ? setupAction : chooseRoot ? chooseFolder : h('div', { className: 'aps-stack' },
            h('p', muted, t('folderHint')), primary('chooseProject', () => begin('directory')),
            h('details', { className: 'aps-more' }, disclosure(t('more'), 'more'),
              h('div', { className: 'aps-actions' }, edit('switchProject', 'session-override'), projectActions))));
        return h('div', { ref: element, className: 'apifox-session-picker aps-picker', 'aria-busy': busy },
          h('style', null, (api.uiCss ?? '') + css),
          (binding || root) && h('div', { className: 'aps-line' },
            h('span', { className: 'aps-chip' }, icon(binding ? 'box' : 'folder', 18)),
            h('div', { className: 'aps-project' },
              h('strong', { className: 'aps-title', title: binding ? optionLabel(binding) : root },
                binding ? binding.name || `#${binding.id}` : t('unbound')),
              h('div', { className: 'aps-caption' },
                binding?.name && h('span', null, `#${binding.id}`),
                root && icon('folder', 14),
                root && h('span', { className: 'aps-root', title: root }, root === '.' ? t('folderHere') : root.split(/[\\/]/).at(-1))),
              temporary && h('span', { className: 'aps-tag' }, t('temporary')))),
          !editing && feedback, notice?.warning && h('p', muted, t(notice.warning)),
          busy && !editing && progress(t(pending)),
          (blocked || notice?.stale || (!snapshot && !busy) || (!connected && !binding && needsSettings)) && !editing && refreshButton,
          unbound,
          candidateId && !blocked && h(LocalStatus, {
            key: JSON.stringify([candidateId, binding?.id, revision]), sessionId, projectId: binding?.id ?? null,
            bindingRevision: revision, directoryRevision, reload: () => void run('overview'), element, t,
            openSettings, reconnect: refresh, changeProject: () => begin(temporary ? 'session-override' : 'directory'),
            disconnected: !connected || !!snapshot.code || binding?.available === false, locked,
          }, projectActions),
          linkDialog, settings);
      }

      function SessionPicker({ sessionId, t: translate, renderFactorySlot }) {
        return h(Picker, { key: sessionId, sessionId, t: translate, renderFactorySlot });
      }

      function PendingCount({ sessionId }) {
        const [count, setCount] = useState(0);
        const [stale, setStale] = useState(false);
        useEffect(() => {
          let disposed = false, sequence = 0;
          async function refresh() {
            const ticket = ++sequence;
            try {
              const state = await api.autoStatus({ sessionId });
              if (disposed || sequence !== ticket) return;
              if (state?.ok === false) { setStale(true); return; }
              setCount(state?.counts?.pending ?? 0);
              setStale(Boolean(state?.scan?.outdated));
            } catch { if (!disposed && sequence === ticket) setStale(true); }
          }
          const unsubscribe = api.subscribeStatus?.(sessionId, refresh);
          void refresh();
          return () => { disposed = true; unsubscribe?.(); };
        }, [sessionId]);
        const label = `${t('pending')} ${count}${stale ? ' · ' + t('outdated') : ''}`;
        return count > 0 ? h('span', { title: label, 'aria-label': label }, count, stale && ' *') : null;
      }

      const id = 'apifox-docs-project';
      const removeBody = ctx.slots.inject(section, () => ctx.slots.register({
        name: section, id, order: 40, label: () => t('title'), locale,
      }, SessionPicker));
      const actionsSlot = section + '.actions';
      const removeCount = ctx.slots.inject(actionsSlot, () => ctx.slots.register({
        name: actionsSlot, key: id, locale,
      }, PendingCount));
      return () => {
        removeCount?.(); removeBody?.(); removePane?.(); removeTab?.(); workspaces.clear();
        delete api.openWorkspace;
      };
    }

    return { registerSessionPicker, validEditor };
  },
});
