(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AIUIUsageBuckets = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const categories = ['chat', 'collaboration', 'agent'];
    const metrics = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h', 'cacheWriteOther', 'webSearches'];
    const empty = () => Object.fromEntries(metrics.map(key => [key, 0]));
    const dayNumber = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

    function accumulate(target, sample) {
        for (const key of metrics) target[key] = Math.min(Number.MAX_SAFE_INTEGER, count(target[key]) + count(sample[key]));
        return target;
    }

    function add(data, category, sample, now = new Date()) {
        if (!categories.includes(category) || !sample || !metrics.some(key => count(sample[key]))) return null;
        const day = dayNumber(now);
        const bucket = data[day] || {};
        const total = accumulate(empty(), bucket[category] || {});
        return { ...data, [day]: { ...bucket, [category]: accumulate(total, sample) } };
    }

    function read(data, days, now = new Date()) {
        const result = Object.fromEntries(categories.map(category => [category, empty()]));
        const end = dayNumber(now);
        for (const [day, bucket] of Object.entries(data)) {
            if (days && (Number(day) < end - days + 1 || Number(day) > end)) continue;
            for (const category of categories) accumulate(result[category], bucket[category] || {});
        }
        return result;
    }

    function readDaily(data, days, now = new Date()) {
        const end = dayNumber(now);
        const start = days ? end - days + 1 : Object.keys(data).reduce((first, key) => {
            const day = Number(key);
            return Number.isSafeInteger(day) && day >= 0 ? Math.min(first, day) : first;
        }, end);
        return Array.from({ length: end - start + 1 }, (_, index) => {
            const day = start + index;
            const date = new Date(day * 86400000).toISOString().slice(0, 10);
            const amounts = categories.map(category => {
                const bucket = data[day]?.[category] || {};
                return [category, ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h', 'cacheWriteOther']
                    .reduce((sum, metric) => Math.min(Number.MAX_SAFE_INTEGER, sum + count(bucket[metric])), 0)];
            });
            return { date, ...Object.fromEntries(amounts) };
        });
    }

    return { add, read, readDaily };
});
