(() => {
    'use strict';
    const api = window.accountAPI;
    const el = id => document.getElementById(id);
    const profileForm = el('profile-form');
    const avatar = el('avatar-image');
    const avatarFile = el('avatar-file');
    const providers = { email: '邮箱', google: 'Google', github: 'GitHub' };
    let state;
    let working = false;
    let localError = '';
    let viewedUser;
    let avatarSource;

    function syncDetail(detail) {
        return detail.split(' · ').map(part => {
            const count = /^(上传|下载|云端删除|本机删除)(会话|用户记忆|图片|语音|工具结果) (\d+) 条$/.exec(part);
            return count && I18N.getLocale() !== 'zh-CN'
                ? I18N.t(count[1] + ' {} {} 条', I18N.t(count[2]), count[3]) : I18N.message(part);
        }).join(' · ');
    }

    function renderSyncHistory(history) {
        const list = el('sync-history');
        list.replaceChildren(...history.map(entry => {
            const row = document.createElement('li');
            const header = document.createElement('div');
            const title = document.createElement('span');
            const time = document.createElement('time');
            const detail = document.createElement('p');
            const date = new Date(entry.time);
            title.textContent = entry.manual
                ? I18N.t(entry.result === 'failed' ? '手动同步失败' : '手动同步完成')
                : I18N.t(entry.result === 'failed' ? '自动同步失败' : '自动同步完成');
            title.classList.toggle('error', entry.result === 'failed');
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleString(I18N.getLocale());
            detail.className = 'secondary';
            detail.textContent = syncDetail(entry.detail);
            header.append(title, time);
            row.append(header, detail);
            return row;
        }));
    }
    function render() {
        if (!state) return;
        const { user, sync } = state;
        el('account-heading').textContent = user ? 'Aqueous Cloud' : I18N.t("登录到 Aqueous Cloud");
        el('auth-panel').hidden = Boolean(user);
        el('profile-panel').hidden = !user;
        if (user) {
            el('avatar-initial').textContent = Array.from(user.nickname)[0].toUpperCase();
            el('profile-name').textContent = user.nickname;
            el('profile-email').textContent = user.email;
            el('profile-providers').textContent = user.providers.map(provider => I18N.t(providers[provider] || provider)).join(' · ');
            if (viewedUser !== user.id) el('nickname').value = user.nickname;
            el('sync-status').textContent = {
                idle: I18N.t("等待自动同步"), running: I18N.t("正在双向同步…"), ok: '',
                failed: I18N.t("同步失败"), waiting: I18N.t("当前任务完成后继续同步")
            }[sync.phase];
            renderSyncHistory(sync.history || []);
            el('sync-error').hidden = !sync.error || sync.history?.[0]?.result === 'failed';
            el('sync-error').textContent = I18N.message(sync.error);
            el('session-notice').hidden = state.persistent;
        }
        if (avatarSource !== user?.avatar) {
            avatarSource = user?.avatar;
            avatar.hidden = true;
            el('avatar-initial').hidden = false;
            if (avatarSource) avatar.src = avatarSource;
            else avatar.removeAttribute('src');
        }
        viewedUser = user?.id;
        el('cancel-auth').hidden = !state.pending || state.pending === 'email';
        el('clear-records').hidden = !sync.retained;
        const locked = working || state.busy || state.changingAccount;
        for (const control of document.querySelectorAll('button, input')) control.disabled = locked;
        el('sync-now').disabled ||= sync.phase === 'running';
        const status = el('account-status');
        status.textContent = I18N.message(localError || state.error || state.notice || '');
        status.hidden = !status.textContent;
        status.classList.toggle('error', Boolean(localError || state.error));
    }
    async function action(name, value) {
        working = true;
        localError = '';
        render();
        try { state = await api.profile(name, typeof value === 'function' ? await value() : value); }
        catch (error) { localError = error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''); }
        finally { working = false; render(); }
    }
    function appearance(value) {
        document.documentElement.dataset.theme = value.theme;
        document.documentElement.style.setProperty('--accent', value.accent);
    }
    async function prepareAvatar(file) {
        if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) || file.size > 10 * 1024 * 1024) {
            throw new Error('请选择 10 MB 以内的 JPEG、PNG、WebP 或 GIF 图片。');
        }
        const image = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片。'); });
        try {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 192;
            const context = canvas.getContext('2d', { alpha: false });
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const size = Math.min(image.width, image.height);
            context.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/jpeg', 0.86);
        } finally { image.close(); }
    }

    for (const button of document.querySelectorAll('[data-provider]')) button.onclick = () => action('oauth', button.dataset.provider);
    profileForm.onsubmit = event => { event.preventDefault(); void action('nickname', el('nickname').value); };
    avatar.onload = () => { avatar.hidden = false; el('avatar-initial').hidden = true; };
    avatar.onerror = () => { avatar.hidden = true; el('avatar-initial').hidden = false; };
    el('upload-avatar').onclick = () => avatarFile.click();
    avatarFile.onchange = () => {
        const file = avatarFile.files[0];
        avatarFile.value = '';
        if (file) void action('avatar', () => prepareAvatar(file));
    };
    el('cancel-auth').onclick = () => action('cancel');
    el('clear-records').onclick = () => action('clear');
    el('sign-out').onclick = () => action('logout');
    el('delete-account').onclick = () => action('delete-account', state.user.id);
    el('sync-now').onclick = () => action('sync');
    api.onStatus(value => { state = value; render(); });
    document.addEventListener('aiui:localechange', render);
    api.onAppearance(appearance);
    void api.appearance().then(appearance);
    void api.status().then(value => { state = value; render(); });
    window.lucide?.createIcons();
})();
