'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadScript(initialValue) {
    const classes = new Set();
    const toggle = { checked: true };
    const records = new Map();
    if (initialValue !== undefined) records.set('liquid_glass_enabled', initialValue);
    const listeners = {};
    const document = {
        readyState: 'complete',
        documentElement: {
            classList: {
                contains: name => classes.has(name),
                toggle(name, force) {
                    const enabled = force === undefined ? !classes.has(name) : force;
                    if (enabled) classes.add(name); else classes.delete(name);
                    return enabled;
                }
            }
        },
        getElementById: id => id === 'liquid-glass-toggle' ? toggle : null,
        addEventListener() {}
    };
    const window = {
        addEventListener(name, callback) { listeners[name] = callback; }
    };
    const localStorage = {
        getItem: key => records.has(key) ? records.get(key) : null,
        setItem: (key, value) => records.set(key, value)
    };
    const context = { window, document, localStorage };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(root, 'renderer/liquid-glass.js'), 'utf8'), context);
    return { window, classes, toggle, records, listeners };
}

test('liquid glass defaults on and off disables the saved blur preference', () => {
    const enabled = loadScript();
    assert.equal(enabled.classes.has('liquid-glass-disabled'), false);
    assert.equal(enabled.toggle.checked, true);

    const disabled = loadScript('false');
    assert.equal(disabled.classes.has('liquid-glass-disabled'), true);
    assert.equal(disabled.toggle.checked, false);

    assert.equal(disabled.window.setLiquidGlass(true), true);
    assert.equal(disabled.classes.has('liquid-glass-disabled'), false);
    assert.equal(disabled.toggle.checked, true);
    assert.equal(disabled.records.get('liquid_glass_enabled'), 'true');

    disabled.window.setLiquidGlass(false);
    assert.equal(disabled.classes.has('liquid-glass-disabled'), true);
    assert.equal(disabled.records.get('liquid_glass_enabled'), 'false');
});

test('other windows follow the saved liquid glass preference', () => {
    const state = loadScript('true');
    state.records.set('liquid_glass_enabled', 'false');
    state.listeners.storage({ key: 'liquid_glass_enabled' });
    assert.equal(state.classes.has('liquid-glass-disabled'), true);
    assert.equal(state.toggle.checked, false);

    state.records.set('liquid_glass_enabled', 'true');
    state.listeners.storage({ key: null });
    assert.equal(state.classes.has('liquid-glass-disabled'), false);
    assert.equal(state.toggle.checked, true);
});

test('the disabled state removes backdrop blur only, leaving animations alone', () => {
    const css = fs.readFileSync(path.join(root, 'renderer/liquid-glass.css'), 'utf8');
    assert.match(css, /html\.liquid-glass-disabled body \*/);
    assert.match(css, /backdrop-filter:\s*none\s*!important/);
    assert.match(css, /-webkit-backdrop-filter:\s*none\s*!important/);
    assert.doesNotMatch(css, /(^|[^-\w])filter\s*:/m);
});

test('appearance settings expose the default-on liquid glass switch', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const appearance = html.slice(html.indexOf('id="section-appearance"'), html.indexOf('id="section-api"'));
    assert.match(html, /<script src="renderer\/liquid-glass\.js"><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="renderer\/liquid-glass\.css">/);
    assert.match(appearance, /data-i18n="视觉主题"/);
    assert.match(appearance, /id="liquid-glass-toggle" checked/);
    assert.match(appearance, /data-i18n="启用液态玻璃"/);
    const audio = fs.readFileSync(path.join(root, 'audiochat.html'), 'utf8');
    assert.match(audio, /<script src="renderer\/liquid-glass\.js"><\/script>/);
    assert.match(audio, /<link rel="stylesheet" href="renderer\/liquid-glass\.css">/);
});
