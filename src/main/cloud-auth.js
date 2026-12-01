'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createServer } = require('node:http');
const { PROJECT_URL, createAuthClient, createAvatarTransport, deleteCloudAccount, isProviderEnabled } = require('./cloud-supabase');

const PROVIDERS = { google: 'Google', github: 'GitHub' };

function encryptedStorage(directory, safeStorage) {
    const persistent = safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
    const file = path.join(directory, 'cloud-auth.dat');
    let entries = {};
    if (persistent) {
        try { entries = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))); }
        catch (error) { if (error.code !== 'ENOENT') console.warn('无法读取本机账号会话。'); }
    }
    function save(next) {
        if (persistent) {
            if (Object.keys(next).length) {
                fs.mkdirSync(directory, { recursive: true });
                fs.writeFileSync(file + '.tmp', safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 });
                fs.renameSync(file + '.tmp', file);
            } else {
                fs.rmSync(file, { force: true });
                fs.rmSync(file + '.tmp', { force: true });
            }
        }
        entries = next;
    }
    return {
        persistent,
        getItem: key => (Object.hasOwn(entries, key) ? entries[key] : null),
        setItem: (key, value) => save({ ...entries, [key]: value }),
        removeItem(key) {
            if (!Object.hasOwn(entries, key)) return;
            const next = { ...entries };
            delete next[key];
            save(next);
        },
        clear: () => save({})
    };
}

async function openCallback(consume, email = false) {
    const callbackPath = '/auth/callback/' + randomBytes(24).toString('hex');
    let origin;
    let used = false;
    const server = createServer(async (request, response) => {
        const respond = (status, message) => {
            response.writeHead(status, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'none'",
                'Referrer-Policy': 'no-referrer',
                'Connection': 'close'
            });
            response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AIUI 账号</title><p>' + message + '</p></html>');
        };
        let target;
        try { target = new URL(request.url, origin); } catch { return respond(400, '回调地址无效。'); }
        if (request.method !== 'GET' || request.headers.host !== new URL(origin).host
            || target.origin !== origin || target.pathname !== callbackPath) return respond(404, '回调地址无效。');
        if (used) return respond(409, '此链接已经使用，请返回 AIUI。');
        const code = target.searchParams.get('code');
        const error = target.searchParams.get('error_description') || target.searchParams.get('error');
        if (!code && !error) return email
            ? respond(200, '打开确认邮件后，请返回 AIUI 使用邮箱和密码登录。')
            : respond(400, '回调缺少授权码。请返回 AIUI 登录。');
        used = true;
        if (await consume(code, error)) respond(200, '已登录 AIUI。你可以关闭此页。');
        else respond(400, '未能登录 AIUI。请返回应用查看详情。');
    });
    server.headersTimeout = 5000;
    server.requestTimeout = 10000;
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            origin = 'http://127.0.0.1:' + server.address().port;
            resolve();
        });
    });
    return { url: origin + callbackPath, close: () => server.close() };
}

function providerAvatar(metadata) {
    for (const value of [metadata.avatar_url, metadata.picture]) {
        if (typeof value !== 'string' || value.length > 2048) continue;
        try {
            const url = new URL(value);
            if (url.protocol === 'https:' && !url.username && !url.password && !url.port
                && (url.hostname === 'avatars.githubusercontent.com' || /\.googleusercontent\.com$/.test(url.hostname))) return url.href;
        } catch {}
    }
    return null;
}

function publicUser(user, avatar) {
    if (!user) return null;
    const metadata = user.user_metadata || {};
    const nickname = [metadata.display_name, metadata.full_name, metadata.name, metadata.preferred_username, user.email?.split('@')[0]]
        .find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 64) || 'AIUI 用户';
    const providers = Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers : [];
    return { id: user.id, email: user.email || '', nickname, providers, createdAt: user.created_at || null,
        avatar: avatar || providerAvatar(metadata) };
}

