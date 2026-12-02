'use strict';

const fs = require('node:fs');
const path = require('node:path');

const buckets = require('../shared/usage-buckets');

function openUsageStatistics(directory) {
    const file = path.join(directory, 'usage-statistics.json');
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('用量统计文件格式无效');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        data = {};
    }
    return {
        add(category, sample, now) {
            const next = buckets.add(data, category, sample, now);
            if (!next) return false;
            fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
            fs.renameSync(file + '.tmp', file);
            data = next;
            return true;
        },
        read: (days, now) => buckets.read(data, days, now),
        readDaily: (days, now) => buckets.readDaily(data, days, now)
    };
}

module.exports = { openUsageStatistics };
