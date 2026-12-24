(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const preferences = new URLSearchParams(location.search).has('preferences');
    if (preferences) document.body.classList.add('preferences-window');
    const capabilities = window.AIUIModelCapabilities;
    const modelCapability = model => capabilities.get(model, window.getBaseURL());
    let selectedCapability = modelCapability($('model-select').value);
    let selectedModel = $('model-select').value;
    let reasoningValue = selectedCapability.default;
    let settingsPending = false;
    let modelTrigger, modeTrigger, reasoningTrigger;
    let activePopover = null;
    let taskBase = null;
    let preferencesRefreshTimer;
    let runtimeApi = null;
    const originalAPIKey = window.getAPIKey;
    const originalBaseURL = window.getBaseURL;
    const originalEndpoint = window.getRequestEndpoint;
    window.getAPIKey = () => runtimeApi ? runtimeApi.key : originalAPIKey();
    window.getBaseURL = () => runtimeApi ? runtimeApi.base : originalBaseURL();
    window.getRequestEndpoint = () => runtimeApi ? runtimeApi.endpoint : originalEndpoint();
    function freezeRuntimeAPI() { runtimeApi = { key:originalAPIKey(),base:originalBaseURL(),endpoint:originalEndpoint() }; }
    const choices = new Set();
    const currentChat = () => chats.find(chat => chat.id === activeChatId);
    const icon = name => `<i data-lucide="${name}"></i>`;
    function savedReasoning() { try { return JSON.parse(localStorage.getItem('model_reasoning_settings') || '{}'); } catch (_) { return {}; } }
    function chooseReasoning(value) {
        reasoningValue = capabilities.accepts(selectedCapability,value) ? value : selectedCapability.default;
        const saved = savedReasoning(); saved[$('model-select').value] = reasoningValue;
        localStorage.setItem('model_reasoning_settings', JSON.stringify(saved));
        updateReasoningLabel();
    }
    function updateReasoningLabel() {
        if (!reasoningTrigger) return;
        const claude = selectedCapability.mechanism === 'adaptive-effort';
        const value = reasoningValue === 'default' ? 'Automatic' : capabilities.label(reasoningValue);
        reasoningTrigger.querySelector('.reasoning-value').textContent = value;
        reasoningTrigger.firstElementChild.textContent = claude ? 'Effort' : 'Reasoning depth';
        reasoningTrigger.disabled = !selectedCapability.values.some(value => value !== 'default');
        reasoningTrigger.title = claude ? 'Adaptive thinking · Effort' : selectedCapability.mechanism === 'fixed' ? 'This model has no adjustable reasoning control' : selectedCapability.mechanism;
        modelTrigger.querySelector('.selected-effort').textContent = isImageMode || reasoningTrigger.disabled ? '' : value;
    }
    function reasoningLabel(value) {
        if (value === 'default') return 'Automatic';
        if (value === 'persistent') return I18N.t('持续推理（persistent）');
        return `${capabilities.label(value)}${value === selectedCapability.default ? ' (default)' : ''}`;
    }
    function syncModel() {
        if (!modelTrigger) return;
        const model = $('model-select').value;
        const next = modelCapability(model);
        if (model !== selectedModel || next.route !== selectedCapability.route) {
            const saved = capabilities.normalizeDepth(savedReasoning()[model]);
            reasoningValue = capabilities.accepts(next,saved) ? saved : next.default;
            selectedModel = model;
        }
        selectedCapability = next;
        modelTrigger.querySelector('span').textContent = capabilities.displayName(model);
        modelTrigger.title = model ? I18N.t("选择模型 · {}", (model)) : I18N.t("选择模型");
        updateReasoningLabel();
    }
    function createPopover(label) {
        const node = document.createElement('div');
        node.className = 'choice-popover detail-surface'; node.setAttribute('role','dialog'); I18N.bind(node, 'aria-label', label);
        node.inert = true; document.body.append(node); choices.add(node); return node;
    }
    function closeChoices(restore = false) {
        for (const node of choices) { node.classList.remove('open'); node.inert = true; }
        activePopover?.trigger.setAttribute('aria-expanded','false');
        activePopover?.parent?.trigger.setAttribute('aria-expanded','false');
        if (restore) (activePopover?.parent || activePopover)?.trigger.focus();
        activePopover = null;
    }
    function closeReasoningPopover() {
        const child = activePopover;
        child.node.classList.remove('open');
        child.node.inert = true;
        child.trigger.setAttribute('aria-expanded','false');
        activePopover = child.parent;
        child.trigger.focus();
    }
    function positionPopover(node, trigger) {
        const rect = trigger.getBoundingClientRect();
        const maxHeight = Math.min(440, innerHeight * .75, innerHeight - 24);
        node.style.maxHeight = `${maxHeight}px`;
        const width = node.offsetWidth;
        node.style.left = `${Math.max(12, Math.min(node.dataset.align === 'left' ? rect.left : rect.right-width, innerWidth-width-12))}px`;
        const height = node.offsetHeight;
        node.style.top = `${Math.max(12, rect.top >= height + 12 ? rect.top-height-7 : Math.min(innerHeight-height-12,rect.bottom+7))}px`;
    }
    function openChoice(node, trigger, keepModel = false) {
        closeAttachMenu();
        hideContextBreakdown();
        const open = node.classList.contains('open');
        if (keepModel && open) { closeReasoningPopover(); return; }
        if (!keepModel) closeChoices();
        if (open) return;
        const parent = keepModel ? activePopover : null;
        node.inert = false; node.classList.add('open'); trigger.setAttribute('aria-expanded','true');
        activePopover = { node,trigger,parent }; positionPopover(node,trigger);
        (node.querySelector('input') || node.querySelector('button:not([hidden])'))?.focus();
    }
    function trigger(label, title) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'custom-select-trigger';
        button.innerHTML = `<span></span>${icon('chevron-down')}`; button.querySelector('span').textContent = label;
        button.setAttribute('aria-haspopup','dialog'); button.setAttribute('aria-expanded','false'); button.title = title; return button;
    }
    function option(value,label,description,selected,onSelect) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'choice-option';
        button.setAttribute('role','option'); button.setAttribute('aria-selected',String(selected));
        const check = document.createElement('span'); check.className = 'check'; check.textContent = selected ? '✓':'';
        const copy = document.createElement('span'); copy.textContent = label;
        if (description) { const small = document.createElement('small'); small.textContent = description; copy.append(small); }
        button.append(copy,check); button.onclick = () => onSelect(value); return button;
    }
    function initializeSelectors() {
        const select = $('model-select'); select.classList.add('native-select-source');
        modelTrigger = trigger(select.value,'选择模型'); modelTrigger.id = 'model-selector-trigger'; select.after(modelTrigger);
        const effort = document.createElement('span'); effort.className = 'selected-effort';
        modelTrigger.lastElementChild.replaceWith(effort);
        const modelPopover = createPopover('选择模型');
        modelPopover.classList.add('model-choice-popover');
        const list = document.createElement('div'); list.className = 'choice-options'; list.setAttribute('role','listbox');
        reasoningTrigger = trigger('Reasoning depth','Reasoning depth'); reasoningTrigger.classList.add('reasoning-footer');
        const value = document.createElement('span'); value.className = 'reasoning-value';
        reasoningTrigger.querySelector('svg,i').before(value);
        modelPopover.append(list,reasoningTrigger);
        function renderModels() {
            list.replaceChildren();
            for (const item of select.options) {
                const choice = option(item.value,item.value,'',select.value === item.value,value => {
                    select.value = value; select.dispatchEvent(new Event('change')); closeChoices(true);
                });
                choice.translate = false;
                if (item.textContent !== item.value) choice.title = item.textContent;
                list.append(choice);
            }
            reasoningTrigger.hidden = isImageMode;
        }
        modelTrigger.onclick = event => { event.stopPropagation(); renderModels(); openChoice(modelPopover,modelTrigger); };
        const reasoningPopover = createPopover('Reasoning depth');
        reasoningPopover.classList.add('reasoning-choice-popover');
        reasoningTrigger.onclick = event => {
            event.stopPropagation(); reasoningPopover.replaceChildren();
            const options = document.createElement('div'); options.className = 'choice-options'; options.setAttribute('role','listbox');
            for (const value of selectedCapability.values) options.append(option(value,reasoningLabel(value),
                selectedCapability.mechanism === 'adaptive-effort' ? 'Adaptive thinking · Effort' : '',
                value === reasoningValue,chosen => { chooseReasoning(chosen); closeReasoningPopover(); }));
            reasoningPopover.append(options);
            if (selectedCapability.maxBudget) {
                const form = document.createElement('form');
                form.className = 'reasoning-budget-form';
                const input = document.createElement('input');
                input.type = 'number';
                input.min = selectedCapability.minBudget;
                input.max = selectedCapability.maxBudget;
                input.required = true;
                input.placeholder = `${input.min}–${input.max}`;
                I18N.bind(input, "aria-label", "自定义推理 Token 上限");
                if (/^\d+$/.test(reasoningValue)) input.value = reasoningValue;
                const button = document.createElement('button');
                I18N.bind(button, "textContent", "应用");
                form.onsubmit = event => {
                    event.preventDefault();
                    chooseReasoning(input.value);
                    closeReasoningPopover();
                };
                form.append(input,button);
                reasoningPopover.append(form);
            }
            openChoice(reasoningPopover,reasoningTrigger,true);
        };
        select.addEventListener('change',syncModel);
        new MutationObserver(syncModel).observe(select,{ childList:true,subtree:true });
        const mode = $('agent-command-mode-select'); mode.classList.add('native-select-source');
        modeTrigger = trigger('','指令运行审批'); modeTrigger.id = 'command-mode-trigger';
        modeTrigger.lastElementChild.remove();
        $('agent-command-mode-bar').append(modeTrigger);
        const modePopover = createPopover('指令运行审批');
        modePopover.classList.add('mode-choice-popover');
        modeTrigger.onclick = event => {
            event.stopPropagation(); modePopover.replaceChildren();
            const heading = document.createElement('div'); heading.className = 'choice-heading'; heading.textContent = 'Command Mode';
            const options = document.createElement('div'); options.className = 'choice-options'; options.setAttribute('role','listbox');
            for (const item of mode.options) {
                options.append(option(item.value,item.textContent,'',mode.value === item.value,setMode));
            }
            modePopover.append(heading,options);
            openChoice(modePopover,modeTrigger);
        };
        function setMode(value) {
            closeChoices(true);
            if (mode.value === value) return;
            window.onAgentCommandModeChange(value);
            syncMode();
        }
        function syncMode() { syncCommandMode(); }
        new MutationObserver(syncMode).observe(mode,{ attributes:true,subtree:true,childList:true });
        mode.addEventListener('change',() => setTimeout(syncMode,0));
        const saved = capabilities.normalizeDepth(savedReasoning()[select.value]);
        if (capabilities.accepts(selectedCapability,saved)) reasoningValue = saved;
        syncModel(); syncMode();
    }
    function syncCommandMode() {
        if (!modeTrigger) return;
        const select = $('agent-command-mode-select');
        const label = select.selectedOptions[0]?.textContent || '';
        modeTrigger.dataset.mode = select.value;
        modeTrigger.firstElementChild.textContent = label;
        I18N.bind(modeTrigger, "title", "指令核准：{}", (label));
        modeTrigger.setAttribute('aria-label',modeTrigger.title);
    }
    function renderMetrics() {
        const chat = currentChat(), node = $('task-metrics');
        if (!node) return;
        const lastAnswer = [...(chat?.messages || [])].reverse().find(message => message.role === 'assistant' && !message.hidden);
        const token = $('token-estimate'), meter = $('context-meter');
        const parts = [];
        let speed = '';
        if (!chat?.messages.length || chat.lastRequestFailed) {
            token.style.display = 'none';
            meter.classList.remove('visible');
        } else if (!isImageMode && (isGenerating || !lastAnswer?.generatedImages?.length)) {
            const task = chat?.agentEnabled ? chat.agentTaskMetrics : chat?.lastRequestMetrics;
            if (task?.streamMs > 0 && task.output > 0) speed = `${(task.output/(task.streamMs/1000)).toFixed(1)} tok/s`;
            if (chat?.agentEnabled) parts.push(I18N.t('{} 轮 {} 步', Number(chat.agentCompletedRounds || 0), Number(chat.modelRequestSteps || 0)));
            if (task?.hasUsage && task.input > 0) parts.push(I18N.t('缓存命中 {}%', (task.cached / task.input * 100).toFixed(1)));
        }
        const gap = '   ';
        const extra = parts.join(gap);
        const metrics = [speed, extra].filter(Boolean).join(gap);
        if (node.textContent !== metrics) {
            node.textContent = speed || extra;
            if (speed && extra) {
                const secondary = document.createElement('span');
                secondary.className = 'task-metrics-secondary';
                secondary.textContent = gap + extra;
                node.append(secondary);
            }
        }
        $('context-breakdown-metrics').textContent = metrics;
        $('context-estimate-shell').classList.toggle('has-details',
            Boolean(metrics || (token.style.display !== 'none' && token.textContent) || meter.classList.contains('visible')));
    }
    function renderSidebarContext() {
        const container = $('agent-sidebar-context'); if (!container) return;
        const available = $('context-meter').classList.contains('visible');
        container.parentElement.hidden = !available;
        if (!available) { container.replaceChildren(); return; }
        const original = $('context-breakdown'); const clone = original.cloneNode(true);
        clone.removeAttribute('id'); clone.removeAttribute('role'); clone.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
        clone.querySelector('.context-breakdown-metrics')?.remove();
        clone.classList.remove('is-open'); container.replaceChildren(clone);
    }
    const ACTIVITY_ROWS = [
        { key: 'files', label: '探索文件' },
        { key: 'commands', label: '运行指令' },
        { key: 'web', label: '浏览网页' },
        { key: 'writes', label: '文件变更' }
    ];
    const ROLL_MARKUP = '<span class="metric-roll-window"><span class="metric-roll-tape"><span class="metric-roll-cell"></span><span class="metric-roll-cell"></span></span></span>';

    function formatMetric(value) { return Number(value || 0).toLocaleString('zh-CN'); }

    function rollCells(el) {
        const tape = el ? el.querySelector('.metric-roll-tape') : null;
        return tape ? tape.children : null;
    }

    function setMetricDirect(el, text) {
        const cells = rollCells(el);
        if (!cells) { el.textContent = text; return; }
        cells[0].textContent = text;
        cells[1].textContent = '';
        const tape = cells[0].parentElement;
        tape.style.transition = 'none';
        tape.style.transform = 'translateY(0)';
    }

    function rollMetricTo(el, text) {
        const cells = rollCells(el);
        if (!cells || matchMedia('(prefers-reduced-motion: reduce)').matches) { setMetricDirect(el, text); return; }
        const tape = cells[0].parentElement;
        cells[1].textContent = cells[0].textContent;
        cells[0].textContent = text;
        tape.style.transition = 'none';
        tape.style.transform = 'translateY(-100%)';
        void tape.offsetWidth;
        tape.style.transition = 'transform .3s cubic-bezier(.25, .7, .25, 1)';
        tape.style.transform = 'translateY(0)';
    }

    function bump(row) {
        if (!row) return;
        row.classList.remove('is-bumping');
        void row.offsetWidth;
        row.classList.add('is-bumping');
        clearTimeout(row._bumpTimer);
        row._bumpTimer = setTimeout(() => row.classList.remove('is-bumping'), 520);
    }

    function updateRollingMetric(el, text) {
        if (!el.firstChild) el.innerHTML = ROLL_MARKUP;
        if (el.dataset.value === undefined) {
            el.dataset.value = text;
            setMetricDirect(el, text);
            return false;
        }
        if (el.dataset.value === text) return false;
        el.dataset.value = text;
        rollMetricTo(el, text);
        return true;
    }

    function applyMetric(name, target, prefix = '') {
        const el = $('agent-sidebar-diff')?.querySelector('[data-metric="' + name + '"]');
        if (el && updateRollingMetric(el, prefix + formatMetric(target))) bump(el.closest('.agent-sidebar-metric'));
    }

    function renderSidebarDiff(chat) {
        const section = $('agent-sidebar-diff-section'), box = $('agent-sidebar-diff');
        if (!section || !box) return;
        const stats = chat && chat.agentActivity ? chat.agentActivity : {};
        const values = {
            files: Number(stats.files) || 0,
            commands: Number(stats.commands) || 0,
            web: Number(stats.web) || 0,
            writes: Number(stats.writes) || 0
        };
        const added = Number(stats.added) || 0;
        const removed = Number(stats.removed) || 0;
        const visible = ACTIVITY_ROWS.filter(row => values[row.key] > 0).map(row => row.key);
        const hasDiff = added > 0 || removed > 0;
        section.hidden = !visible.length && !hasDiff;
        if (section.hidden) { box.replaceChildren(); box.dataset.signature = ''; return; }
        if (box.dataset.chatId !== String(chat.id)) {
            box.dataset.chatId = String(chat.id);
            box.dataset.signature = '';
        }
        const signature = visible.join(',') + '|d' + (added > 0 ? 1 : 0) + (removed > 0 ? 1 : 0);
        if (box.dataset.signature !== signature) {
            box.dataset.signature = signature;
            box.replaceChildren();
            for (const key of visible) {
                const row = document.createElement('div'); row.className = 'agent-sidebar-metric';
                const label = document.createElement('span'); label.className = 'agent-sidebar-metric-label';
                const meta = ACTIVITY_ROWS.find(item => item.key === key);
                if (meta) I18N.bind(label, 'textContent', meta.label);
                else label.textContent = key;
                const value = document.createElement('span'); value.className = 'agent-sidebar-metric-value';
                value.dataset.metric = key; value.innerHTML = ROLL_MARKUP;
                row.append(label, value); box.append(row);
            }
            if (hasDiff) {
                const row = document.createElement('div'); row.className = 'agent-sidebar-metric';
                const label = document.createElement('span'); label.className = 'agent-sidebar-metric-label';
                I18N.bind(label, "textContent", "代码变更");
                const wrap = document.createElement('span'); wrap.className = 'agent-sidebar-diff-value';
                if (added > 0) {
                    const value = document.createElement('span'); value.className = 'diff-add';
                    value.dataset.metric = 'added'; value.innerHTML = ROLL_MARKUP; wrap.append(value);
                }
                if (removed > 0) {
                    const value = document.createElement('span'); value.className = 'diff-remove';
                    value.dataset.metric = 'removed'; value.innerHTML = ROLL_MARKUP; wrap.append(value);
                }
                row.append(label, wrap); box.append(row);
            }
        }
        for (const key of visible) applyMetric(key, values[key]);
        if (added > 0) applyMetric('added', added, '+');
        if (removed > 0) applyMetric('removed', removed, '-');
    }

    async function renderSidebar() {
        if (!$('agent-info-toggle')) return;
        const chat = currentChat(), agent = Boolean(chat?.agentEnabled);
        const available = agent && !matchMedia('(max-width:899px), (max-aspect-ratio:1/1)').matches && $('main-content').clientWidth >= 760;
        $('agent-info-toggle').hidden = !available;
        document.body.classList.toggle('agent-sidebar-unavailable',!available);
        if (!available && document.body.classList.contains('agent-info-open')) document.body.classList.remove('agent-info-open');
        const open = available && document.body.classList.contains('agent-info-open');
        $('agent-info-toggle').setAttribute('aria-expanded',String(open));
        $('agent-info-sidebar').inert = !open;
        if (!open) return;
        renderSidebarContext();
        renderSidebarDiff(chat);
        const plans = $('agent-sidebar-plan'); plans.replaceChildren();
        const plan = chat.agentPlan;
        $('agent-sidebar-plan-section').hidden = !plan?.steps?.length;
        for (const item of plan?.steps || []) {
            const row = document.createElement('div'); row.className = 'sidebar-plan-step'; row.dataset.status = item.status;
            const marker = document.createElement('span'); marker.textContent = item.status === 'completed' ? '✓':item.status === 'in_progress' ? '◉':'○';
            const text = document.createElement('span'); text.textContent = item.step; row.append(marker,text); plans.append(row);
        }
        const running = (chat.messages || []).filter(m => m.toolName === 'run_shell' && m.status === 'running').map(m => ({ command:m.arguments?.command, executionId:m.executionId }));
        try { const result = await window.electronAPI?.listAgentProcesses(); if (currentChat() !== chat) return; for (const process of result?.processes || []) if (process.running) running.push(process); } catch (_) {}
        const processes = $('agent-sidebar-processes'); processes.replaceChildren(); $('agent-sidebar-process-section').hidden = !running.length;
        for (const process of running) {
            const row = document.createElement('div'); row.className = 'sidebar-process';
            const text = document.createElement('span'); text.textContent = process.command || process.processId; text.title = text.textContent;
            const stop = document.createElement('button'); stop.type = 'button'; I18N.bind(stop, "textContent", "终止");
            stop.onclick = async () => { stop.disabled = true; try { if (process.executionId) await window.electronAPI.cancelAgentExecution(process.executionId); else await window.electronAPI.executeAgentTool({ chatId:chat.id,name:'stop_process',arguments:{ process_id:process.processId } }); } finally { renderSidebar(); } };
            row.append(text,stop); processes.append(row);
        }
    }
    function initializeSidebar() {
        const button = document.createElement('button'); button.type = 'button'; button.id = 'agent-info-toggle'; I18N.bind(button, "title", "Agent 侧栏"); I18N.bind(button, "aria-label", "切换 Agent 侧栏"); button.setAttribute('aria-expanded','false'); button.innerHTML = icon('panel-right'); button.hidden = true;
        document.querySelector('main>header').append(button);
        const sidebar = document.createElement('aside'); sidebar.id = 'agent-info-sidebar'; sidebar.className = 'agent-info-sidebar'; sidebar.inert = true;
        sidebar.innerHTML = `<div class="agent-info-sidebar-content"><section><h3 data-i18n="上下文详细用量">${I18N.escape(I18N.t("上下文详细用量"))}</h3><div id="agent-sidebar-context"></div></section><section id="agent-sidebar-diff-section" hidden><h3 data-i18n="统计信息">${I18N.escape(I18N.t("统计信息"))}</h3><div id="agent-sidebar-diff"></div></section><section id="agent-sidebar-process-section" hidden><h3 data-i18n="正在运行">${I18N.escape(I18N.t("正在运行"))}</h3><div id="agent-sidebar-processes"></div></section><section id="agent-sidebar-plan-section" hidden><h3 data-i18n="任务计划">${I18N.escape(I18N.t("任务计划"))}</h3><div id="agent-sidebar-plan"></div></section></div>`;
        $('main-content').append(sidebar);
        button.onclick = () => { if (button.hidden) return; const open = document.body.classList.toggle('agent-info-open'); button.setAttribute('aria-expanded',String(open)); renderSidebar(); };
        const toolbar = document.createElement('div'); toolbar.className = 'history-toolbar';
        const newChat = $('sidebar').querySelector('button[onclick="createNewChat()"]'); newChat.id = 'history-new-chat'; I18N.bind(newChat, "title", "新建对话"); I18N.bind(newChat, "aria-label", "新建对话"); newChat.innerHTML = icon('plus');
        const collapse = document.createElement('button'); collapse.id = 'history-collapse'; collapse.type = 'button'; I18N.bind(collapse, "title", "收起历史会话"); collapse.setAttribute('aria-label',collapse.title); collapse.innerHTML = icon('panel-left-close'); collapse.onclick = () => { if (innerWidth < 768) toggleSidebar(false); else document.body.classList.add('history-collapsed'); }; toolbar.append(newChat,collapse); $('sidebar').prepend(toolbar);
        if (!preferences) AIUIHome.install(toolbar, { choices, openChoice, closeChoices, createPopover, option });
        const header = document.querySelector('main>header');
        const headerControls = document.createElement('div'); headerControls.className = 'header-history-controls';
        const mobileToggle = header.querySelector('button[onclick="toggleSidebar(true)"]'); I18N.bind(mobileToggle, "aria-label", "展开历史会话");
        const restore = document.createElement('button'); restore.type = 'button'; restore.id = 'history-restore'; I18N.bind(restore, "title", "展开历史会话"); restore.setAttribute('aria-label',restore.title); restore.innerHTML = icon('panel-left-open'); restore.onclick = () => document.body.classList.remove('history-collapsed');
        const headerNew = newChat.cloneNode(true); headerNew.id = 'header-new-chat'; headerNew.onclick = () => createNewChat();
        headerControls.append(restore,mobileToggle,headerNew); header.prepend(headerControls);
        const metrics = document.createElement('span'); metrics.id = 'task-metrics'; metrics.className = 'task-metrics'; $('context-estimate-shell').append(metrics);
        new ResizeObserver(() => positionContextBreakdown()).observe($('context-estimate-shell'));
        new ResizeObserver(() => renderSidebar()).observe($('main-content'));
        new MutationObserver(() => { renderMetrics(); renderSidebar(); }).observe(document.body,{ attributes:true,attributeFilter:['class'] });
        // Process state changes outside model requests (background completion).
        setInterval(() => { if (!preferences && document.body.classList.contains('agent-info-open')) renderSidebar(); },1200);
    }
    function addSetting(section,id,label,type,value,description,beforeId) {
        const row = document.createElement('div'); row.className = 'flex items-center justify-between bg-[#1a1a1a] rounded-xl p-4 border border-gray-700';
        const copy = document.createElement('div'); copy.className = 'flex flex-col pr-3 min-w-0';
        const title = document.createElement('label'); title.htmlFor = id; title.className = 'text-sm font-medium text-gray-200'; title.textContent = label;
        const input = document.createElement('input'); input.id = id; input.type = type;
        const small = document.createElement('span'); small.id = `${id}-hint`; small.className = 'text-[11px] text-gray-500 mt-0.5'; small.textContent = description;
        input.setAttribute('aria-describedby',small.id); copy.append(title,small); row.append(copy);
        if (type === 'checkbox') {
            input.checked = value; input.setAttribute('role','switch');
            const toggle = document.createElement('label'); toggle.className = 'cloud-toggle shrink-0';
            const slider = document.createElement('span'); slider.className = 'slider'; slider.setAttribute('aria-hidden','true');
            toggle.append(input,slider); row.append(toggle);
        } else {
            input.value = value; input.min = '1'; input.max = '30'; input.step = '1'; input.inputMode = 'numeric';
            const stepper = document.createElement('div'); stepper.className = 'setting-stepper';
            const normalize = () => { input.value = String(Math.max(1,Math.min(30,Math.round(Number(input.value) || 6)))); };
            function stepButton(direction,name) {
                const button = document.createElement('button'); button.type = 'button'; button.innerHTML = icon(name);
                button.setAttribute('aria-label',`${direction < 0 ? '减少':'增加'}${label}`);
                button.onclick = () => { normalize(); input.value = String(Math.max(1,Math.min(30,Number(input.value)+direction))); input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); };
                return button;
            }
            input.addEventListener('change',normalize);
            stepper.append(stepButton(-1,'minus'),input,stepButton(1,'plus')); row.append(stepper);
        }
        $(section).insertBefore(row, beforeId ? $(beforeId) : null);
        return input;
    }
    function appearance() {
        const accent = getComputedStyle(document.body).getPropertyValue('--accent-strong').trim();
        window.electronAPI?.updateAppearance({ theme:document.body.classList.contains('theme-dark') ? 'dark':'light', accent });
    }
    function refreshPreferences() {
        setTheme(localStorage.getItem('theme') || 'light',false); setAccentColor(localStorage.getItem('accent_color') || 'green',false);
        window.applyLiquidGlassPreference?.();
        appearance();
        window.stopDisabledAutoRead?.();
        if (isGenerating || contextCompactionRunning || window._audioChatRunning || window._desktopWorkRunning) { settingsPending = true; return; }
        settingsPending = false;
        systemPrompt = localStorage.getItem('sys_prompt') || '';
        maxTokensLimit = Number(localStorage.getItem('max_tokens_limit') || '0');
        autoSummaryInterval = Number(localStorage.getItem('auto_summary_interval') || '0');
        developerModeEnabled = localStorage.getItem('developer_mode') === 'true';
        logLevel = localStorage.getItem('log_level') || 'info'; recordLogsEnabled = localStorage.getItem('record_logs') === 'true';
        mathRenderingEnabled = localStorage.getItem('math_rendering_enabled') !== 'false';
        autoUpdateEnabled = localStorage.getItem('auto_update_enabled') !== 'false';
        currentFontSize = localStorage.getItem('font_size') || 'medium'; setFontSize(currentFontSize);
        currentLayoutMode = localStorage.getItem('layout_mode') || 'classic'; applyLayoutMode(currentLayoutMode);
        selectedBackgroundImage = Number(localStorage.getItem('bg_image') || '1'); updateBackgroundImage();
        currentCanvasFontSize = localStorage.getItem('canvas_font_size') || 'medium'; setCanvasFontSize(currentCanvasFontSize);
        applyTextModelList(loadModelList(),localStorage.getItem('selected_model')); autoResize($('user-input')); syncModel(); syncAppStateToMain();
    }
    function initializeChatScroll() {
        const transcript = $('messages-wrapper');
        const button = $('scroll-to-bottom');
        let pendingFrame = false;
        let lastFollowFrame = 0;
        const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
        // Only deliberate navigation to the end or a new send resumes following.
        let following = true;
        let lastTop = transcript.scrollTop;
        let anchor = null;
        let flight = 0;

        // Fill only the unused part of this turn. A pseudo-element keeps the
        // Agent footer and the transcript's real last child in their usual places.
        function reserveReplySpace() {
            if (!anchor) return;
            if (!anchor.isConnected) {
                const rows = transcript.querySelectorAll('.user-message-row');
                anchor = rows[rows.length - 1];
                if (flight) anchor?.classList.add('sending-message');
            }
            if (!anchor) return transcript.style.removeProperty('--reply-space');
            const style = getComputedStyle(transcript);
            let last = transcript.lastElementChild;
            while (last && !last.offsetHeight) last = last.previousElementSibling;
            const used = last ? last.offsetTop + last.offsetHeight - anchor.offsetTop : 0;
            const room = transcript.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - used;
            transcript.style.setProperty('--reply-space', Math.max(0, Math.floor(room)) + 'px');
        }
        function stopFlight() {
            cancelAnimationFrame(flight);
            flight = 0;
            anchor?.classList.remove('sending-message');
            transcript.style.removeProperty('--send-offset');
        }
        function pause() {
            stopFlight();
            following = false;
            lastFollowFrame = 0;
            scheduleUpdate();
        }
        function reset() {
            stopFlight();
            following = true;
            lastFollowFrame = 0;
            anchor = null;
            transcript.style.removeProperty('--reply-space');
            lastTop = transcript.scrollTop;
        }
        function sent(row) {
            if (!row) return;
            reset();
            if (localStorage.getItem('send_animation') === 'false') return scrollChatToBottom();
            following = false;
            anchor = row;
            reserveReplySpace();
            const top = row.offsetTop - parseFloat(getComputedStyle(transcript).paddingTop);
            const distance = Math.max(0, transcript.clientHeight - row.offsetHeight - 48);
            const start = performance.now();
            row.classList.add('sending-message');
            function advance(now) {
                const progress = reducedMotion.matches ? 1 : Math.min(1, Math.max(0, now - start) / 420);
                const position = top - distance * (1 - progress) ** 3;
                // In a short conversation there is no history to scroll through.
                transcript.style.setProperty('--send-offset', Math.max(0, -position) + 'px');
                transcript.scrollTop = Math.max(0, position);
                lastTop = transcript.scrollTop;
                if (progress < 1) flight = requestAnimationFrame(advance);
                else { stopFlight(); scheduleUpdate(); }
            }
            advance(start);
        }
        function beforeRender(sameChat) {
            if (!sameChat) reset();
            if (following) return () => {
                lastTop = transcript.scrollTop;
                scrollChatToBottom();
            };
            const top = transcript.scrollTop;
            return () => {
                reserveReplySpace();
                transcript.scrollTop = top;
                lastTop = transcript.scrollTop;
            };
        }
        window.chatScroll = { sent, beforeRender, scheduleUpdate, get following() { return following; } };
        function updateScroll(now) {
            pendingFrame = false;
            const top = transcript.scrollTop;
            const remaining = transcript.scrollHeight - transcript.clientHeight - top;
            // Track the changing bottom with one animation. Restarting a native smooth
            // scroll for every token repeatedly resets its acceleration.
            if (following && remaining > 1) {
                const elapsed = lastFollowFrame ? now - lastFollowFrame : 16;
                const step = reducedMotion.matches || remaining < 4 ? remaining :
                    Math.min(remaining, Math.max(1, remaining * (1 - Math.exp(-elapsed / 60))));
                transcript.scrollTop = top + step;
                lastTop = transcript.scrollTop;
                lastFollowFrame = now;
                if (step < remaining && lastTop > top) scheduleUpdate();
            } else lastFollowFrame = 0;
            const hasMoreBelow = !following && !flight && transcript.clientHeight > 0 && remaining > 2;
            transcript.classList.toggle('has-more-below',hasMoreBelow);
            if (!hasMoreBelow && document.activeElement === button) transcript.focus({ preventScroll:true });
            button.inert = !hasMoreBelow;
        }
        function scheduleUpdate() {
            if (pendingFrame) return;
            pendingFrame = true;
            requestAnimationFrame(updateScroll);
        }
        const sizes = new ResizeObserver(() => {
            reserveReplySpace();
            scheduleUpdate();
        });
        sizes.observe(transcript);
        for (const child of transcript.children) sizes.observe(child);
        new MutationObserver(records => {
            for (const { removedNodes,addedNodes } of records) {
                for (const node of removedNodes) if (node.nodeType === Node.ELEMENT_NODE) sizes.unobserve(node);
                for (const node of addedNodes) if (node.nodeType === Node.ELEMENT_NODE) sizes.observe(node);
            }
            scheduleUpdate();
        }).observe(transcript,{ childList:true });
        transcript.addEventListener('scroll', () => {
            const top = transcript.scrollTop;
            const remaining = transcript.scrollHeight - transcript.clientHeight - top;
            if (!flight && top < lastTop - 1 && remaining > 2) pause();
            if (!flight && top > lastTop && remaining <= 2) following = true;
            lastTop = top;
            scheduleUpdate();
        }, { passive:true });
        transcript.addEventListener('wheel', event => {
            if (event.deltaY < 0 && transcript.scrollTop > 0) pause();
        }, { passive:true });
        transcript.addEventListener('touchstart', () => {
            if (flight) pause();
        }, { passive:true });
        transcript.addEventListener('keydown', event => {
            if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) && event.target === transcript) pause();
        });
        button.addEventListener('click', () => {
            reset();
            scrollChatToBottom();
        });
        scheduleUpdate();
    }
    function initializeSettings() {
        addSetting('section-ai-chat','input-max-lines','输入框最大行数','number',Number(localStorage.getItem('input_max_lines')) || 6,'超过此行数后在输入框内滚动。','stream-text-fade-card');
        addSetting('section-agent','agent-native-notifications','任务完成或需要回答时发送系统通知','checkbox',localStorage.getItem('agent_native_notifications') !== 'false','仅在主窗口未激活时通知，并播放系统通知音效。','agent-command-additions-card');
        const keepAwake = addSetting('section-agent', 'agent-keep-awake', '运行时使系统保持唤醒', 'checkbox',
            localStorage.getItem('agent_keep_awake') !== 'false',
            'AIUI 打开时防止电脑因闲置而休眠，让计划任务可以继续运行。显示器仍可关闭，合上笔记本电脑屏幕仍会使电脑休眠。', 'agent-command-additions-card');
        if (!preferences) window.electronAPI?.setAgentKeepAwake?.(keepAwake.checked);
        addSetting('developer-options','enhanced-tool-parser','增强的工具调用解析','checkbox',localStorage.getItem('enhanced_tool_parser') === 'true','兼容 Dot / Liquid 平台的特殊工具标记，默认关闭。');
        const immediateSettings = {
            'sys-prompt':'sys_prompt',
            'voice-xf-appid-input':'voice_xf_appid',
            'voice-xf-key-input':'voice_xf_key', 'voice-xf-secret-input':'voice_xf_secret',
            'voice-preset-probability':'voice_preset_probability',
            'voice-tts-ignore-parentheses':'voice_tts_ignore_parentheses',
            'voice-auto-read':'voice_auto_read',
            'desktop-shortcut-input':'desktop_shortcut', 'desktop-image-quality-input':'desktop_image_quality',
            'desktop-skip-b-preset-input':'desktop_skip_b_preset', 'desktop-auto-screenshot-input':'desktop_auto_screenshot',
            'math-render-toggle':'math_rendering_enabled', 'auto-update-toggle':'auto_update_enabled',
            'developer-mode-toggle':'developer_mode', 'record-logs-toggle':'record_logs',
            'input-max-lines':'input_max_lines',
            'agent-native-notifications':'agent_native_notifications', 'agent-keep-awake':'agent_keep_awake',
            'agent-tool-prompt-default':'agent_tool_prompt_default', 'enhanced-tool-parser':'enhanced_tool_parser'
        };
        function persistImmediateSetting(event) {
            const input = event.target;
            const section = input.closest('.settings-content-section');
            if (!section || section.id === 'section-api' || input.disabled || input.readOnly) return;
            if (section.id === 'section-voice-chat' && persistVoiceFishInput(input)) return;
            const key = immediateSettings[input.id];
            if (key) {
                const value = input.type === 'checkbox' ? String(input.checked) : input.id === 'input-max-lines'
                    ? String(Math.max(1,Math.min(30,Math.round(Number(input.value) || 6)))) : input.value;
                settingStorage.setItem(key,value);
                if (key === 'voice_auto_read') window.stopDisabledAutoRead?.();
                if (key === 'agent_keep_awake' && event.type === 'change') window.electronAPI?.setAgentKeepAwake?.(input.checked);
                if (input.id === 'sys-prompt') systemPrompt = input.value;
            }
            if (input.name === 'auto-summary-interval') onContextSettingChange();
            if (section.id === 'section-agent' && !key && event.type === 'change') saveAgentCommandSettings();
            window.electronAPI?.preferencesChanged();
        }
        $('settings-modal').addEventListener('input',persistImmediateSetting);
        $('settings-modal').addEventListener('change',persistImmediateSetting);
        $('settings-modal').addEventListener('click',event => {
            const button = event.target.closest('button'), image = event.target.closest('[id^="bg-thumb-"]');
            if (image) localStorage.setItem('bg_image',String(selectedBackgroundImage));
            if (button?.classList.contains('layout-btn')) localStorage.setItem('layout_mode',currentLayoutMode);
            if (image || button?.closest('.settings-content-section:not(#section-api, #section-usage)')) window.electronAPI?.preferencesChanged();
        });
        const originalSave = window.saveSettings;
        window.saveSettings = function(...args) {
            localStorage.setItem('input_max_lines',String(Math.max(1,Math.min(30,Number($('input-max-lines').value) || 6))));
            localStorage.setItem('agent_native_notifications',String($('agent-native-notifications').checked));
            localStorage.setItem('enhanced_tool_parser',String($('enhanced-tool-parser').checked));
            const result = originalSave.apply(this,args); window.electronAPI?.preferencesChanged(); return result;
        };
        const reset = document.querySelector('button[onclick="resetModelListEditor()"]');
        const fetchModels = document.createElement('button'); fetchModels.type = 'button'; I18N.bind(fetchModels, "textContent", "获取可用模型"); fetchModels.className = reset.className; fetchModels.style.marginLeft = 'auto'; reset.before(fetchModels);
        const error = document.createElement('p'); error.className = 'text-xs text-red-500 mt-2'; error.hidden = true; $('model-list-input').after(error);
        fetchModels.onclick = async () => {
            fetchModels.disabled = true; I18N.bind(fetchModels, "textContent", "正在获取…"); error.hidden = true;
            const failures = [];
            try {
                const base = new URL($('base-url-input').value.trim());
                const key = $('api-key-input').value.trim();
                const root = base.href.replace(/\/(?:v1beta\/openai|v1|v1beta|api)\/?$/, '').replace(/\/$/, '');
                const candidates = [...new Set([`${base.href.replace(/\/$/,'')}/models`,`${root}/v1/models`,`${root}/models`,`${root}/api/tags`,`${root}/v1beta/models`])];
                for (const endpoint of candidates) {
                    try {
                        const response = await fetch(endpoint,{ headers:{ Authorization:`Bearer ${key}`,'x-api-key':key,'x-goog-api-key':key,'anthropic-version':'2023-06-01' },signal:AbortSignal.timeout(5000) });
                        if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error(`${response.status} ${detail.error?.message || response.statusText}`); }
                        const data = await response.json(); const items = Array.isArray(data) ? data:data.data || data.models || data.result?.models;
                        const models = normalizeModelList((Array.isArray(items) ? items:[]).map(item => typeof item === 'string' ? item:item.id || item.name || item.model).filter(Boolean).map(name => name.replace(/^models\//,'')));
                        if (!models.length) throw new Error('模型列表为空或格式不支持');
                        $('model-list-input').value = models.join('\n'); markApiSettingsDirty(); return;
                    } catch (reason) { failures.push(`${new URL(endpoint).pathname}: ${reason.message}`); }
                }
                throw new Error(failures.join('；'));
            } catch (reason) { I18N.bind(error, "textContent", "后端服务器未返回模型列表：{}", (reason.message)); error.hidden = false; }
            finally { fetchModels.disabled = false; I18N.bind(fetchModels, "textContent", "获取可用模型"); }
        };
        if (preferences) {
            const close = async () => {
                if (apiSettingsDirty) { if (!confirm(I18N.t("API 配置已修改但尚未保存，是否保存更改？"))) return; if (!saveSettings(true)) return; }
                await window.electronAPI?.closePreferences();
            };
            window.toggleSettings = close;
            window.electronAPI?.onPreferencesClose(close);
            setInterval(async () => {
                const state = await window.electronAPI?.getPreferencesState();
                if (!state) return;
                isGenerating = state.generating; contextCompactionRunning = state.compaction; window._audioChatRunning = state.audio; window._desktopWorkRunning = state.desktop;
                window.isAgentTaskRunning = () => state.agentRunning; updateSettingsLocks();
            },1200);
        } else {
            window.electronAPI?.onPreferencesChanged(refreshPreferences);
            window.addEventListener('storage',event => {
                if (!event.key || ['aiui_locale','ai_chats','selected_model','model_reasoning_settings','model_list','api_key','base_url','max_tokens_limit','request_endpoint','log_records'].includes(event.key)) return;
                clearTimeout(preferencesRefreshTimer); preferencesRefreshTimer = setTimeout(refreshPreferences,80);
            });
            setInterval(() => { if (settingsPending && !isGenerating && !contextCompactionRunning && !window._audioChatRunning && !window._desktopWorkRunning) refreshPreferences(); },400);
        }
        new MutationObserver(appearance).observe(document.body,{ attributes:true,attributeFilter:['class','data-accent-color'] }); appearance();
    }
    window.AIUIEnhancements = {
        updateRollingMetric,
        closeChoices, createPopover, openChoice,
        refreshAgentSidebar:() => { if (document.body.classList.contains('agent-info-open')) renderSidebar(); },
        reasoningFor:model => {
            const cap = modelCapability(model);
            const value = model === selectedModel && cap.route === selectedCapability.route ? reasoningValue : savedReasoning()[model];
            return capabilities.accepts(cap,value) ? value : cap.default;
        },
        modelRequest:() => { const chat = currentChat(); if (!chat) return; chat.modelRequestSteps = (chat.modelRequestSteps || 0)+1; chat.lastRequestFailed = false; renderMetrics(); },
        beginRequestTask:() => { freezeRuntimeAPI(); syncAppStateToMain(); },
        endRequestTask:() => { runtimeApi = null; syncAppStateToMain(); },
        taskStart:chat => { freezeRuntimeAPI(); chat.agentTaskMetrics = { input:0,cached:0,output:0,streamMs:0,hasUsage:false }; taskBase = { ...chat.agentTaskMetrics }; chat.lastRequestFailed = false; renderMetrics(); syncAppStateToMain(); },
        requestMetrics:(chat,state,done = false,fallback = 0) => {
            if (done) state.metricsDone = true;
            if (!done && AIUIRequestMetrics.needsEstimate(state) && !state.counting && state.last !== null &&
                (state.countedAt === undefined || (state.last > state.countedThrough && performance.now() - state.countedAt > 250))) {
                state.counting = true;
                state.countedAt = performance.now();
                state.countedThrough = state.last;
                AIUIRequestMetrics.estimateOutput(state, chat.agentModel || getSelectedModelName()).then(count => {
                    state.localOutput = count;
                    if (!state.metricsDone) window.AIUIEnhancements.requestMetrics(chat,state);
                }).finally(() => { state.counting = false; });
            }
            const request = AIUIRequestMetrics.finish(state,fallback);
            if (chat.agentEnabled && chat.agentTaskMetrics) {
                if (!taskBase) taskBase = { ...chat.agentTaskMetrics };
                chat.agentTaskMetrics = { input:taskBase.input+request.input,cached:taskBase.cached+request.cached,output:taskBase.output+request.output,streamMs:taskBase.streamMs+request.streamMs,hasUsage:taskBase.hasUsage || request.hasUsage };
                if (done) taskBase = { ...chat.agentTaskMetrics };
            } else chat.lastRequestMetrics = request;
            renderMetrics();
        },
        taskEnd:(chat, completed) => {
            if (completed) {
                chat.agentCompletedRounds = (chat.agentCompletedRounds || 0)+1;
                if (localStorage.getItem('agent_native_notifications') !== 'false') window.electronAPI?.notifyAgent({ type:'completed',body:chat.title || '当前任务已完成' });
            }
            runtimeApi = null; taskBase = null; renderMetrics(); updateTokenEstimate(); renderSidebar(); syncAppStateToMain();
        },
        failed:chat => { chat.lastRequestFailed = true; renderMetrics(); },
        context:() => { renderSidebarContext(); renderMetrics(); },
        requestContextRefresh:() => { updateTokenEstimate(); renderSidebar(); },
        changed:() => {
            renderMetrics(); renderSidebar(); syncModel();
            syncCommandMode();
        },
        notifyQuestion:text => { if (localStorage.getItem('agent_native_notifications') !== 'false') window.electronAPI?.notifyAgent({ type:'question',body:text }); },
        preferences
    };
    document.addEventListener('pointerdown',event => {
        if (!activePopover?.trigger.contains(event.target) && ![...choices].some(node => node.contains(event.target)) &&
            !event.target.closest('.custom-select-trigger, #profile-trigger, #project-trigger')) closeChoices();
    });
    document.addEventListener('aiui:localechange', () => {
        closeChoices();
        syncModel();
        syncCommandMode();
        renderMetrics();
    });
    document.addEventListener('keydown',event => {
        if (event.key === 'Escape' && activePopover) {
            event.preventDefault(); event.stopImmediatePropagation();
            if (activePopover.parent) closeReasoningPopover();
            else closeChoices(true);
        }
        if (activePopover && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
            const buttons = [...activePopover.node.querySelectorAll('.choice-option, #profile-menu button:not([hidden])')]; if (!buttons.length) return;
            event.preventDefault(); const index = buttons.indexOf(document.activeElement);
            buttons[event.key === 'Home' ? 0:event.key === 'End' ? buttons.length-1:(index+(event.key === 'ArrowDown' ? 1:-1)+buttons.length)%buttons.length].focus();
        }
    },true);
    window.addEventListener('resize',() => {
        renderSidebar();
        if (activePopover?.parent) positionPopover(activePopover.parent.node,activePopover.parent.trigger);
        if (activePopover) positionPopover(activePopover.node,activePopover.trigger);
    });
    const originalOnload = window.onload;
    async function initializeUI(event) {
        await originalOnload?.(event);
        initializeSelectors(); initializeSidebar(); initializeSettings();
        if (preferences) {
            const modal = $('settings-modal'); modal.classList.add('flex','modal-active');
            for (const image of modal.querySelectorAll('img[id^="bg-thumb-"]')) image.loading = 'eager';
            populateAutoSummarySettings(); populateModelListEditor(); populateVoiceChatSettings(); populateDesktopWorkSettings(); populateOtherSettings(); populateAdvancedSettings(); populateAgentSettings(); updateSettingsPortraitMode();
            const state = await window.electronAPI?.getPreferencesState();
            if (state) { isGenerating = state.generating; contextCompactionRunning = state.compaction; window._audioChatRunning = state.audio; window._desktopWorkRunning = state.desktop; window.isAgentTaskRunning = () => state.agentRunning; updateSettingsLocks(); }
        } else {
            initializeChatScroll(); renderSidebar(); autoResize($('user-input'));
            void window.AIUICloudSync?.start();
        }
        lucide.createIcons();
    }
    window.onload = async event => {
        try {
            await initializeUI(event);
        } finally {
            // Release the window even if an optional feature failed during initialization.
            document.documentElement.removeAttribute('data-ui-pending');
            if (!preferences && window.electronAPI?.signalRendererReady) {
                // Let the first complete frame paint. Hidden windows may throttle or suspend rAF.
                await new Promise(resolve => {
                    const fallback = setTimeout(resolve, 100);
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                        clearTimeout(fallback);
                        resolve();
                    }));
                });
                window.electronAPI.signalRendererReady();
            }
        }
    };
})();
