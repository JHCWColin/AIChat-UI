(function () {
    'use strict';

    const locales = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'ru'];
    const defaultLocale = 'en';
    const columns = ['en', 'ja', 'ko', 'ru', 'zh-TW'];
    const messages = typeof module === 'object' && module.exports
        ? require('./i18n-translations') : window.I18N_TRANSLATIONS;
    const normalizeLocale = value => locales.includes(value) ? value : defaultLocale;

    const pluralRules = new Map();
    function translate(locale, key, ...args) {
        if (typeof key !== 'string') return key;
        let pattern = messages[key]?.[columns.indexOf(locale)] || key;
        if (typeof pattern !== 'string') {
            if (!pluralRules.has(locale)) pluralRules.set(locale, new Intl.PluralRules(locale));
            pattern = pattern[pluralRules.get(locale).select(args[0])] || pattern.other;
        }
        let index = 0;
        return pattern.replace(/\{(\d*)\}/g, (token, position) => {
            const value = args[position === '' ? index++ : Number(position)];
            return value === undefined ? token : String(value);
        });
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = { normalizeLocale, translate, defaultLocale };
        return;
    }

    const root = document.documentElement;
    const storageKey = 'aiui_locale';
    const windowLocale = window.gatewayConsoleAPI?.locale ?? window.accountAPI?.locale;
    const desktopLocale = root.getAttribute('data-desktop-locale');
    const fromDesktop = windowLocale != null || desktopLocale != null;
    const attrs = ['title', 'placeholder', 'aria-label', 'alt'];
    const bindings = new WeakMap();
    const selector = ['[data-i18n]', '[data-i18n-live]', ...attrs.map(a => `[data-i18n-${a}]`)].join(',');
    let locale = normalizeLocale(windowLocale ?? desktopLocale ?? readPreference());
    root.lang = locale;

    function readPreference() {
        try { return localStorage.getItem(storageKey); }
        catch { return defaultLocale; }
    }

    function t(key, ...args) { return translate(locale, key, ...args); }

    // This also handles previously stored and IPC-provided application messages.
    // The full message must match a catalog entry. Arguments are kept verbatim.
    const patterns = Object.keys(messages).filter(key => key.includes('{}') && !key.includes('{}{}'))
        .map(key => ({ key, pieces: key.split('{}') }))
        .sort((a, b) => b.key.length - a.key.length);

    function messageArgs(value, pieces) {
        const prefix = pieces[0];
        const suffix = pieces.at(-1);
        if (!value.startsWith(prefix) || !value.endsWith(suffix)) return null;
        const end = value.length - suffix.length;
        let start = prefix.length;
        const args = [];
        for (const delimiter of pieces.slice(1, -1)) {
            const next = value.indexOf(delimiter, start);
            if (next < 0 || next + delimiter.length > end) return null;
            args.push(value.slice(start, next));
            start = next + delimiter.length;
        }
        if (start > end) return null;
        args.push(value.slice(start, end));
        return args;
    }

    function message(value) {
        if (typeof value !== 'string' || locale === 'zh-CN' || !/\p{Script=Han}/u.test(value)) return value;
        if (Object.hasOwn(messages, value)) return t(value);
        for (const { key, pieces } of patterns) {
            const args = messageArgs(value, pieces);
            if (args) return t(key, ...args);
        }
        return value;
    }

    const escape = value => String(value).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);

    // Static labels in HTML templates carry the same binding as labels in pages.
    // The returned content is already in the current language before insertion.
    function label(key, ...args) {
        const params = args.length ? ` data-i18n-args="${escape(JSON.stringify(args.map(String)))}"` : '';
        return `<span data-i18n="${escape(key)}"${params}>${escape(t(key, ...args))}</span>`;
    }

    function write(element, property, value) {
        if (property === 'textContent') element.textContent = value;
        else element.setAttribute(property, value);
    }

    function read(element, property) {
        return property === 'textContent' ? element.textContent : element.getAttribute(property);
    }

    // A dynamic UI label keeps its key and arguments while it owns the property.
    // A subsequent ordinary write, such as assigning a chat title, takes precedence.
    function bind(element, property, key, ...args) {
        let entries = bindings.get(element);
        if (!entries) {
            entries = new Map();
            bindings.set(element, entries);
            element.setAttribute('data-i18n-live', '');
        }
        const value = t(key, ...args);
        entries.set(property, { key, args, value });
        write(element, property, value);
    }

    function apply(previous) {
        for (const element of document.querySelectorAll(selector)) {
            if (element.closest('[translate="no"]')) continue;
            if (element.hasAttribute('data-i18n')) {
                const args = JSON.parse(element.getAttribute('data-i18n-args') || '[]');
                const key = element.getAttribute('data-i18n');
                if (!previous || element.textContent === translate(previous, key, ...args)) {
                    element.textContent = t(key, ...args);
                }
            }
            for (const attr of attrs) {
                const key = element.getAttribute('data-i18n-' + attr);
                if (key !== null && (!previous || read(element, attr) === translate(previous, key))) {
                    element.setAttribute(attr, t(key));
                }
            }
            for (const [property, entry] of bindings.get(element) || []) {
                if (read(element, property) !== entry.value) bindings.get(element).delete(property);
                else {
                    entry.value = t(entry.key, ...entry.args);
                    write(element, property, entry.value);
                }
            }
        }
    }

    function useLocale(value) {
        const next = normalizeLocale(value);
        if (locale === next) return;
        const previous = locale;
        locale = next;
        root.lang = locale;
        apply(previous);
        document.dispatchEvent(new CustomEvent('aiui:localechange', { detail: { locale } }));
    }

    function setLocale(value) {
        if (!locales.includes(value)) return;
        try { localStorage.setItem(storageKey, value); } catch {}
        window.electronAPI?.updateLocale?.(value);
        useLocale(value);
    }

    function init() {
        apply();
        root.removeAttribute('data-i18n-pending');
    }

    if (!fromDesktop) {
        window.addEventListener('storage', event => {
            if (event.key === storageKey || event.key === null) useLocale(readPreference());
        });
    }
    (window.gatewayConsoleAPI || window.accountAPI)?.onLocale?.(useLocale);

    window.I18N = { init, useLocale, setLocale, getLocale: () => locale, t, message, label, bind, escape };
})();
