'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const storageKey = 'liquid_glass_level';
const legacyKey = 'liquid_glass_enabled';
const levels = ['none', 'clear', 'balanced', 'opaque'];

function loadScript(initial = {}) {
    const records = new Map(Object.entries(initial));
    const listeners = {};
    const buttons = levels.map(glassLevel => ({
        dataset: { glassLevel },
        classList: { toggle(name, active) { assert.equal(name, 'active'); this.active = active; } },
        setAttribute(name, value) { assert.equal(name, 'aria-pressed'); this.pressed = value === 'true'; }
    }));
    const dataset = {};
    const document = { readyState: 'complete', documentElement: { dataset }, querySelectorAll: () => buttons };
    const window = { addEventListener(name, callback) { listeners[name] = callback; } };
    const localStorage = {
        getItem: key => records.get(key) ?? null,
        setItem: (key, value) => records.set(key, value)
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'renderer/liquid-glass.js'), 'utf8'), { window, document, localStorage });
    function selected(level) {
        assert.equal(dataset.liquidGlass, level);
        assert.deepEqual(buttons.filter(button => button.classList.active).map(button => button.dataset.glassLevel), [level]);
        assert.deepEqual(buttons.filter(button => button.pressed).map(button => button.dataset.glassLevel), [level]);
    }
    return { window, selected, records, listeners };
}

test('liquid glass defaults to opaque and respects the previous off preference', () => {
    loadScript().selected('opaque');
    loadScript({ [legacyKey]: 'true' }).selected('opaque');
    loadScript({ [legacyKey]: 'false' }).selected('none');
    loadScript({ [legacyKey]: 'false', [storageKey]: 'clear' }).selected('clear');
});

test('each level updates the settings controls and persists across reloads', () => {
    const state = loadScript();
    for (const level of levels) {
        state.window.setLiquidGlass(level);
        state.selected(level);
        assert.equal(state.records.get(storageKey), level);
        loadScript(Object.fromEntries(state.records)).selected(level);
    }
    state.window.setLiquidGlass('invalid');
    state.selected('opaque');
    assert.equal(state.records.get(storageKey), 'opaque');
});

test('other windows follow the saved liquid glass preference', () => {
    const state = loadScript();
    state.records.set(storageKey, 'balanced');
    state.listeners.storage({ key: storageKey });
    state.selected('balanced');

    state.records.clear();
    state.listeners.storage({ key: null });
    state.selected('opaque');
});

test('the no-blur level removes backdrop filters and leaves animation filters alone', () => {
    const css = fs.readFileSync(path.join(root, 'renderer/liquid-glass.css'), 'utf8');
    assert.match(css, /html\[data-liquid-glass="none"\] body \*/);
    assert.match(css, /backdrop-filter:\s*none\s*!important/);
    assert.match(css, /-webkit-backdrop-filter:\s*none\s*!important/);
    assert.doesNotMatch(css, /(^|[^-\w])filter\s*:/m);
});

test('appearance settings expose four levels and audio chat loads the shared preference', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const appearance = html.slice(html.indexOf('id="section-appearance"'), html.indexOf('id="section-api"'));
    assert.match(appearance, /data-i18n="液态玻璃"/);
    assert.deepEqual([...appearance.matchAll(/data-glass-level="([^"]+)"/g)].map(match => match[1]), levels);
    for (const page of [html, fs.readFileSync(path.join(root, 'audiochat.html'), 'utf8')]) {
        assert.match(page, /<script src="renderer\/liquid-glass\.js"><\/script>/);
        assert.match(page, /<link rel="stylesheet" href="renderer\/liquid-glass\.css">/);
    }
});
