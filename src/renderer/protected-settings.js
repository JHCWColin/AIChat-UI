(function () {
    const api = window.electronAPI;
    if (!api?.isElectron) {
        window.settingStorage = localStorage;
        return;
    }
    let warned = false;
    function warn() {
        if (warned) return;
        warned = true;
        const notify = () => showVoiceNotification(I18N.t('无法安全保存凭据。新凭据仅在本次运行期间有效，旧数据保留待下次迁移。'), true, 9000);
        if (document.readyState === 'complete') notify();
        else window.addEventListener('load', notify, { once: true });
    }
    // Fail closed even if a desktop preload is missing or out of date.
    let keys;
    const session = new Map();
    try {
        const names = api.protectedSettings('keys');
        if (!Array.isArray(names) || !names.includes('api_key')) throw new Error('Invalid settings bridge');
        keys = new Set(names);
        const legacy = {};
        for (const key of keys) {
            const value = localStorage.getItem(key);
            if (value !== null) legacy[key] = value;
        }
        if (api.protectedSettings('migrate', legacy).persistent) {
            for (const [key, value] of Object.entries(legacy)) {
                if (localStorage.getItem(key) === value) localStorage.removeItem(key);
            }
        } else warn();
    } catch { warn(); }

    function write(values) {
        try {
            if (api.protectedSettings('write', values).persistent) {
                for (const key of Object.keys(values)) localStorage.removeItem(key);
            } else warn();
            for (const key of Object.keys(values)) session.delete(key);
        } catch {
            for (const [key, value] of Object.entries(values)) session.set(key, value);
            warn();
        }
    }
    window.settingStorage = {
        getItem(key) {
            if (keys && !keys.has(key)) return localStorage.getItem(key);
            if (session.has(key)) return session.get(key);
            try { return api.protectedSettings('read', key); }
            catch { warn(); return localStorage.getItem(key); }
        },
        setItem(key, value) {
            if (keys && !keys.has(key)) return localStorage.setItem(key, value);
            write({ [key]: String(value) });
        },
        removeItem(key) {
            if (keys && !keys.has(key)) return localStorage.removeItem(key);
            write({ [key]: null });
        },
        writeConnection(settings) {
            write({ api_key: settings.api_key ?? null, base_url: settings.base_url ?? null });
        }
    };
})();
