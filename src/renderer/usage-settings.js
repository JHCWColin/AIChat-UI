(() => {
    'use strict';

    const section = document.getElementById('section-usage');
    const cards = document.getElementById('usage-cards');
    const periods = document.getElementById('usage-period');
    const view = document.getElementById('usage-view');
    const dailyContent = document.getElementById('usage-daily-content');
    const dailyHeading = document.getElementById('usage-daily-heading');
    const dailyDescription = document.getElementById('usage-daily-description');
    const format = new Intl.NumberFormat('zh-CN');
    const millions = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
    const tokenCount = count => count >= 1000000 ? millions.format(count / 1000000) + 'M' : format.format(count);
    const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const categories = [
        ['chat', '普通对话'],
        ['collaboration', '语音与桌面协作'],
        ['agent', 'Agent']
    ];
    const metricRows = [
        ['input', '输入（未缓存）'], ['output', '输出'], ['cacheRead', '缓存读取']
    ];
    let days = 0;
    let request = 0;
    let mode = 'chart';
    let daily;
    let renderedDays;

    const periodLabel = () => renderedDays ? `最近 ${renderedDays} 天` : '累计';

    function makeCard(title, totals) {
        const card = document.createElement('article');
        const heading = document.createElement('h4');
        heading.textContent = title;
        const summary = document.createElement('p');
        summary.className = 'usage-summary';
        const total = document.createElement('strong');
        const count = totals.input + totals.output;
        total.textContent = tokenCount(count);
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

    function makeTable(data) {
        const viewport = document.createElement('div');
        viewport.className = 'usage-table-scroll';
        viewport.tabIndex = 0;
        viewport.setAttribute('role', 'region');
        viewport.setAttribute('aria-label', periodLabel() + '每日用量表格');
        const table = document.createElement('table');
        const header = table.createTHead().insertRow();
        for (const title of ['日期', ...categories.map(([, label]) => label)]) {
            const cell = document.createElement('th');
            cell.scope = 'col';
            cell.textContent = title;
            header.append(cell);
        }
        const body = table.createTBody();
        for (const day of data) {
            const row = body.insertRow();
            const date = document.createElement('th');
            date.scope = 'row';
            date.textContent = fullDate.format(new Date(day.date));
            row.append(date);
            for (const [category] of categories) {
                const cell = row.insertCell();
                cell.textContent = tokenCount(day[category]);
                cell.title = format.format(day[category]);
            }
        }
        viewport.append(table);
        return viewport;
    }

    function makeChart(data) {
        const chart = document.createElement('div');
        chart.className = 'usage-chart';
        chart.setAttribute('role', 'group');
        chart.setAttribute('aria-label', periodLabel() + '用量堆叠柱状图');
        const plot = document.createElement('div');
        plot.className = 'usage-plot';
        plot.style.setProperty('--usage-columns', data.length);
        const max = data.reduce((largest, day) => Math.max(largest,
            categories.reduce((sum, [category]) => sum + day[category], 0)), 1);
        const magnitude = 10 ** Math.floor(Math.log10(max / 4));
        const step = Math.max(1, magnitude * [1, 2, 2.5, 5, 10].find(value => value >= max / (4 * magnitude)));
        const ticks = Math.ceil(max / step);
        const ceiling = step * ticks;
        for (let tick = 0; tick <= ticks; tick++) {
            const line = document.createElement('div');
            line.className = 'usage-gridline';
            line.style.bottom = `${100 * tick / ticks}%`;
            line.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.textContent = tokenCount(tick * step);
            line.append(label);
            plot.append(line);
        }

        const tooltip = document.createElement('div');
        tooltip.className = 'usage-tooltip';
        tooltip.setAttribute('aria-hidden', 'true');
        tooltip.hidden = true;
        const axisLabels = Math.min(5, data.length - 1);
        const labelIndexes = Array.from({ length: axisLabels + 1 }, (_, tick) =>
            Math.round(tick * (data.length - 1) / Math.max(1, axisLabels)));
        const bars = data.map((day, index) => {
            const bar = document.createElement('button');
            bar.type = 'button';
            bar.className = 'usage-bar';
            bar.tabIndex = index === 0 ? 0 : -1;
            const date = new Date(day.date);
            const details = categories.map(([key, label]) => `${label} ${format.format(day[key])}`);
            const dateLabel = day.endDate ? fullDate.formatRange(date, new Date(day.endDate)) : fullDate.format(date);
            bar.setAttribute('aria-label', [dateLabel, ...details].join('，'));
            const mark = document.createElement('span');
            mark.className = 'usage-bar-stack';
            for (const [category] of categories) {
                if (day[category] === 0) continue;
                const segment = document.createElement('span');
                segment.dataset.category = category;
                segment.style.height = `${100 * day[category] / ceiling}%`;
                mark.append(segment);
            }
            bar.append(mark);
            if (labelIndexes.includes(index)) {
                const label = document.createElement('span');
                label.className = 'usage-axis-date';
                if (index !== 0 && index !== data.length - 1 && index !== labelIndexes[Math.floor(labelIndexes.length / 2)]) {
                    label.classList.add('usage-axis-secondary');
                }
                label.setAttribute('aria-hidden', 'true');
                label.textContent = shortDate.format(date);
                bar.append(label);
            }
            const show = () => {
                const heading = document.createElement('strong');
                heading.textContent = dateLabel;
                tooltip.replaceChildren(heading, ...details.map(detail => {
                    const line = document.createElement('div');
                    line.textContent = detail;
                    return line;
                }));
                tooltip.hidden = false;
                tooltip.style.left = `${Math.max(0, Math.min(plot.clientWidth - tooltip.offsetWidth,
                    bar.offsetLeft + (bar.offsetWidth - tooltip.offsetWidth) / 2))}px`;
            };
            bar.onpointerenter = show;
            bar.onpointerleave = () => { if (document.activeElement !== bar) tooltip.hidden = true; };
            bar.onfocus = show;
            bar.onblur = () => { tooltip.hidden = true; };
            bar.onkeydown = event => {
                const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: data.length - 1 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                if (!bars[next]) return;
                bar.tabIndex = -1;
                bars[next].tabIndex = 0;
                bars[next].focus();
            };
            return bar;
        });
        plot.append(...bars, tooltip);
        chart.append(plot);
        return chart;
    }

    function renderDaily() {
        if (!daily) return;
        const groupSize = daily.length > 90 ? Math.ceil(daily.length / 90) : 1;
        const grouped = mode === 'chart' && groupSize > 1;
        dailyHeading.textContent = grouped ? I18N.t("分段 Token 用量") : I18N.t("每日 Token 用量");
        dailyDescription.textContent = `${periodLabel()}各模式的输入与输出 Token，含缓存`
            + (grouped ? I18N.t("。每柱最多汇总 {} 天。", (groupSize)) : '');
        if (mode === 'table') {
            dailyContent.replaceChildren(makeTable(daily));
            return;
        }
        const bars = grouped ? Array.from({ length: Math.ceil(daily.length / groupSize) }, (_, index) => {
            const slice = daily.slice(index * groupSize, (index + 1) * groupSize);
            const totals = categories.map(([category]) => [category, slice.reduce((sum, day) => sum + day[category], 0)]);
            return { date: slice[0].date, endDate: slice.at(-1).date, ...Object.fromEntries(totals) };
        }) : daily;
        dailyContent.replaceChildren(makeChart(bars));
    }

    async function render() {
        const id = ++request;
        try {
            const result = await window.AIUIRequestMetrics.readUsage(days, true);
            if (id !== request) return;
            cards.replaceChildren(...categories.map(([key, title]) => makeCard(title, result.totals[key])));
            if (renderedDays !== days || JSON.stringify(daily) !== JSON.stringify(result.daily)) {
                renderedDays = days;
                daily = result.daily;
                renderDaily();
            }
        } catch (_) {
            if (id !== request) return;
            I18N.bind(cards, "textContent", "暂时无法读取本机统计。");
            if (!daily) I18N.bind(dailyContent, "textContent", "暂时无法读取每日用量。");
        }
    }
    periods.addEventListener('click', event => {
        const button = event.target.closest('button[data-days]');
        if (!button || Number(button.dataset.days) === days) return;
        days = Number(button.dataset.days);
        for (const item of periods.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
        void render();
    });
    view.addEventListener('click', event => {
        const button = event.target.closest('button[data-view]');
        if (!button || mode === button.dataset.view) return;
        mode = button.dataset.view;
        for (const item of view.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
        renderDaily();
    });
    const refreshIfOpen = () => {
        if (section.classList.contains('active-section')) void render();
    };
    window.electronAPI?.onUsageStatisticsChanged(refreshIfOpen);
    window.addEventListener('aiui-usage-changed', refreshIfOpen);
    window.AIUIUsageSettings = { render };
})();
