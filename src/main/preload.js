const { contextBridge, ipcRenderer } = require("electron");

function largeChatHistory(action, value) {
    const result = ipcRenderer.sendSync('cloud:large-history', action, value);
    if (result?.error) throw new Error(result.error);
    return result?.value;
}

contextBridge.exposeInMainWorld("electronAPI", {
    isElectron: true,
    protectedSettings(operation, data) {
        const reply = ipcRenderer.sendSync('settings:protected', operation, data);
        if (!reply || reply.denied) throw new Error('Protected settings unavailable');
        return reply.result;
    },
    countContextTokens: (text, model) => ipcRenderer.invoke('context:count', [text], model).then(result => result.counts[0]),
    countContextBatch: (texts, model) => ipcRenderer.invoke('context:count', texts, model),
    getTokenizerConfigSync: () => ipcRenderer.sendSync('tokenizer:config-sync'),
    getTokenizerConfig: () => ipcRenderer.invoke('tokenizer:get-config'),
    saveTokenizerConfig: (config) => ipcRenderer.invoke('tokenizer:save-config', config),
    importTokenizerFile: (payload) => ipcRenderer.invoke('tokenizer:import-file', payload),
    deleteTokenizerFile: (id) => ipcRenderer.invoke('tokenizer:delete-file', id),
    previewTokenizer: (payload) => ipcRenderer.invoke('tokenizer:preview', payload),
    onTokenizerConfigChanged: callback => {
        const listener = (_event, config) => callback(config);
        ipcRenderer.on('tokenizer:config-changed', listener);
        return () => ipcRenderer.removeListener('tokenizer:config-changed', listener);
    },
    openPreferences: () => ipcRenderer.invoke('preferences:open'),
    closePreferences: () => ipcRenderer.invoke('preferences:close'),
    getPreferencesState: () => ipcRenderer.invoke('preferences:state'),
    openAccount: () => ipcRenderer.invoke('cloud:open-account'),
    getCloudStatus: () => ipcRenderer.invoke('cloud:status'),
    readLargeChatHistory: () => largeChatHistory('read'),
    backupDamagedHistory: value => largeChatHistory('backup', value),
    saveLargeChatHistory: value => largeChatHistory('write', value),
    clearLargeChatHistory: () => largeChatHistory('clear'),
    clearVoiceRecordHistory: () => ipcRenderer.invoke('cloud:clear-voice-records'),
    clearChatHistory: () => ipcRenderer.invoke('cloud:clear-chats'),
    cloudRequest: (operation, owner, argument) => ipcRenderer.invoke('cloud:request', operation, owner, argument),
    publishCloudStatus: status => ipcRenderer.send('cloud:sync-status', status),
    completeCloudControl: (id, result) => ipcRenderer.send('cloud:control-result', id, result),
    onCloudStatus: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on('cloud:state-changed', listener);
        return () => ipcRenderer.removeListener('cloud:state-changed', listener);
    },
    onCloudControl: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on('cloud:control', listener);
        return () => ipcRenderer.removeListener('cloud:control', listener);
    },
    chooseChatArchive: () => ipcRenderer.invoke('chat-archive:pick'),
    exportChatArchive: () => ipcRenderer.invoke('chat-archive:export'),
    onChatArchiveAction: callback => {
        const listener = (_event, action) => callback(action);
        ipcRenderer.on('chat-archive:action', listener);
        return () => ipcRenderer.removeListener('chat-archive:action', listener);
    },
    readChatArchiveChunk: (id, offset) => ipcRenderer.invoke('chat-archive:read', id, offset),
    closeChatArchive: id => ipcRenderer.invoke('chat-archive:close', id),
    publishChatArchiveStatus: value => ipcRenderer.send('chat-archive:status', value),
    onChatArchiveStatus: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on('chat-archive:status', listener);
        return () => ipcRenderer.removeListener('chat-archive:status', listener);
    },
    ...(process.argv.includes('--aiui-memory-store') ? {
        requestMemory: (operation, payload) => ipcRenderer.sendSync('memory:request', operation, payload)
    } : {}),
    onMemoryChanged: callback => {
        const listener = () => callback();
        ipcRenderer.on('memory:changed', listener);
        return () => ipcRenderer.removeListener('memory:changed', listener);
    },
    preferencesChanged: () => ipcRenderer.send('preferences:changed'),
    updateAppearance: value => ipcRenderer.send('appearance:update', value),
    updateLocale: value => ipcRenderer.send('locale:update', value),
    notifyAgent: value => ipcRenderer.invoke('agent:notify', value),
    onPreferencesChanged: callback => {
        const listener = () => callback(); ipcRenderer.on('preferences:changed', listener);
        return () => ipcRenderer.removeListener('preferences:changed', listener);
    },
    onPreferencesClose: callback => {
        const listener = () => callback(); ipcRenderer.on('preferences:request-close', listener);
        return () => ipcRenderer.removeListener('preferences:request-close', listener);
    },
    openAgentGateway: () => ipcRenderer.invoke("agent-gateway:open"),
    publishGatewaySnapshot: snapshot => ipcRenderer.send("agent-gateway:snapshot", snapshot),
    completeGatewayMessage: (requestId, result) => ipcRenderer.send("agent-gateway:message-result", requestId, result),
    onGatewayMessage: callback => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("agent-gateway:message", listener);
        return () => ipcRenderer.removeListener("agent-gateway:message", listener);
    },
    openAudioChat: (payload) => ipcRenderer.invoke("audio-chat:open", payload),
    openDesktopWork: (payload) => ipcRenderer.invoke("desktop-work:open", payload),
    getAudioChatSession: () => ipcRenderer.invoke("audio-chat:get-session"),
    getDesktopWorkSession: () => ipcRenderer.invoke("desktop-work:get-session"),
    captureDesktopScreenshot: () => ipcRenderer.invoke("desktop-work:capture-screenshot"),
    getUpdateLog: () => ipcRenderer.invoke("app:get-update-log"),
    getAppVersion: () => ipcRenderer.invoke("app:get-version"),
    checkForUpdates: () => ipcRenderer.invoke("app:check-for-updates"),
    recentAgentWorkspaces: () => ipcRenderer.invoke("agent:recent-workspaces"),
    selectAgentWorkspace: (chatId, options) => ipcRenderer.invoke("agent:select-workspace", chatId, options),
    confirmAgentWorkspace: (chatId, workspacePath, selectionId) => ipcRenderer.invoke("agent:confirm-workspace", chatId, workspacePath, selectionId),
    getAgentWorkspace: (chatId) => ipcRenderer.invoke("agent:get-workspace", chatId),
    removeAgentWorkspace: (chatId) => ipcRenderer.invoke("agent:remove-workspace", chatId),
    getAgentCommandSettings: () => ipcRenderer.invoke("agent:get-command-settings"),
    setAgentKeepAwake: enabled => ipcRenderer.send('agent:keep-awake', enabled),
    saveAgentCommandAdditions: (commands) => ipcRenderer.invoke("agent:save-command-additions", commands),
    addAgentAllowedCommand: (prefix) => ipcRenderer.invoke("agent:add-allowed-command", prefix),
    checkAgentCommand: (command) => ipcRenderer.invoke("agent:check-command", command),
    executeAgentTool: (request) => ipcRenderer.invoke("agent:execute-tool", request),
    ...(process.platform === "win32" && process.isMainFrame ? {
        computerUse: {
            available: () => ipcRenderer.invoke("computer-use:available"),
            authorize: chatId => ipcRenderer.invoke("computer-use:authorize", chatId),
            begin: (chatId, id) => ipcRenderer.invoke("computer-use:begin", chatId, id),
            finish: (chatId, id) => ipcRenderer.invoke("computer-use:finish", chatId, id),
            revoke: chatId => ipcRenderer.invoke("computer-use:revoke", chatId),
            onStop: callback => {
                const listener = (_event, value) => callback(value);
                ipcRenderer.on("computer-use:stopped", listener);
                return () => ipcRenderer.removeListener("computer-use:stopped", listener);
            }
        }
    } : {}),
    revealAgentArtifact: (chatId, artifact) => ipcRenderer.invoke("agent:reveal-artifact", chatId, artifact),
    previewAgentWrite: (chatId, path, content) => ipcRenderer.invoke("agent:preview-write", chatId, path, content),
    addUsageStatistics: (category, sample) => ipcRenderer.send("usage:add", category, sample),
    getUsageStatistics: (days, includeDaily) => ipcRenderer.invoke("usage:read", days, includeDaily),
    onUsageStatisticsChanged: callback => ipcRenderer.on("usage:changed", () => callback()),
    cancelAgentExecution: (executionId) => ipcRenderer.invoke("agent:cancel-execution", executionId),
    listAgentProcesses: () => ipcRenderer.invoke("agent:list-processes"),
    stopAllAgentProcesses: () => ipcRenderer.invoke("agent:stop-all-processes"),
    onAgentShellProgress: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("agent:shell-progress", listener);
        return () => ipcRenderer.removeListener("agent:shell-progress", listener);
    },
    checkpointAudioChat: (turns) => ipcRenderer.invoke("audio-chat:checkpoint", turns),
    completeAudioChat: (turns) => ipcRenderer.invoke("audio-chat:complete", turns),
    completeDesktopWork: (turns) => ipcRenderer.invoke("desktop-work:complete", turns),
    onAudioChatCompleted: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("audio-chat:completed", listener);
        return () => ipcRenderer.removeListener("audio-chat:completed", listener);
    },
    generateVoicePreset: (config) => ipcRenderer.invoke("audio-chat:generate-preset", config),
    getVoicePreset: (config) => ipcRenderer.invoke("audio-chat:get-preset", config),
    getDesktopVoicePreset: (config) => ipcRenderer.invoke("desktop-work:get-preset", config),
    requestFishSpeech: (request) => ipcRenderer.invoke("audio-chat:tts", request),
    requestDesktopFishSpeech: (request) => ipcRenderer.invoke("desktop-work:tts", request),
    requestTextFishSpeech: (request) => ipcRenderer.invoke("text-speech:tts", request),
    cancelTextFishSpeech: (id) => ipcRenderer.invoke("text-speech:cancel", id),
    setDesktopWorkInteractive: (interactive) => ipcRenderer.invoke("desktop-work:set-interactive", interactive),
    onDesktopScreenshotCaptured: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("desktop-work:screenshot-captured", listener);
        return () => ipcRenderer.removeListener("desktop-work:screenshot-captured", listener);
    },
    onDesktopScreenshotError: (callback) => {
        const listener = (_event, message) => callback(message);
        ipcRenderer.on("desktop-work:screenshot-error", listener);
        return () => ipcRenderer.removeListener("desktop-work:screenshot-error", listener);
    },
    signalRendererReady: () => ipcRenderer.send("renderer:ready"),
    updateAppState: (state) => ipcRenderer.send("app-state:update", state),
    onTrayAction: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("tray:action", listener);
        return () => ipcRenderer.removeListener("tray:action", listener);
    },
    onUpdateAvailable: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("app:update-available", listener);
        return () => ipcRenderer.removeListener("app:update-available", listener);
    },
    onUpdateNotAvailable: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on("app:update-not-available", listener);
        return () => ipcRenderer.removeListener("app:update-not-available", listener);
    },
    startXunfei: (credentials) => ipcRenderer.invoke("xunfei:start", credentials),
    sendXunfeiAudio: (samples) => ipcRenderer.send("xunfei:audio", Array.from(samples || [])),
    finishXunfei: () => ipcRenderer.invoke("xunfei:finish"),
    abortXunfei: () => ipcRenderer.invoke("xunfei:abort"),
    onXunfeiPartial: (callback) => {
        const listener = (_event, text) => callback(text);
        ipcRenderer.on("xunfei:partial", listener);
        return () => ipcRenderer.removeListener("xunfei:partial", listener);
    },
    onXunfeiFinal: (callback) => {
        const listener = (_event, text) => callback(text);
        ipcRenderer.on("xunfei:final", listener);
        return () => ipcRenderer.removeListener("xunfei:final", listener);
    },
    onXunfeiError: (callback) => {
        const listener = (_event, message) => callback(message);
        ipcRenderer.on("xunfei:error", listener);
        return () => ipcRenderer.removeListener("xunfei:error", listener);
    }
});
