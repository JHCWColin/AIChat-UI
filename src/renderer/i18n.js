/**
 * AIUI i18n 引擎
 * 依赖（需在 i18n.js 之前加载）：
 *   - window.I18N_TRANSLATIONS  : { "中文源串": [en, ja, ko, ru, zh-TW] }
 *   - window.I18N_LOCALE_ORDER  : ["en","ja","ko","ru","zh-TW"]
 * 源语言为简体中文（zh-CN，即代码中硬编码的原始文案），默认显示语言为英语。
 */
(function () {
    'use strict';

    const ORDER = window.I18N_LOCALE_ORDER || ['en', 'ja', 'ko', 'ru', 'zh-TW'];
    const RAW = window.I18N_TRANSLATIONS || {};
    const SOURCE_LOCALE = 'zh-CN';
    const DEFAULT_LOCALE = 'en';
    const LS_KEY = 'aiui_locale';

    const LOCALES = [
        { code: 'en', label: 'English' },
        { code: 'zh-CN', label: '简体中文' },
        { code: 'zh-TW', label: '繁體中文' },
        { code: 'ja', label: '日本語' },
        { code: 'ko', label: '한국어' },
        { code: 'ru', label: 'Русский' }
    ];

    const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
    const ATTR_SELECTOR = '[' + ATTRS.join('],[') + ']';
    const SKIP_SELECTOR = 'script, style, noscript, template, pre, code, [translate="no"]';
    const SKIP_TEXT_SELECTOR = `${SKIP_SELECTOR}, textarea, option:not([value]), [contenteditable]:not([contenteditable="false"])`;

    let currentLocale = loadLocale();

    function loadLocale() {
        try {
            const v = localStorage.getItem(LS_KEY);
            if (v && (v === SOURCE_LOCALE || ORDER.includes(v))) return v;
        } catch (e) { /* ignore */ }
        return DEFAULT_LOCALE;
    }

    // 每个语言一张查找表：key -> 译文
    const maps = {};
    for (const loc of ORDER) maps[loc] = new Map();
    for (const key of Object.keys(RAW)) {
        const arr = RAW[key];
        if (!Array.isArray(arr)) continue;
        ORDER.forEach((loc, i) => {
            const v = arr[i];
            if (typeof v === 'string' && v !== '') maps[loc].set(key, v);
        });
    }

    function escapeRegex(s) {
        return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // —— 简单 key（无 {} 占位符）：合并成一个大正则，按长度降序保证最长优先 ——
    const simpleKeys = Object.keys(RAW).filter(k => k.indexOf('{}') === -1 && k.length > 1);
    simpleKeys.sort((a, b) => b.length - a.length);
    const simpleRegex = simpleKeys.length ? new RegExp(simpleKeys.map(escapeRegex).join('|'), 'g') : null;

    // —— 占位符 key（含 {}）——
    const phRules = Object.keys(RAW)
        .filter(k => k.indexOf('{}') !== -1)
        .map(key => ({ key, parts: key.split('{}') }))
        .filter(({ parts }) => parts.some(Boolean))
        .sort((a, b) => b.key.length - a.key.length);

    function hasHan(s) { return /[\u3400-\u9FFF\uF900-\uFAFF]/.test(s); }

    // 动态文案按整段匹配，用字面分隔符提取参数，避免通配符回溯。
    function matchTemplate(text, parts) {
        const prefix = parts[0];
        const suffix = parts[parts.length - 1];
        if (!text.startsWith(prefix) || !text.endsWith(suffix)) return null;
        const end = text.length - suffix.length;
        let start = prefix.length;
        if (start > end) return null;

        const values = [];
        for (let index = 1; index < parts.length - 1; index++) {
            const delimiter = parts[index];
            const next = text.indexOf(delimiter, start);
            if (next === -1 || next + delimiter.length > end) return null;
            values.push(text.slice(start, next));
            start = next + delimiter.length;
        }
        values.push(text.slice(start, end));
        return values;
    }

    function fillTemplate(template, values) {
        let index = 0;
        return template.replace(/\{\}/g, () => index < values.length ? String(values[index++]) : '{}');
    }

    // 把一段文本从简体中文源翻译为当前语言
    function translateText(text) {
        if (!text) return text;
        if (currentLocale === SOURCE_LOCALE) return text;
        const map = maps[currentLocale];
        if (!map || map.size === 0) return text;

        // 0) 整段精确匹配（含单字标签，如「小/中/大」）
        const trimmed = text.trim();
        if (trimmed) {
            const exact = map.get(trimmed);
            if (exact !== undefined) return text.replace(trimmed, () => exact);
        }

        // 1) 先匹配完整动态文案，保留原始参数。
        for (const { key, parts } of phRules) {
            const target = map.get(key);
            if (target === undefined) continue;
            const values = matchTemplate(text, parts);
            if (values) return fillTemplate(target, values);
            if (trimmed && trimmed !== text) {
                const trimmedValues = matchTemplate(trimmed, parts);
                if (trimmedValues) return text.replace(trimmed, () => fillTemplate(target, trimmedValues));
            }
        }

        // 2) 简单 key 子串替换
        if (simpleRegex && hasHan(text)) return text.replace(simpleRegex, key => map.get(key) ?? key);
        return text;
    }

    // 供代码直接调用：t("原文") / t("原文：{}", arg)
    function t(text, ...args) {
        if (typeof text !== 'string') return text;
        if (!args.length) return translateText(text);
        return fillTemplate(maps[currentLocale]?.get(text) ?? translateText(text), args);
    }

    // —— DOM 翻译 ——
    let observer = null;
    let translateTimer = null;

    function translateTextNode(node) {
        // 已按当前语言翻译过则跳过
        if (node.__i18nLoc === currentLocale && node.__i18nSrc !== undefined) return;
        const src = node.__i18nSrc !== undefined ? node.__i18nSrc : node.data;
        node.__i18nSrc = src;
        node.__i18nLoc = currentLocale;
        const translated = translateText(src);
        if (translated !== node.data) node.data = translated;
    }

    function translateAttributes(el) {
        const cur = el.__i18nAttrSrc || {};
        for (const attr of ATTRS) {
            if (!el.hasAttribute(attr)) continue;
            let src = cur[attr] !== undefined ? cur[attr] : el.getAttribute(attr);
            cur[attr] = src;
            const translated = translateText(src);
            if (translated !== el.getAttribute(attr)) el.setAttribute(attr, translated);
        }
        el.__i18nAttrSrc = cur;
    }

    function translateDOM(root) {
        if (!root || (root.nodeType === Node.ELEMENT_NODE && root.closest(SKIP_SELECTOR))) return;
        if (observer) {
            invalidateSources(observer.takeRecords());
            observer.disconnect();
        }
        try {
            // 元素属性
            if (root.nodeType === Node.ELEMENT_NODE) translateAttributes(root);
            for (const element of root.querySelectorAll(ATTR_SELECTOR)) {
                if (!element.closest(SKIP_SELECTOR)) translateAttributes(element);
            }

            // 文本节点
            if (root.nodeType === Node.ELEMENT_NODE && root.closest(SKIP_TEXT_SELECTOR)) return;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
                    return node.matches(SKIP_TEXT_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
                }
            });
            let n;
            while ((n = walker.nextNode())) {
                if (n.data && n.data.trim()) translateTextNode(n);
            }
        } finally {
            if (observer) observe();
        }
    }

    function observe() {
        if (!observer || !document.body) return;
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ATTRS
        });
    }

    function scheduleTranslate() {
        if (translateTimer) return;
        translateTimer = setTimeout(() => {
            translateTimer = null;
            translateDOM(document.body);
        }, 120);
    }

    function invalidateSources(mutations) {
        for (const m of mutations) {
            if (m.type === 'characterData') {
                delete m.target.__i18nSrc;
            } else if (m.type === 'attributes') {
                if (m.target && m.target.__i18nAttrSrc) delete m.target.__i18nAttrSrc[m.attributeName];
            }
        }
    }

    function onMutation(mutations) {
        invalidateSources(mutations);
        scheduleTranslate();
    }

    function init() {
        if (observer) return;
        observer = new MutationObserver(onMutation);
        window.addEventListener('storage', event => {
            if (event.storageArea === localStorage && (event.key === LS_KEY || event.key === null)) {
                applyLocale(loadLocale());
            }
        });
        const apply = () => {
            document.documentElement.lang = currentLocale;
            translateDOM(document.body);
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', apply);
            window.addEventListener('load', () => setTimeout(apply, 50));
        } else {
            apply();
        }
        observe();
    }

    function setLocale(locale) {
        if (locale !== SOURCE_LOCALE && !ORDER.includes(locale)) return;
        try { localStorage.setItem(LS_KEY, locale); } catch (e) { /* ignore */ }
        applyLocale(locale);
    }

    function applyLocale(locale) {
        if (currentLocale === locale) return;
        currentLocale = locale;
        document.documentElement.lang = locale;
        translateDOM(document.body);
        document.dispatchEvent(new CustomEvent('aiui:localechange', { detail: { locale } }));
    }

    function getLocale() { return currentLocale; }
    function getLocales() { return LOCALES; }

    window.I18N = { init, setLocale, getLocale, getLocales, t, translateText, translateDOM, SOURCE_LOCALE, DEFAULT_LOCALE };
    window.t = t;
})();
