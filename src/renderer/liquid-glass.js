(function () {
    'use strict';

    const storageKey = 'liquid_glass_enabled';
    const disabledClass = 'liquid-glass-disabled';

    function enabled() {
        try { return localStorage.getItem(storageKey) !== 'false'; }
        catch { return true; }
    }

    function apply(value = enabled()) {
        const next = value !== false && value !== 'false';
        document.documentElement.classList.toggle(disabledClass, !next);
        const toggle = document.getElementById('liquid-glass-toggle');
        if (toggle) toggle.checked = next;
        return next;
    }

    function setLiquidGlass(value, save = true) {
        const next = value !== false && value !== 'false';
        if (save) {
            try { localStorage.setItem(storageKey, String(next)); }
            catch {}
        }
        return apply(next);
    }

    // Keep the early preference read synchronous so the first painted frame
    // already uses the saved blur setting.
    window.setLiquidGlass = setLiquidGlass;
    window.applyLiquidGlassPreference = () => apply();
    window.addEventListener('storage', event => {
        if (event.key === storageKey || event.key === null) apply();
    });

    if (document.readyState === 'loading') {
        apply();
        document.addEventListener('DOMContentLoaded', () => apply(), { once: true });
    } else {
        apply();
    }
})();
