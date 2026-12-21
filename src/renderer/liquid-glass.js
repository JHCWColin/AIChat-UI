(function () {
    'use strict';

    const storageKey = 'liquid_glass_level';
    const legacyKey = 'liquid_glass_enabled';
    const levels = new Set(['none', 'clear', 'balanced', 'opaque']);

    function readLevel() {
        try {
            const stored = localStorage.getItem(storageKey);
            if (levels.has(stored)) return stored;
            if (localStorage.getItem(legacyKey) === 'false') return 'none';
        } catch {}
        return 'opaque';
    }

    function apply(level = readLevel()) {
        document.documentElement.dataset.liquidGlass = level;
        for (const button of document.querySelectorAll('[data-glass-level]')) {
            const selected = button.dataset.glassLevel === level;
            button.classList.toggle('active', selected);
            button.setAttribute('aria-pressed', String(selected));
        }
    }

    window.setLiquidGlass = level => {
        if (!levels.has(level)) return;
        try { localStorage.setItem(storageKey, level); }
        catch {}
        apply(level);
    };
    window.applyLiquidGlassPreference = () => apply();
    window.addEventListener('storage', event => {
        if (event.key === storageKey || event.key === legacyKey || event.key === null) apply();
    });

    // Apply the saved level before the first paint, then sync the settings controls.
    apply();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => apply(), { once: true });
    }
})();
