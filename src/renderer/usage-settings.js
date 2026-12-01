(() => {
    'use strict';

    const section = document.getElementById('section-usage');
    const cards = document.getElementById('usage-cards');
    const periods = document.getElementById('usage-period');
    const format = new Intl.NumberFormat('zh-CN');
    const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
    const categories = [
        ['chat', '普通对话'],
        ['collaboration', '语音与桌面协作'],
        ['agent', 'Agent']
    ];
    const metricRows = [
        ['input', '输入（未缓存）'], ['output', '输出'], ['cacheRead', '缓存读取'],
        ['cacheWrite5m', '缓存写入（5 分钟）'], ['cacheWrite1h', '缓存写入（1 小时）'],
        ['cacheWriteOther', '缓存写入（时长未记录）']
    ];
    let days = 0;
    let request = 0;

    function makeCard(title, totals) {
        const card = document.createElement('article');
        const heading = document.createElement('h4');
        heading.textContent = title;
        const summary = document.createElement('p');
        summary.className = 'usage-summary';
        const total = document.createElement('strong');
        const count = totals.input + totals.output;
        total.textContent = compact.format(count);
        total.title = format.format(count);
        summary.append(total, ' 输入与输出 Token');
        const detail = document.createElement('dl');
        for (const [key, label] of metricRows) {
            const term = document.createElement('dt');
            const value = document.createElement('dd');
            term.textContent = label;
            value.textContent = format.format(totals[key]);
            detail.append(term, value);
        }
        const searches = document.createElement('p');
        searches.className = 'usage-searches';
        searches.textContent = '网页搜索 ' + format.format(totals.webSearches) + ' 次';
        card.append(heading, summary, detail, searches);
        return card;
    }

    async function render() {
        const id = ++request;
        try {
            const totals = await window.AIUIRequestMetrics.readUsage(days);
            if (id !== request) return;
            cards.replaceChildren(...categories.map(([key, title]) => makeCard(title, totals[key])));
        } catch (_) {
            if (id === request) cards.textContent = '暂时无法读取本机统计。';
        }
    }
    periods.addEventListener('click', event => {
        const button = event.target.closest('button[data-days]');
        if (!button || Number(button.dataset.days) === days) return;
        days = Number(button.dataset.days);
        for (const item of periods.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
        void render();
    });
    const refreshIfOpen = () => {
        if (section.classList.contains('active-section')) void render();
    };
    window.electronAPI?.onUsageStatisticsChanged(refreshIfOpen);
    window.addEventListener('aiui-usage-changed', refreshIfOpen);
    window.AIUIUsageSettings = { render };
})();
