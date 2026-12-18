'use strict';
const { translate } = require('../renderer/i18n');

const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, dialog, nativeImage, net, safeStorage, shell } = require('electron');
const { createCloudAuth } = require('./cloud-auth');
const { createCloudTransport, MAX_AVATAR_BYTES } = require('./cloud-supabase');

const chatPage = path.resolve(__dirname, '..', 'index.html');
const accountPage = path.resolve(__dirname, '..', 'account.html');
const fileURL = file => pathToFileURL(file).href;
const fetch = (url, options) => net.fetch(url, options);
const jpegPrefix = 'data:image/jpeg;base64,';

function avatarBytes(value) {
    if (typeof value !== 'string' || value.length > jpegPrefix.length + Math.ceil(MAX_AVATAR_BYTES / 3) * 4
        || !value.startsWith(jpegPrefix)) throw new Error('头像格式无效');
    const bytes = Buffer.from(value.slice(jpegPrefix.length), 'base64');
    if (bytes.length > MAX_AVATAR_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('头像格式无效');
    const { width, height } = nativeImage.createFromBuffer(bytes).getSize();
    if (width !== 192 || height !== 192) throw new Error('头像尺寸无效');
    return bytes;
}

function registerCloudAccount({ getMainWindow, getAppearance, getLocale, memoryStore, clearBindings, isCollaborationActive, isPreferences }) {
    let window;
    let auth;
    let changingAccount = false;
    let memoryOwner;
    let sync = { phase: 'idle', history: [], error: '', retained: false };
    const requests = new Map();

    const isTopPage = (event, win, file) => win && !win.isDestroyed() && event.sender === win.webContents
        && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === fileURL(file);
    const assertMain = event => {
        if (!isTopPage(event, getMainWindow(), chatPage)) throw new Error('无权访问云同步');
    };
    const assertAccount = event => {
        if (!isTopPage(event, window, accountPage)) throw new Error('无权访问账号');
    };
    let protectedSettings;
    ipcMain.on('settings:protected', (event, operation, data) => {
        try {
            if (!isTopPage(event, getMainWindow(), chatPage) &&
                !(isPreferences(event) && event.senderFrame.url === fileURL(chatPage) + '?preferences=1')) {
                event.returnValue = { denied: true };
                return;
            }
            protectedSettings ??= require('./protected-settings').createProtectedSettings(app.getPath('userData'), safeStorage);
            event.returnValue = { result: protectedSettings(operation, data) };
        } catch { event.returnValue = { denied: true }; }
    });
    ipcMain.on('cloud:large-history', (event, operation, value) => {
        const main = isTopPage(event, getMainWindow(), chatPage);
        if (!main && !(operation === 'read' && isPreferences(event))) {
            event.returnValue = { error: '无权访问本机会话记录' };
            return;
        }
        const file = path.join(app.getPath('userData'), 'large-chat-history.json');
        try {
            if (operation === 'read') {
                try { event.returnValue = { value: fs.readFileSync(file, 'utf8') }; }
                catch (error) {
                    if (error.code !== 'ENOENT') throw error;
                    event.returnValue = { value: null };
                }
            } else if (operation === 'backup' && typeof value === 'string') {
                const backup = path.join(app.getPath('userData'), 'damaged-history-' + randomUUID() + '.json');
                fs.writeFileSync(backup, value, { flag: 'wx', mode: 0o600 });
                event.returnValue = {};
            } else if (operation === 'write' && typeof value === 'string') {
                fs.writeFileSync(file + '.tmp', value, { mode: 0o600 });
                fs.renameSync(file + '.tmp', file);
                event.returnValue = {};
            } else if (operation === 'clear') {
                fs.rmSync(file, { force: true });
                fs.rmSync(file + '.tmp', { force: true });
                event.returnValue = {};
            } else event.returnValue = { error: '本机会话记录请求无效' };
        } catch (error) {
            event.returnValue = { error: String(error.code || '无法存取本机会话记录') };
        }
    });
    function state() {
        const profile = auth.state();
        return { ...profile, sync: { ...sync, history: sync.owner === profile.user?.id ? sync.history : [] }, changingAccount };
    }
    function broadcast() {
        const status = state();
        for (const target of [getMainWindow(), window]) {
            if (target && !target.isDestroyed()) target.webContents.send('cloud:state-changed', status);
        }
        if (memoryOwner !== status.user?.id) {
            memoryOwner = status.user?.id;
            broadcastMemoryChanged();
        }
    }
    function broadcastMemoryChanged() {
        for (const target of BrowserWindow.getAllWindows()) {
            if (!target.isDestroyed()) target.webContents.send('memory:changed');
        }
    }
    function getAuth() {
        auth ??= createCloudAuth({
            directory: app.getPath('userData'), safeStorage, fetch, update: broadcast,
            openExternal: url => shell.openExternal(url)
        });
        return auth;
    }
    function requestRenderer(action) {
        const main = getMainWindow();
        if (!main || main.isDestroyed()) throw new Error('主窗口还未就绪');
        return new Promise((resolve, reject) => {
            const id = randomUUID();
            const timer = setTimeout(() => {
                requests.delete(id);
                reject(new Error('主窗口处理请求超时'));
            }, 120000);
            requests.set(id, result => {
                clearTimeout(timer);
                if (result?.error) reject(new Error(result.error));
                else resolve();
            });
            main.webContents.send('cloud:control', { id, action });
        });
    }
    ipcMain.on('cloud:control-result', (event, id, result) => {
        if (!isTopPage(event, getMainWindow(), chatPage)) return;
        const request = requests.get(id);
        requests.delete(id);
        request?.(result);
    });

    ipcMain.handle('cloud:open-account', async event => {
        assertMain(event);
        getAuth();
        if (window && !window.isDestroyed()) {
            if (window.isMinimized()) window.restore();
            window.show();
            window.focus();
            return;
        }
        const account = new BrowserWindow({
            title: 'Aqueous Cloud · AIUI', parent: getMainWindow(), width: 470, height: 650, minWidth: 380, minHeight: 530,
            show: false, autoHideMenuBar: true, backgroundColor: getAppearance().theme === 'dark' ? '#181a1c' : '#f6f7f8',
            icon: path.resolve(__dirname, '..', 'assets', 'icons', 'favicon.ico'),
            webPreferences: {
                preload: path.join(__dirname, 'account-preload.js'), additionalArguments: [`--aiui-locale=${getLocale()}`],
                nodeIntegration: false, contextIsolation: true, sandbox: true
            }
        });
        window = account;
        account.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        account.webContents.on('will-navigate', event => event.preventDefault());
        account.once('ready-to-show', () => account.show());
        account.on('closed', () => { if (window === account) window = null; });
        await account.loadFile(accountPage);
    });
    ipcMain.handle('cloud:status', event => {
        if (!isTopPage(event, window, accountPage)) assertMain(event);
        getAuth();
        return state();
    });
    ipcMain.handle('cloud:clear-voice-records', async event => {
        if (!isPreferences(event)) assertMain(event);
        if (changingAccount || isCollaborationActive()) throw new Error('请先结束语音聊天或桌面协作');
        await requestRenderer('clear-voice');
    });
    ipcMain.handle('cloud:clear-chats', async event => {
        if (!isPreferences(event)) assertMain(event);
        if (changingAccount || isCollaborationActive()) throw new Error('请先结束当前账号操作或语音会话');
        getAuth();
        changingAccount = true;
        broadcast();
        try {
            await requestRenderer('clear-chats');
            await clearBindings();
        } finally {
            changingAccount = false;
            broadcast();
            const main = getMainWindow();
            if (main && !main.isDestroyed()) main.webContents.send('cloud:control', { action: 'resume' });
        }
    });
    ipcMain.on('cloud:sync-status', (event, value) => {
        if (!isTopPage(event, getMainWindow(), chatPage)) return;
        getAuth();
        sync = {
            phase: ['running', 'ok', 'failed', 'idle', 'waiting'].includes(value?.phase) ? value.phase : 'idle',
            error: String(value?.error || '').slice(0, 1000),
            owner: typeof value?.owner === 'string' ? value.owner : undefined,
            history: Array.isArray(value?.history) ? value.history.slice(0, 6).filter(entry => Number.isFinite(entry?.time))
                .map(({ time, manual, result, detail }) => ({
                    time, manual: Boolean(manual), result: result === 'failed' ? 'failed' : 'ok',
                    detail: String(detail || '').slice(0, 1000)
                })) : [],
            retained: Boolean(value?.retained)
        };
        broadcast();
    });
    ipcMain.handle('cloud:profile', async (event, action, input) => {
        assertAccount(event);
        const service = getAuth();
        if (changingAccount || service.state().busy) return state();
        if (action === 'oauth') await service.startOAuth(input);
        else if (action === 'email') await service.email(input || {});
        else if (action === 'resend') await service.resendEmail(input);
        else if (action === 'nickname') await service.updateNickname(input);
        else if (action === 'avatar') await service.updateAvatar(avatarBytes(input));
        else if (action === 'cancel') service.cancel();
        else if (action === 'sync') {
            if (!service.state().user) throw new Error('请先登录');
            await requestRenderer('sync');
        } else if (action === 'logout' || action === 'clear' || action === 'delete-account') {
            const owner = service.state().user;
            const signedIn = Boolean(owner);
            const deleting = action === 'delete-account';
            if (signedIn !== (action !== 'clear') || (deleting && input !== owner.id)) throw new Error('登录状态已变更');
            changingAccount = true;
            broadcast();
            try {
                const locale = getLocale();
                const t = (key, ...args) => translate(locale, key, ...args);
                const result = await dialog.showMessageBox(window, deleting ? {
                    type: 'warning',
                    title: t('注销 Aqueous Cloud 账号'),
                    message: t('永久注销 {} 的账号？', owner.email || owner.nickname),
                    detail: t('账号、云端对话、附件、语音、记忆和上传的头像将被永久删除，无法恢复。此设备上的记录将保留。'),
                    buttons: ['取消', '永久注销账号'].map(key => t(key)),
                    cancelId: 0, defaultId: 0, noLink: true
                } : {
                    type: 'warning',
                    title: t(signedIn ? '退出 AIUI 账号' : '删除本机记录'),
                    message: t(signedIn ? '退出时要删除此设备上的所有记录吗？' : '删除此设备上的所有记录？'),
                    detail: t('删除会清除本机对话、附件、语音、记忆和日志，包括尚未上传的记录。云端已保存的记录仍可在登录后恢复。'),
                    buttons: (signedIn ? ['取消', '退出并保留本机记录', '退出并删除本机记录'] : ['取消', '删除本机记录']).map(key => t(key)),
                    cancelId: 0, defaultId: 0, noLink: true
                });
                if (!result.response) return state();
                if (deleting) {
                    await requestRenderer('pause');
                    await service.deleteAccount(owner.id);
                } else {
                    const wipe = !signedIn || result.response === 2;
                    if (wipe && isCollaborationActive()) throw new Error('请先结束语音聊天或桌面协作');
                    await requestRenderer(wipe ? 'wipe' : 'pause');
                    if (wipe) await clearBindings();
                    if (signedIn) await service.signOut();
                }
            } finally {
                changingAccount = false;
                broadcast();
                const main = getMainWindow();
                if (main && !main.isDestroyed()) main.webContents.send('cloud:control', { action: 'resume' });
            }
        }
        return state();
    });

    ipcMain.handle('cloud:request', async (event, operation, owner, argument) => {
        assertMain(event);
        if (operation === 'memory-scope') {
            if (typeof argument !== 'string' || !argument || argument.length > 100 || argument.includes(':')) throw new Error('无效的记忆归属');
            memoryStore().setLegacyOwner(argument);
            broadcastMemoryChanged();
            return;
        }
        if (operation === 'memory-read' || operation === 'memory-write') {
            if (!owner || getAuth().state().user?.id !== owner) throw new Error('登录状态已变更，请重新登录');
            const base = memoryStore();
            base.setLegacyOwner(owner);
            const store = base.forAccount(owner);
            if (operation === 'memory-read') return store.readCloudRecords();
            const changed = store.writeCloudRecords(argument.expected, argument.value);
            if (changed) broadcastMemoryChanged();
            return changed;
        }
        if (operation === 'memory-clear') {
            memoryStore().clearCloudRecords();
            broadcastMemoryChanged();
            return;
        }
        const session = await getAuth().session(owner);
        const transport = createCloudTransport(fetch, session);
        if (operation === 'changes' && Number.isSafeInteger(argument) && argument >= 0) return transport.changes(argument);
        if (operation === 'download-directory') return transport.downloadDirectory(argument);
        if (operation === 'download') return transport.download(argument.hash, argument.parts);
        if (operation === 'stage') return transport.stage(argument.hash, argument.json);
        if (operation === 'apply' && Number.isSafeInteger(argument?.after)
            && Array.isArray(argument.changes) && argument.changes.length <= 5000) return transport.apply(argument.after, argument.changes);
        throw new Error('云同步请求无效');
    });
    app.once('before-quit', () => auth?.dispose());
    return { getMemoryOwner: () => auth?.state().user?.id };
}

module.exports = { registerCloudAccount };
