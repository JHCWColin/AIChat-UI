'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openUsageStatistics } = require('../main/usage-statistics');

test('local usage only accumulates and range filters include the current calendar day', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-usage-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const now = new Date(2026, 11, 1, 12);
    const store = openUsageStatistics(directory);
    store.add('chat', { input: 500, output: 10 }, new Date(2026, 10, 24, 23));
    store.add('chat', { input: 60, output: 5, cacheRead: 400 }, new Date(2026, 10, 25, 1));
    store.add('collaboration', { input: 30, output: 9 }, now);
    store.add('agent', { webSearches: 1 }, now);
    assert.equal(store.add('chat', { input: -200 }, now), false);
    assert.equal(store.read(7, now).chat.input, 60);
    assert.equal(store.read(30, now).chat.input, 560);
    assert.equal(store.read(90, now).collaboration.output, 9);
    assert.equal(store.read(0, now).agent.webSearches, 1);

    const restored = openUsageStatistics(directory);
    assert.deepEqual(restored.read(0), store.read(0));
    restored.add('chat', { input: 12, output: -5 }, now);
    assert.equal(restored.read(0).chat.input, 572);
    assert.equal(restored.read(0).chat.output, 15);
});

test('daily usage follows the selected calendar range, including zero-filled dates and cached input', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-daily-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const store = openUsageStatistics(directory);
    const now = new Date(2026, 11, 2, 1);
    store.add('chat', { input: 99 }, new Date(2026, 10, 2, 23));
    store.add('agent', { input: 1, cacheRead: 1000000, cacheWrite5m: 20, output: 50 }, new Date(2026, 10, 3, 23));
    store.add('collaboration', { input: 40, output: 8, webSearches: 1 }, now);
    const rows = store.readDaily(30, now);
    assert.equal(rows.length, 30);
    assert.deepEqual(rows[0], { date: '2026-11-03', chat: 0, collaboration: 0, agent: 1000071 });
    assert.deepEqual(rows[1], { date: '2026-11-04', chat: 0, collaboration: 0, agent: 0 });
    assert.deepEqual(rows.at(-1), { date: '2026-12-02', chat: 0, collaboration: 48, agent: 0 });
    assert.equal(store.readDaily(7, now)[0].date, '2026-11-26');
    assert.equal(store.readDaily(90, now).length, 90);
    assert.deepEqual(store.readDaily(0, now)[0], { date: '2026-11-02', chat: 99, collaboration: 0, agent: 0 });
});
