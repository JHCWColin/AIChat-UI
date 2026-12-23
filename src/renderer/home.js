(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const current = () => chats.find(chat => chat.id === activeChatId);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const greeting = document.querySelector('.chat-welcome');
    const project = $('project-trigger');
    const language = $('language-dialog');
    const languages = [
        ['en', 'English (United States)', 'English (United States)'],
        ['zh-CN', '简体中文（中国）', 'Chinese (Simplified)'],
        ['zh-TW', '繁體中文（台灣）', 'Chinese (Traditional)'],
        ['ja', '日本語 (日本)', 'Japanese (Japan)'],
        ['ko', '한국어 (대한민국)', 'Korean (South Korea)'],
        ['ru', 'Русский (Россия)', 'Russian (Russia)']
    ];
    let nickname = '';
    let recent = [];
    let workspaceBindings = new Map();
    let revision = 0;
    let previousMode;
    let previousId;
    let languageSwitchLocked = false;
    const folderName = path => path.split(/[\\/]/).filter(Boolean).at(-1) || path;

    function reveal(node, distance = 7, blur = 0) {
        if (reduced.matches || !node) return;
        node.animate([
            { opacity: 0, translate: '0 ' + distance + 'px', filter: 'blur(' + blur + 'px)' },
            { opacity: 1, translate: '0 0', filter: 'blur(0)' }
        ], { duration: 320, easing: 'cubic-bezier(.2,.7,.2,1)' });
    }

    const anytime = ['接下来做什么？', '有什么新想法？', '从哪里开始？', '一起做点什么？', '今天想试试什么？'];
    const periods = [
        ['早上好', '今天先做什么？', '新的一天，从哪儿开始？'],
        ['下午好', '下午想推进哪件事？', '午后有什么新灵感？'],
        ['晚上好', '今晚想完成什么？', '一起梳理今天的思路？'],
        ['夜深了，注意休息', '想把哪个灵感记下来？', '睡前还想聊点什么？']
    ];
    let prompt;
    let lastPeriod;
    function updateGreeting(rotate = false) {
        const hour = new Date().getHours();
        const period = periods[hour < 6 || hour >= 23 ? 3 : hour < 12 ? 0 : hour < 18 ? 1 : 2];
        const agent = current()?.agentEnabled;
        if (rotate === true || lastPeriod !== period || !prompt) {
            const timed = agent ? period.slice(1) : period;
            const pool = Math.random() < .5 ? timed : anytime;
            const choices = pool.filter(key => key !== prompt);
            prompt = choices[Math.floor(Math.random() * choices.length)];
            lastPeriod = period;
        }
        const separator = /^(zh|ja)/.test(I18N.getLocale()) ? '，' : ', ';
        const personal = nickname ? I18N.t(period[0]) + separator + nickname : '';
        const title = I18N.t(prompt);
        const label = personal && prompt !== period[0] ? personal : '';
        const heading = personal && !label ? personal : title;
        if ($('welcome-prompt').textContent !== heading || $('personal-greeting').textContent !== label) {
            $('personal-greeting').textContent = label;
            $('welcome-prompt').textContent = heading;
            reveal(greeting, 4, 6);
        }
    }

    function setUser(user) {
        nickname = user?.nickname?.trim() || '';
        $('profile-trigger').classList.toggle('signed-in', Boolean(user));
        $('profile-initial').textContent = Array.from(nickname)[0]?.toUpperCase() || 'A';
        for (const label of [$('account-label'), $('profile-name')]) {
            label.textContent = nickname || I18N.t(user ? '账号' : '未登录');
            label.title = label.textContent;
        }
        reveal($('profile-trigger'), 3);
        updateGreeting();
    }

    function refresh() {
        const chat = current();
        if (!chat) return;
        const agent = Boolean(chat.agentEnabled);
        const empty = !chat.messages.length;
        const switched = previousMode !== agent;
        const changed = previousId !== chat.id;
        previousMode = agent;
        previousId = chat.id;
        const firstMessage = !empty && document.body.classList.contains('new-conversation') && !changed;
        const area = document.querySelector('#input-footer .input-area');
        const before = firstMessage && !reduced.matches && area.getBoundingClientRect();
        document.body.classList.toggle('new-conversation', empty);
        if (before) {
            const after = area.getBoundingClientRect();
            $('input-footer').animate([
                { translate: '0 ' + (before.top - after.top) + 'px', scale: (before.width / after.width) + ' 1' },
                { translate: '0 0', scale: '1 1' }
            ], { duration: 330, easing: 'cubic-bezier(.2,.75,.2,1)' });
        }
        $('mode-chat')?.setAttribute('aria-pressed', String(!agent));
        $('mode-agent')?.setAttribute('aria-pressed', String(agent));
        if (switched || changed) {
            reveal($('input-footer'), 0, 2);
            reveal($('message-viewport'));
            if (switched) {
                reveal($('chat-history'), 8, 2);
                reveal(document.querySelector('.input-selector-row'), 0, 3);
                reveal(greeting, 3, 6);
            }
        }
        if (empty) updateGreeting(changed || switched);
        project.hidden = !agent || (!empty && chat.agentWorkspaceAvailable !== false);
        if (!project.hidden) {
            const path = projectPath(chat);
            const label = path ? folderName(path) : I18N.t(empty ? '选择专案文件夹' : '重新选择文件夹');
            const span = project.querySelector('span');
            if (span.textContent !== label) {
                span.textContent = label;
                reveal(project, 4);
            }
            project.title = path || label;
        }
    }

    function projectPath(chat) {
        return chat.agentWorkspaceAvailable ? chat.agentWorkspace :
            !chat.messages.length && !chat.agentWorkspace ? recent[0] : '';
    }

    // For display only. Tool access still requires a confirmed main-process binding.
    function historyProject(chat) {
        if (!chat.agentEnabled || (!chat.messages?.length && !chat.cloudPlaceholder)) return '';
        const path = workspaceBindings.get(String(chat.id)) || chat.agentWorkspace ||
            /^Workspace: (.+)$/m.exec(chat.agentEnvironment || '')?.[1];
        return typeof path === 'string' ? path : '';
    }

    function projectKey(path) {
        if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) {
            return path.replace(/\\/g, '/').replace(/^\/\/\?\/(UNC\/)?/i, (_, unc) => unc ? '//' : '')
                .replace(/\/+$/, '').toLowerCase();
        }
        return path.replace(/\/+$/, '') || '/';
    }

    async function loadProjects() {
        const request = ++revision;
        try {
            const history = await window.electronAPI?.agentWorkspaceHistory?.();
            if (history && revision === request) {
                workspaceBindings = new Map(Object.entries(history.bindings));
                const seen = new Set();
                recent = history.recent.filter(path => {
                    const key = projectKey(path);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
                if (current()?.agentEnabled) renderChatHistory();
                refresh();
            }
        } catch (error) { console.warn(error.message); }
    }

    function installLanguages() {
        const grid = $('language-options');
        const close = () => language.close();
        const syncSelection = () => {
            for (const button of grid.children) {
                button.setAttribute('aria-pressed', String(button.dataset.locale === I18N.getLocale()));
            }
        };
        language.querySelector('button').onclick = close;
        language.onclick = event => {
            if (event.target !== language) return;
            const { left, right, top, bottom } = language.getBoundingClientRect();
            if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
        };
        for (const [locale, native, english] of languages) {
            const button = document.createElement('button');
            button.dataset.locale = locale;
            button.innerHTML = '<span></span><small lang="en"></small><i data-lucide="check"></i>';
            button.firstChild.lang = locale;
            button.firstChild.textContent = native;
            button.querySelector('small').textContent = english;
            button.onclick = () => {
                if (languageSwitchLocked) return;
                languageSwitchLocked = true;
                I18N.setLocale(locale);
                window.setTimeout(() => { languageSwitchLocked = false; }, 240);
            };
            grid.append(button);
        }
        document.addEventListener('aiui:localechange', syncSelection);
        syncSelection();
        $('language-btn').onclick = () => {
            syncSelection();
            language.showModal();
            grid.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
        };
        language.onclose = () => $('profile-trigger').focus({ preventScroll: true });
    }

    function install(toolbar, { choices, openChoice, closeChoices, createPopover, option }) {
        if (window.electronAPI?.isElectron) {
            const modes = document.createElement('div');
            modes.className = 'conversation-modes';
            for (const [id, icon, label] of [['chat', 'messages-square', '聊天模式'], ['agent', 'code-xml', 'Agent 模式']]) {
                const button = document.createElement('button');
                button.id = 'mode-' + id;
                button.innerHTML = '<i data-lucide="' + icon + '"></i>';
                I18N.bind(button, 'title', label);
                I18N.bind(button, 'aria-label', label);
                button.onclick = () => {
                    if (Boolean(current()?.agentEnabled) !== (id === 'agent')) createNewChat({ agent: id === 'agent' });
                };
                modes.append(button);
            }
            toolbar.append(modes);
        }
        const profile = $('profile-menu');
        choices.add(profile);
        $('profile-trigger').onclick = () => {
            profile.style.width = $('profile-trigger').offsetWidth + 'px';
            openChoice(profile, $('profile-trigger'));
        };
        profile.addEventListener('click', event => {
            if (event.target.closest('button')) closeChoices();
        }, true);
        installLanguages();
        const picker = createPopover('选择专案文件夹');
        picker.id = 'project-menu';
        picker.dataset.align = 'left';
        project.onclick = () => {
            const chat = current();
            const select = path => {
                closeChoices(true);
                if (chat === current()) void window.chooseAgentProject(path);
            };
            const add = option('', I18N.t('选择新文件夹…'), '', false, select);
            add.insertAdjacentHTML('afterbegin', '<i data-lucide="folder-plus"></i>');
            picker.replaceChildren(add);
            if (recent.length) {
                const heading = document.createElement('div');
                heading.textContent = I18N.t('最近的专案');
                picker.append(heading);
                const list = document.createElement('div');
                list.className = 'choice-options';
                for (const path of recent) {
                    const row = option(path, folderName(path), path, path === projectPath(chat), select);
                    row.title = path;
                    list.append(row);
                }
                picker.append(list);
            }
            lucide.createIcons();
            openChoice(picker, project);
        };
        document.addEventListener('aiui:localechange', refresh);
        window.addEventListener('focus', () => {
            const chat = current();
            if (chat?.agentEnabled && !window.pendingAgentBinding?.(chat) && !isGenerating) {
                void window.ensureAgentWorkspaceAvailable(chat);
            }
            updateGreeting();
        });
        setInterval(updateGreeting, 60000);
        void loadProjects();
        refresh();
    }

    window.AIUIHome = { refresh, folderName, historyProject, projectKey, install, setUser, loadProjects, suggestedProject: () => recent[0] };
})();