function createCloudAuth({ directory, safeStorage, fetch, openExternal, update }) {
    const storage = encryptedStorage(directory, safeStorage);
    let client;
    let subscription;
    let user = null;
    let avatar = null;
    let avatarRead = null;
    let busy = false;
    let flow = null;
    let error = '';
    let notice = '';
    let canResend = false;

    function state() {
        return { user, busy, pending: flow?.kind || null, error, notice, canResend, persistent: storage.persistent };
    }
    function notify() { update(state()); }
    function setUser(next, session) {
        if (user?.id !== next?.id) {
            avatar = null;
            avatarRead = null;
            canResend = false;
        }
        user = publicUser(next, avatar);
        if (session && !avatarRead) {
            const read = createAvatarTransport(fetch, session).download();
            avatarRead = read;
            void read.then(bytes => {
                if (avatarRead !== read || user?.id !== next.id || !bytes) return;
                avatar = bytes;
                user = { ...user, avatar };
                notify();
            }).catch(() => {});
        }
    }
    function attach() {
        client = createAuthClient(fetch, storage);
        subscription = client.auth.onAuthStateChange((event, session) => {
            if (event === 'SIGNED_OUT' || event === 'INITIAL_SESSION' || session?.user) {
                setUser(session?.user, session);
                notify();
            }
        }).data.subscription;
    }
    attach();

    function stopFlow() {
        if (!flow) return;
        clearTimeout(flow.timer);
        flow.server.close();
        flow = null;
    }
    async function clearSession() {
        subscription.unsubscribe();
        await client.auth.stopAutoRefresh();
        storage.clear();
        setUser(null);
        attach();
    }
    async function authenticate(action) {
        if (busy) return state();
        busy = true;
        error = '';
        notice = '';
        notify();
        try {
            await action();
        } catch (failure) {
            const guidance = {
                invalid_credentials: '邮箱或密码有误。',
                email_not_confirmed: '请先点击邮箱里的确认链接，再登录。',
                over_email_send_rate_limit: '确认邮件发送次数已达上限，请稍后再试。',
                email_address_not_authorized: '云端邮件服务暂时无法向此地址发送确认邮件，请联系管理员。',
                email_provider_disabled: '云端尚未启用邮箱注册，请联系管理员。'
            };
            if (failure.code === 'email_not_confirmed') canResend = true;
            error = guidance[failure.code] || String(failure.message || '认证请求失败').slice(0, 500);
        } finally {
            busy = false;
            notify();
        }
        return state();
    }
    async function getCallback(kind, minutes) {
        stopFlow();
        const server = await openCallback(async (code, failure) => {
            if (flow?.server !== server || user) return false;
            const exchange = async () => {
                stopFlow();
                if (failure) throw new Error(failure);
                const result = await client.auth.exchangeCodeForSession(code);
                if (result.error) throw result.error;
                setUser(result.data.user, result.data.session);
            };
            if (busy) {
                // The browser can return while shell.openExternal or signUp is still settling.
                const deadline = Date.now() + 30000;
                while (busy && Date.now() < deadline && flow?.server === server) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
            }
            if (busy || flow?.server !== server || user) return false;
            await authenticate(exchange);
            return Boolean(user);
        }, kind === 'email');
        const timer = setTimeout(() => {
            stopFlow();
            if (kind !== 'email') error = '浏览器授权已超时，请重试。';
            notify();
        }, minutes * 60000);
        flow = { kind, server, timer };
        return server.url;
    }
    return {
        state,
        startOAuth(provider) {
            return authenticate(async () => {
                if (user || !Object.hasOwn(PROVIDERS, provider)) throw new Error('无效的登录方式');
                if (!await isProviderEnabled(fetch, provider)) throw new Error(PROVIDERS[provider] + ' 登录尚未在 Supabase 启用');
                const redirectTo = await getCallback(provider, 10);
                try {
                    const result = await client.auth.signInWithOAuth({
                        provider,
                        options: { redirectTo, skipBrowserRedirect: true }
                    });
                    if (result.error) throw result.error;
                    const url = new URL(result.data.url);
                    if (url.origin !== PROJECT_URL || url.pathname !== '/auth/v1/authorize') throw new Error('授权地址无效');
                    await openExternal(url.href);
                    if (flow) notice = '请在系统浏览器完成授权。';
                } catch (failure) {
                    stopFlow();
                    throw failure;
                }
            });
        },
        email({ email, password, nickname, signup }) {
            return authenticate(async () => {
                if (user || typeof email !== 'string' || typeof password !== 'string'
                    || email.length > 254 || password.length > 256 || !email.trim() || !password) throw new Error('请填写邮箱和密码');
                if (!signup) {
                    const result = await client.auth.signInWithPassword({ email: email.trim(), password });
                    if (result.error) throw result.error;
                    stopFlow();
                    setUser(result.data.user, result.data.session);
                    return;
                }
                const displayName = String(nickname || '').trim().slice(0, 64);
                if (!displayName || password.length < 8) throw new Error('请填写昵称，并设置至少 8 位的密码');
                const redirectTo = await getCallback('email', 30);
                try {
                    const result = await client.auth.signUp({
                        email: email.trim(), password,
                        options: { data: { display_name: displayName }, emailRedirectTo: redirectTo }
                    });
                    if (result.error) throw result.error;
                    if (result.data.session) {
                        stopFlow();
                        setUser(result.data.user, result.data.session);
                    } else {
                        canResend = true;
                        notice = '请查收确认邮件并打开链接，然后回到 AIUI 登录。';
                    }
                } catch (failure) {
                    stopFlow();
                    throw failure;
                }
            });
        },
        resendEmail(value) {
            return authenticate(async () => {
                const email = typeof value === 'string' ? value.trim() : '';
                if (user || !email || email.length > 254) throw new Error('请填写有效的邮箱地址');
                const redirectTo = flow?.kind === 'email' ? flow.server.url : await getCallback('email', 30);
                const result = await client.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo } });
                if (result.error) throw result.error;
                canResend = true;
                notice = '如果此邮箱已注册且尚未验证，请查收新的确认邮件。';
            });
        },
        updateNickname(value) {
            return authenticate(async () => {
                const nickname = typeof value === 'string' ? value.trim() : '';
                if (!user || !nickname || nickname.length > 64) throw new Error('昵称需为 1 至 64 个字符');
                const result = await client.auth.updateUser({ data: { display_name: nickname } });
                if (result.error) throw result.error;
                setUser(result.data.user);
                notice = '昵称已保存';
            });
        },
        updateAvatar(bytes) {
            return authenticate(async () => {
                if (!user) throw new Error('请先登录');
                const owner = user.id;
                const session = await this.session(owner);
                await createAvatarTransport(fetch, session).upload(bytes);
                if (user?.id !== owner) return;
                avatar = 'data:image/jpeg;base64,' + bytes.toString('base64');
                avatarRead = Promise.resolve(avatar);
                user = { ...user, avatar };
                notice = '头像已保存';
            });
        },
        cancel() {
            if (!busy) {
                stopFlow();
                error = '';
                notice = '';
                notify();
            }
        },
        async session(owner) {
            const result = await client.auth.getSession();
            if (result.error) throw result.error;
            if (!owner || result.data.session?.user?.id !== owner) throw new Error('登录状态已变更，请重新登录');
            return result.data.session;
        },
        async signOut() {
            return authenticate(async () => {
                stopFlow();
                try {
                    await client.auth.signOut({ scope: 'local' });
                } finally {
                    await clearSession();
                }
            });
        },
        async deleteAccount(owner) {
            return authenticate(async () => {
                const session = await this.session(owner);
                await deleteCloudAccount(fetch, session);
                stopFlow();
                await clearSession();
                notice = '账号和云端数据已永久删除。';
            });
        },
        dispose() {
            stopFlow();
            avatarRead = null;
            subscription.unsubscribe();
            void client.auth.stopAutoRefresh();
        }
    };
}

module.exports = { createCloudAuth, openCallback };
