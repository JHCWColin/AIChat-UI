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
        .map(key => {
            const parts = key.split('{}');
            const re = new RegExp(parts.map(escapeRegex).join('([\\s\\S]*?)'), 'g');
            const hint = parts.find(p => p !== '') || '';
            return { key, re, count: parts.length - 1, hint };
        })
        .sort((a, b) => b.key.length - a.key.length);

    function hasHan(s) { return /[\u3400-\u9FFF\uF900-\uFAFF]/.test(s); }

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
            if (exact !== undefined) return text.replace(trimmed, exact);
        }

        let out = text;

        // 1) 简单 key 子串替换
        if (simpleRegex && hasHan(out)) {
            out = out.replace(simpleRegex, m => {
                const t = map.get(m);
                return t !== undefined ? t : m;
            });
        }

        // 2) 占位符 key（处理插值字符串）
        for (const rule of phRules) {
            const target = map.get(rule.key);
            if (target === undefined) continue;
            if (rule.hint && out.indexOf(rule.hint) === -1) continue;
            out = out.replace(rule.re, (...args) => {
                let idx = 0;
                return target.replace(/\{\}/g, () => args[1 + idx++]);
            });
        }

        return out;
    }

    // 供代码直接调用：t("原文") / t("原文：{}", arg)
    function t(text) {
        if (typeof text !== 'string') return text;
        let out = translateText(text);
        const args = Array.prototype.slice.call(arguments, 1);
        if (args.length) {
            for (const a of args) out = out.replace('{}', String(a));
        }
        return out;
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
        if (observer) observer.disconnect();
        try {
            // 元素属性
            if (root.nodeType === 1) translateAttributes(root);
            root.querySelectorAll('[' + ATTRS.join('],[') + ']').forEach(el => translateAttributes(el));

            // 文本节点
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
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

    function onMutation(mutations) {
        let needs = false;
        for (const m of mutations) {
            if (m.type === 'characterData') {
                delete m.target.__i18nSrc;
                needs = true;
            } else if (m.type === 'childList') {
                needs = true;
            } else if (m.type === 'attributes') {
                if (m.target && m.target.__i18nAttrSrc) delete m.target.__i18nAttrSrc[m.attributeName];
                needs = true;
            }
        }
        if (needs) scheduleTranslate();
    }

    function init() {
        if (observer) return;
        observer = new MutationObserver(onMutation);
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
        currentLocale = locale;
        try { localStorage.setItem(LS_KEY, locale); } catch (e) { /* ignore */ }
        document.documentElement.lang = locale;
        translateDOM(document.body);
        document.dispatchEvent(new CustomEvent('aiui:localechange', { detail: { locale } }));
    }

    function getLocale() { return currentLocale; }
    function getLocales() { return LOCALES; }

    window.I18N = { init, setLocale, getLocale, getLocales, t, translateText, translateDOM, SOURCE_LOCALE, DEFAULT_LOCALE };
    window.t = t;
})();
