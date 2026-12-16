window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.session-picker.js',
  factory() {
    const section = 'conversation.session.panel.section';
    const locale = 'session.apifoxDocs';
    const copy = {
      title: ['Apifox 文档', 'Apifox Docs'],
      noticeExpired: ['这些变化已处理或已更新，请查看当前清单。', 'These changes were handled or updated. Review the current list.'],
      noticeInvalid: ['项目或会话已变化，原提醒已失效。', 'The project or session changed. This alert has expired.'],
      closeNotice: ['关闭', 'Close'],
      changes: ['变更工作台', 'Review changes'],
      refreshList: ['重新扫描', 'Rescan'],
      filter: ['变更类型', 'Change type'],
      searchChanges: ['搜索接口', 'Search endpoints'],
      all: ['全部变更（含待确认）', 'All incl. uncertain'],
      matches: ['匹配接口', 'Matches'],
      checkRemote: ['请先在 Apifox 核对上次操作结果。', 'Check the last result in Apifox before retrying.'],
      checkUncertain: ['请核对接口和扫描范围后重新扫描。', 'Check the endpoint and scan scope, then rescan.'],
      added: ['新增', 'Added'],
      modified: ['修改', 'Modified'],
      removedEndpoint: ['本地已移除', 'Removed locally'],
      selectPage: ['全选本页', 'Select page'],
      selectSafe: ['全选本页修改项', 'Select modified on page'],
      clearPage: ['取消本页选择', 'Deselect page'],
      selected: ['跨页已选', 'Selected across pages'],
      clearSelection: ['清空选择', 'Clear selection'],
      previous: ['上一页', 'Previous'],
      next: ['下一页', 'Next'],
      emptyList: ['没有匹配的接口。', 'No matching endpoints.'],
      loadingChanges: ['正在读取变更…', 'Loading changes…'],
      listError: ['无法读取变更，请重新扫描。', 'Could not load changes. Rescan to try again.'],
      staleSelection: ['以下接口已变更或处理，已取消勾选', 'Deselected changed or processed endpoints'],
      mixed: ['请分开选择不同操作的接口。', 'Select endpoints for one operation at a time.'],
      limitSelection: ['最多可选择 5000 项。', 'Select up to 5,000 endpoints.'],
      detail: ['查看差异', 'Show changes'],
      hideDetail: ['收起差异', 'Hide changes'],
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
      local: ['本地基准', 'Local baseline'],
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
      unpublished: ['待首次发布', 'Unpublished'],
      synced: ['已确认同步', 'Synced'],
      pending: ['待处理', 'Pending'],
      changed: ['日常变更', 'Changes'],
      ignored: ['已忽略', 'Ignored'],
      failedCount: ['操作失败', 'Failed'],
      uploadFailures: ['上传失败', 'Upload failures'],
      preview: ['预览首次上传', 'Preview initial upload'],
      retryPlan: ['预览上传重试', 'Preview failed uploads'],
      checkDeletions: ['请在变更工作台核对删除失败的接口。', 'Check failed deletions in Review changes.'],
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
      invalidSpec: ['文档格式校验失败，请检查接口定义。', 'Document validation failed. Check the endpoint definitions.'],
      cancelRisk: ['取消后，已发送的请求仍可能生效。', 'Cancelling cannot undo sent requests.'],
      lastCheck: ['上次检测', 'Last checked'],
      justChecked: ['刚刚检查', 'Checked just now'],
      checkNow: ['立即检查', 'Check now'],
      checkingNow: ['检查中…', 'Checking…'],
      detecting: ['正在检测改动…', 'Checking for changes…'],
      checkQueued: ['已加入检查队列', 'Check queued'],
      scanLimit: ['等待其他项目检查完成', 'Waiting for other projects to finish'],
      waitingDirectory: ['正在等待可用的目录监听名额', 'Waiting for an available folder watcher'],
      checkFailed: ['检查失败，请重试。', 'Check failed. Try again.'],
      outdated: ['上次结果可能已过期', 'Previous results may be out of date'],
      foundOne: ['发现 1 个待处理改动', '1 pending change'],
      found: ['发现 {count} 个待处理改动', '{count} pending changes'],
      retry: ['重试', 'Retry'],
      reread: ['重新读取状态', 'Reload status'],
      working: ['正在处理…', 'Working…'],
      unavailableStatus: ['暂时无法读取本地状态。', 'Local status unavailable.'],
      noProject: ['未找到受支持的 PHP 项目，请检查会话工作目录。', 'No supported PHP project found. Check the session folder.'],
      incomplete: ['部分源码无法读取或解析，未建立新基准。', 'Some source files could not be read or parsed. No new baseline was created.'],
      corrupt: ['基准文件无效，已保留原文件。请检查后重试。', 'Invalid baseline. Check the original file before retrying.'],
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
      current: ['目录默认项目', 'Folder default'],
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
      project: ['选择项目', 'Choose a project'],
      choose: ['请选择', 'Select a project'],
      empty: ['没有可访问的项目。', 'No accessible projects.'],
      noMatch: ['没有匹配的项目。', 'No matching projects.'],
      refresh: ['刷新项目', 'Refresh projects'],
      damaged: ['目录绑定文件已损坏或版本不受支持。原文件已保留，请检查文件后刷新。', 'Folder binding damaged or unsupported. Check the preserved file, then refresh.'],
      invalidRoot: ['项目目录不可用或已移出工作区，请刷新后重新选择。', 'Folder unavailable or outside the workspace. Refresh and choose again.'],
      bindingStorage: ['无法读写目录绑定，请检查本地文件权限和磁盘空间。', 'Cannot access the folder binding. Check permissions and disk space.'],
      tokenMissing: ['请先在 Apifox 文档设置里连接 Apifox。', 'Connect Apifox in the Apifox Docs settings first.'],
      authFailed: ['Apifox 拒绝了当前凭据。请在 Apifox 文档设置检查连接。', 'Apifox rejected the saved credential. Check the connection in the Apifox Docs settings.'],
      inaccessible: ['此项目已不可用。请刷新后重新选择。', 'This project is unavailable. Refresh the list and choose again.'],
      conflict: ['绑定已在别处更改。请核对目录和当前项目后再确认。', 'Binding changed elsewhere. Check the folder and current project before confirming.'],
      forbidden: ['当前连接无权访问此会话的 Apifox 项目。', 'This connection cannot access the session’s Apifox project.'],
      error: ['未能完成操作。请刷新项目后重试。', 'The action could not be completed. Refresh the projects and try again.'],
      hostFailure: ['无法与 DSH 的 Apifox 插件通信。请重新加载插件后刷新。', 'Cannot reach the Apifox plugin in DSH. Reload the plugin and refresh.'],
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
    const css = [
      '.apifox-session-picker { display:grid; gap:8px; min-width:0; }',
      '.apifox-session-picker p { margin:0; overflow-wrap:anywhere; }',
      '.apifox-session-picker label { display:grid; gap:4px; min-width:0; }',
      '.apifox-session-picker :is(input,select,button) { font:inherit; color:inherit; background:var(--dsw-alias-fill-secondary); border:1px solid var(--dsw-alias-separator-primary); border-radius:6px; }',
      '.apifox-session-picker :is(input,select) { width:100%; box-sizing:border-box; min-height:28px; padding:3px 6px; }',
      '.apifox-session-picker button { min-height:28px; padding:3px 6px; cursor:pointer; white-space:normal; overflow-wrap:anywhere; }',
      '.apifox-session-picker__editor { display:grid; min-width:0; gap:8px; }',
      '.apifox-session-picker__editor button:first-child { font-weight:600; }',
      '.apifox-session-picker button:disabled { cursor:default; opacity:.55; }',
      '.apifox-session-picker :is(input,select,button):focus-visible { outline:2px solid var(--dsw-alias-brand-primary, currentColor); outline-offset:2px; }',
      '.apifox-session-picker__actions { display:flex; flex-wrap:wrap; gap:6px; }',
      '.apifox-session-picker__status { color:var(--dsw-alias-label-secondary); }',
      '.apifox-session-picker__local { display:grid; min-width:0; gap:6px; border-top:1px solid var(--dsw-alias-border-l2); padding:8px 0; }',
      '.apifox-session-picker__local dl { margin:0; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:3px 8px; overflow-wrap:anywhere; }',
      '.apifox-session-picker__local dd { margin:0; font-variant-numeric:tabular-nums; text-align:end; }',
      '.apifox-session-picker__local progress { width:100%; height:6px; }',
      '.apifox-session-picker__local button { text-align:start; }',
      '.apifox-session-picker__local summary { cursor:pointer; }',
      '.apifox-session-picker__local details button { display:block; width:100%; margin-top:4px; }',
      '.apifox-session-picker__publish { display:grid; min-width:0; gap:6px; padding:8px; border:1px solid var(--dsw-alias-separator-primary); border-radius:6px; }',
    ].join('');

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
      ['SOURCE_INCOMPLETE', 'sourceIncomplete'], ['CONFIG_MISSING', 'configMissing'], ['NO_ENDPOINTS', 'nothing'],
      ['STORAGE_ERROR', 'storageError'], ['TIMEOUT', 'uploadTimeout'], ['INVALID_RESPONSE', 'responseError'],
      ['LEDGER_WRITE_FAILED', 'storageError'], ['INVALID_OPENAPI', 'invalidSpec'],
    ]);
    const eligible = (status) => ['watching', 'ready'].includes(status?.phase) && status.job?.phase !== 'running';
    const checkable = (status) => ['watching', 'ready'].includes(status?.phase) && Boolean(status.revision);
    const checking = (scan) => ['dirty', 'queued', 'scanning', 'scanningDirty'].includes(scan?.phase);
    const queueReasons = new Map([['scan-limit', 'scanLimit'], ['waiting-directory', 'waitingDirectory']]);

    function lastCheckText(t, time, language) {
      const seconds = Math.floor((Date.now() - time.getTime()) / 1000);
      if (seconds <= 30) return t('justChecked');
      const [unit, size] = seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60]
        : seconds < 86400 ? ['hour', 3600] : ['day', 86400];
      return new Intl.RelativeTimeFormat(language).format(-Math.floor(seconds / size), unit);
    }

    const breakdown = ['unpublished', 'added', 'modified', 'removed', 'failed', 'ignored', 'uncertain'];
    const metricLabels = { total: 'endpoints', removed: 'removedEndpoint', failed: 'failedCount' };

    function observeLocalStatus(element, api, sessionId, projectId, context, publish) {
      let visible = typeof IntersectionObserver === 'undefined';
      let disposed = false;
      let timer;
      let current;
      let status;
      let unsubscribe, manual, checkFailed, readAgain;
      let plan, warning, lastAction, cancelling;
      const render = () => publish({ status, plan, warning, lastAction, cancelling, manual, checkFailed });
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
        if (action === 'dismiss') { plan = null; render(); return; }
        if (action === 'publishConfirm' && (!plan || value !== plan.planId)) return;
        if (watchActions.has(action) && (!value || value !== status?.revision)) return;
        const uploading = action.startsWith('publish');
        if (!reading) { plan = null; warning = null; lastAction = action; }
        clearTimeout(timer);
        const task = { writing: !reading };
        let retryRead = false;
        current = task;
        if (check) {
          manual = true;
          checkFailed = false;
          render();
        } else if (!reading) publish({ status, working: true });
        try {
          const params = reading ? { sessionId } : { sessionId, projectId };
          if (watchActions.has(action) || check) params.revision = value;
          if (action === 'publishPlan') params.retry = value;
          if (action === 'publishConfirm') params.planId = value;
          if (action === 'publishCancel') params.jobId = value;
          const result = await api[action](params);
          if (current !== task) return;
          if (uploading) {
            if (!result?.ok) warning = uploadErrors.get(result?.code) ?? 'uploadFailed';
            else if (action === 'publishPlan') {
              const next = result.plan;
              if (!next?.planId || next.projectId !== projectId || next.retry !== value) warning = 'planChanged';
              else plan = next;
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
          plan = null;
          if (check) { manual = false; checkFailed = true; render(); }
          else if (uploading) { warning = 'hostFailure'; render(); }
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
        observer?.disconnect();
        globalThis.document?.removeEventListener('visibilitychange', update);
      } };
    }

    function optionLabel(project) {
      const name = project.name || `#${project.id}`;
      const team = project.teamName ? ` · ${project.teamName}` : '';
      return project.name ? `${name}${team} (#${project.id})` : `${name}${team}`;
    }

    function registerSessionPicker(ctx, React, api, loadChanges) {
      const { createElement: h, useEffect, useRef, useState } = React;
      ctx.effect(() => ctx.locale.register(locale, dictionaries));
      const t = ctx.locale.bind(locale);

      function uploadPanel(t, view, action) {
        const { status, plan, warning, working } = view;
        const job = status?.job;
        const running = job?.phase === 'running';
        const { unpublished, failed } = status?.counts ?? {};
        const canPreview = eligible(status) && !working;
        const actions = (...children) => h('div', { className: 'apifox-session-picker__actions' }, ...children);
        const rows = (items) => h('dl', null, ...Object.entries(items).flatMap(([key, value]) => [
          h('dt', { key }, t(metricLabels[key] ?? key)),
          h('dd', { key: key + '-value' }, value ?? t('defaultValue')),
        ]));
        const box = { className: 'apifox-session-picker__publish' };
        if (plan) {
          const excluded = Object.fromEntries(Object.entries(plan.excluded).filter(([, value]) => value > 0));
          return h('div', box,
            h('strong', null, t(plan.retry ? 'retryPlan' : 'preview')),
            rows({ destination: `${plan.projectName || 'Apifox'} (#${plan.projectId})`, root: plan.root,
              branch: plan.branch || '—', branchId: plan.branchId, moduleId: plan.moduleId,
              targetEndpointFolderId: plan.targetEndpointFolderId, targetSchemaFolderId: plan.targetSchemaFolderId,
              overwriteBehavior: t(plan.overwriteBehavior), uploadTotal: plan.total }),
            Object.keys(excluded).length > 0 && h('strong', null, t('excluded')),
            Object.keys(excluded).length > 0 && rows(excluded),
            plan.retry && h('p', null, t('risk')),
            plan.total === 0 && h('p', null, t('nothing')),
            actions(action(t('dismiss'), 'dismiss'), plan.total > 0 && action(t('confirm'), 'publishConfirm', plan.planId)));
        }
        const phase = job?.phase === 'failed' ? 'uploadFailed' : job?.phase;
        return [
          warning && h('p', { key: 'warning', role: 'alert' }, t(warning),
            view.lastAction !== 'publishPlan' && ['hostFailure', 'storageError', 'uploadFailed'].includes(warning) && ' ' + t('risk')),
          job && h('div', { ...box, key: job.jobId },
            h('strong', { role: 'status' }, t(phase), ` · ${job.succeeded + job.failed}/${job.total}`),
            running && h('progress', { 'aria-label': t('running'), value: job.succeeded + job.failed, max: job.total }),
            rows({ succeeded: job.succeeded, uploadFailures: job.failed }),
            job.code && uploadErrors.has(job.code) && h('p', null, t(uploadErrors.get(job.code))),
            job.failures?.length > 0 && h('details', null, h('summary', null, t('uploadFailures')),
              ...job.failures.map(({ id, code }) => h('p', { key: id }, id, ' · ', t(uploadErrors.get(code) ?? 'uploadFailed'), ` (${code})`))),
            phase !== 'completed' && h('p', null, t(running ? 'cancelRisk' : 'risk')),
            running && (view.cancelling === job.jobId ? h('p', null, t('cancelling')) : action(t('cancel'), 'publishCancel', job.jobId))),
          canPreview && unpublished > 0 && action(`${t('preview')} (${unpublished})`, 'publishPlan', false),
          canPreview && failed > 0 && (status.canRetryUpload ? action(t('retryPlan'), 'publishPlan', true)
            : h('p', { key: 'checkDeletions' }, t('checkDeletions'))),
        ];
      }

      function ChangeSection({ sessionId, projectId, status, t, refresh, check, manual, outdated, disabled, expanded }) {
        const [open, setOpen] = useState(Boolean(expanded));
        const [module, setModule] = useState(null);
        useEffect(() => {
          if (!open || module?.Panel) return;
          let active = true;
          void loadChanges().then(({ createPanel }) => {
            if (active) setModule({ Panel: createPanel(ctx, React, api, uploadErrors) });
          }).catch(() => { if (active) setModule({ error: true }); });
          return () => { active = false; };
        }, [open]);
        const ready = ['ready', 'watching', 'waiting'].includes(status.phase);
        return h('div', { className: 'apifox-session-picker__local', style: ready ? undefined : { display: 'none' } },
          h('button', { type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) },
            `${open ? '▾' : '▸'} ${t('changes')}`),
          open && !module?.Panel && h('p', { role: 'status' }, t(module?.error ? 'hostFailure' : 'loadingChanges')),
          module?.Panel && h(module.Panel, { sessionId, projectId, status, t, open: open && ready, refresh, check, manual, outdated, disabled }));
      }

      function LocalStatus({ sessionId, projectId, bindingRevision, directoryRevision, reload, element, t, expanded }) {
        const controller = useRef(null);
        const context = useRef(null);
        const [view, setView] = useState({});
        useEffect(() => {
          context.current = { bindingRevision, directoryRevision, reload };
        }, [bindingRevision, directoryRevision, reload]);
        useEffect(() => {
          const reader = observeLocalStatus(element.current, api, sessionId, projectId, context, setView);
          controller.current = reader;
          return () => { reader.dispose(); controller.current = null; };
        }, [sessionId, projectId]);
        if (projectId === null) return null;
        const { failure, working, status } = view;
        const { phase, code, lastCheckedAt } = status ?? {};
        const scan = ['watching', 'ready', 'waiting'].includes(phase) ? status.scan : null;
        const queued = scan?.phase === 'queued';
        const scanning = view.manual || checking(scan);
        const failed = !scanning && (view.checkFailed || scan?.phase === 'failed' || code === 'CHECK_FAILED');
        const outdated = Boolean(failure || scanning || failed || scan?.outdated);
        const phaseKey = queued ? 'checkQueued' : scanning ? 'detecting'
          : phase === 'error' || failed ? 'needsAttention' : phase ?? 'checking';
        const problem = failed ? 'checkFailed' : issues.get(code) ?? (phase === 'error' ? 'failed' : null);
        const canRetry = (phase === 'error' || ['WATCH_START_FAILED', 'WATCH_DEGRADED'].includes(code))
          && !['WATCH_DISABLED', 'STOPPED', 'DISABLED'].includes(code);
        const watchAction = phase === 'paused' ? 'resumeWatch' : 'pauseWatch';
        const canToggle = typeof status?.revision === 'string' && status.revision.length > 0
          && !['DISABLED', 'WATCH_DISABLED'].includes(code);
        const timestamp = lastCheckedAt ?? scan?.lastCompletedAt;
        const time = timestamp != null ? new Date(timestamp) : null;
        const counts = status?.counts;
        const metrics = counts && ['total', 'pending', 'changed', 'synced', ...breakdown.filter((key) => counts[key] > 0)];
        const action = (label, method, value) => h('button', {
          key: `${method}-${value}`, type: 'button',
          disabled: Boolean(working || (method === 'checkNow' && (view.manual || view.plan))
            || (status?.job?.phase === 'running' && method !== 'publishCancel' && !watchActions.has(method))),
          onClick: () => void controller.current?.request(method, value),
        }, label);
        const muted = { className: 'apifox-session-picker__status' };
        return h('div', { className: 'apifox-session-picker__local', 'aria-label': t('local'), role: 'group' },
          h('p', { role: 'status' }, h('strong', null, t('local')), ' · ', t(working ? 'working' : failure ?? phaseKey)),
          queued && queueReasons.has(scan.queueReason) && h('p', muted, t(queueReasons.get(scan.queueReason))),
          (working || scanning || preparing.has(phase)) && h('progress', { 'aria-label': t(working ? 'working' : phaseKey) }),
          problem && h('p', { role: failed ? 'alert' : undefined }, t(problem)),
          outdated && counts && h('p', muted, t('outdated')),
          !outdated && counts?.pending > 0 && h('strong', { role: 'status' },
            t(counts.pending === 1 ? 'foundOne' : 'found', { count: counts.pending })),
          time && Number.isFinite(time.getTime()) && h('p', muted,
            h('time', { dateTime: time.toISOString(), title: time.toLocaleString() },
              outdated ? `${t('lastCheck')} · ${time.toLocaleString()}`
                : lastCheckText(t, time, ctx.locale.getSnapshot?.().active))),
          (canToggle || checkable(status)) && h('div', { className: 'apifox-session-picker__actions' },
            checkable(status) && action(t(view.manual ? 'checkingNow' : 'checkNow'), 'checkNow', status.revision),
            canToggle && action(t(watchAction), watchAction, status.revision)),
          loadChanges && status?.revision && h(ChangeSection, {
            key: status.revision, sessionId, projectId, status, t, expanded,
            disabled: Boolean(working || view.plan || status.job?.phase === 'running'),
            refresh: () => void controller.current?.request(),
            check: checkable(status) ? () => void controller.current?.request('checkNow', status.revision) : undefined,
            manual: view.manual, outdated,
          }),
          metrics && h('dl', null, ...metrics.flatMap((key) => [
            h('dt', { key }, t(metricLabels[key] ?? key)), h('dd', { key: key + '-value' }, counts[key]),
          ])),
          phase === 'paused' && h('p', muted, t('pauseHint')),
          uploadPanel(t, view, action),
          canRetry && action(t('retry'), 'retry'),
          failure && action(t('reread'), 'autoStatus'));
      }

      // Use the same revision checks, selection model and explicit confirmations as the sidebar.
      api.NoticeView = function NoticeView({ target, close }) {
        const element = useRef(null);
        const [invalid, setInvalid] = useState(false);
        const { route, expired, directoryRevision } = target;
        useEffect(() => {
          const dialog = element.current;
          dialog.showModal();
          return () => dialog.close();
        }, []);
        return h('dialog', { ref: element, onClose: close, 'aria-label': t('changes'), style: {
          width: 'min(42rem, 90vw)', maxHeight: '85vh', overflow: 'auto', borderRadius: '12px',
          color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-background-primary, Canvas)',
          border: '1px solid var(--dsw-alias-separator-primary)', whiteSpace: 'normal', textAlign: 'start',
        } }, h('div', { className: 'apifox-session-picker' },
          h('style', null, css),
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
            h('strong', null, t('title'), route && ` · #${route.projectId}`),
            h('button', { type: 'button', onClick: close }, t('closeNotice'))),
          (!route || invalid) ? h('p', { role: 'status' }, t('noticeInvalid')) : [
            expired && h('p', { key: 'stale', role: 'status' }, t('noticeExpired')),
            h(LocalStatus, { key: route.revision, sessionId: route.sessionId, projectId: route.projectId,
              bindingRevision: route.revision, directoryRevision, reload: ({ bindingChanged }) => { if (bindingChanged) setInvalid(true); },
              element, t, expanded: true }),
          ]));
      };

      function Picker({ sessionId, t }) {
        const [snapshot, setSnapshot] = useState(null);
        const [editor, setEditor] = useState(null);
        const [candidate, setCandidate] = useState('');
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
          setCandidate('');
          setQuery('');
        }

        async function run(action, values = {}) {
          if (active.current !== null) return;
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
            const rootChanged = snapshot && result.candidateId !== candidateId;
            const pauseChanged = binding && result.binding?.id === binding.id && result.binding.source === binding.source
              && result.binding.paused !== binding.paused;
            const changed = snapshot && ((result.directoryBinding?.revision ?? null) !== directoryRevision
              || (!pauseChanged && (result.binding?.revision ?? null) !== revision));
            if (writing && (result.bindingSaved ?? result.ok)) {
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
          return () => { active.current = null; };
        }, []);

        const busy = pending !== null;
        const locked = busy || notice?.stale === true;
        const connected = snapshot?.connected === true;
        const candidates = snapshot?.candidates ?? [];
        const root = binding?.localRoot ?? candidates.find((item) => item.id === candidateId)?.root;
        const otherRoots = candidates.filter((item) => item.id !== candidateId);
        const chooseRoot = !candidateId || editor === 'root';
        const blocked = ['BINDING_CORRUPT', 'PROJECT_ROOT_INVALID', 'DISCOVERY_LIMIT'].includes(snapshot?.code);
        const choosing = !binding || editor === 'directory' || editor === 'session-override';
        const mode = editor === 'session-override' || editor === 'restore' ? editor : 'directory';
        const bind = (projectId) => void run('bind', {
          projectId, previousProjectId: binding?.id ?? null, mode, revision, candidateId,
        });
        const button = (key, click, disabled = locked, autoFocus = false) =>
          h('button', { type: 'button', disabled, autoFocus, onClick: click }, t(key));
        const edit = (key, value) => button(key, () => {
          if (value === 'directory' || value === 'session-override') {
            if (draftMode.current !== value) resetEditor();
            draftMode.current = value;
          }
          setFocusAfterCancel(null);
          setEditor(value);
        }, locked, focusAfterCancel === value);
        const actions = (...children) => h('div', { className: 'apifox-session-picker__actions' }, ...children);
        const back = editor && button('back', () => {
          setFocusAfterCancel(editor);
          resetEditor();
        }, busy, editor === 'remove' || editor === 'restore');
        const muted = { className: 'apifox-session-picker__status' };

        function projectEditor() {
          const projects = snapshot.projects;
          const search = query.trim().toLowerCase();
          const matching = projects.filter((project) => optionLabel(project).toLowerCase().includes(search));
          const selected = matching.find((project) => String(project.id) === candidate);
          const override = mode === 'session-override';
          const confirm = override ? 'confirmSwitch' : binding ? 'confirmChange' : 'confirmBind';
          return h('div', { className: 'apifox-session-picker__editor' },
            h('strong', null, t(!binding ? 'bind' : override ? 'switchProject' : 'change')),
            h('p', muted, t(override ? 'temporaryHint' : 'folderHint')),
            h('label', null, t('search'), h('input', {
              type: 'search', value: query, disabled: busy, autoFocus: Boolean(editor),
              onChange: (event) => {
                const next = event.target.value;
                setQuery(next);
                if (selected && !optionLabel(selected).toLowerCase().includes(next.trim().toLowerCase())) setCandidate('');
              },
            })),
            h('label', null, t('project'), h('select', {
              value: selected ? candidate : '', disabled: busy || matching.length === 0,
              onChange: (event) => setCandidate(event.target.value),
            }, h('option', { value: '' }, t('choose')),
            ...matching.map((project) => h('option', { key: project.id, value: String(project.id) }, optionLabel(project))))),
            matching.length === 0 && h('p', muted, t(projects.length === 0 ? 'empty' : 'noMatch')),
            binding && h('p', null, t('cancelHint')),
            actions(button(confirm, () => bind(selected.id), locked || !selected || selected.id === binding?.id), back));
        }

        return h('div', { ref: element, className: 'apifox-session-picker', 'aria-busy': busy },
          h('style', null, css),
          binding && h('p', null, h('strong', null, optionLabel(binding)), ' · ', root),
          !binding && root && h('p', null, h('strong', null, t('root')), ' · ', root),
          temporary && h('p', null, h('strong', null, t('temporary'))),
          temporary && h('p', muted, t('current'), ' · ', snapshot.directoryBinding ? optionLabel(snapshot.directoryBinding) : t('unbound')),
          binding?.available === false && connected && h('p', muted, t('unavailable')),
          chooseRoot && snapshot && h('div', { className: 'apifox-session-picker__editor' },
            !['ROOT_REQUIRED', 'NO_PROJECT', 'DISCOVERY_LIMIT', 'PROJECT_ROOT_INVALID'].includes(snapshot.code) &&
              h('strong', null, t(otherRoots.length ? 'select' : 'noProject')),
            ...otherRoots.map(({ id, root, framework }) => h('button', {
              type: 'button', key: id, disabled: locked, onClick: () => void run('selectRoot', { candidateId: id }),
            }, [root, framework].filter(Boolean).join(' · '))), back),
          !chooseRoot && !editor && ((!blocked && binding) || otherRoots.length > 0) && actions(
            !blocked && binding && connected && edit('switchProject', 'session-override'),
            !blocked && binding && !temporary && connected && edit('change', 'directory'),
            !blocked && binding && (temporary ? edit('restore', 'restore') : edit('remove', 'remove')),
            otherRoots.length > 0 && edit('changeRoot', 'root')),
          !chooseRoot && !blocked && !choosing && editor && h('div', {
            className: 'apifox-session-picker__editor', role: 'group', 'aria-label': t(editor),
          },
            h('p', null, t('root'), ' · ', root),
            h('p', null, t('fromProject'), ' · ', optionLabel(binding)),
            editor === 'restore' && h('p', null, t('afterRestore'), ' · ',
              snapshot.directoryBinding ? optionLabel(snapshot.directoryBinding) : t('unbound')),
            h('p', null, t(editor === 'remove' ? 'removeHint' : 'cancelHint')),
            actions(button(editor === 'remove' ? 'confirmRemove' : 'confirmRestore', () => bind(null)), back)),
          !chooseRoot && !blocked && choosing && connected && projectEditor(),
          !chooseRoot && (blocked || (choosing && !connected)) && back,
          (chooseRoot || choosing || !connected || notice?.error || blocked || binding?.available === false) &&
            actions(button('refresh', () => void run('refresh'), busy)),
          (pending || notice) && h('p', { ...muted, role: notice?.error ? 'alert' : 'status' }, t(pending ?? notice.key)),
          busy && h('progress', { 'aria-label': t(pending) }),
          notice?.warning && h('p', muted, t(notice.warning)),
          candidateId && !blocked && !notice?.stale && (!busy || pending === 'loading') && h(LocalStatus, {
            key: JSON.stringify([candidateId, binding?.id, revision]), sessionId, projectId: binding?.id ?? null,
            bindingRevision: revision, directoryRevision, reload: () => void run('overview'), element, t,
          }));
      }

      function SessionPicker({ sessionId, t: translate }) {
        return h(Picker, { key: sessionId, sessionId, t: translate });
      }

      return ctx.slots.inject(section, () => ctx.slots.register({
        name: section,
        id: 'apifox-docs-project',
        order: 40,
        label: () => t('title'),
        locale,
      }, SessionPicker));
    }

    return { registerSessionPicker };
  },
});
