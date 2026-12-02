'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { canonical, isHistory, projectChat, withLocalFields, mergeChat, mergeMemory,
    chatSyncId, isChatInScope, claimChats } = require('../shared/cloud-records');
const { createCloudAuth, openCallback } = require('../main/cloud-auth');

test('cloud conversations retain history and references while keeping local configuration', () => {
    const local = {
        id: 42,
        title: '已保存会话',
        agentWorkspace: 'local workspace',
        promptPrefix: 'local system prompt',
        messages: [{
            role: 'assistant',
            content: '回答',
            generatedImages: ['img:abc'],
            voiceRecordId: 'record-1',
            responsesReasoning: { baseURL: 'https://local.test' },
            result: { api_key: 'secret', files: ['readme.md'] }
        }]
    };
    const record = projectChat(local);
    assert.deepEqual(record, {
        id: '42', title: '已保存会话', messages: [{
            role: 'assistant', content: '回答', generatedImages: ['img:abc'], voiceRecordId: 'record-1',
            result: { files: ['readme.md'] }
        }]
    });
    const downloaded = withLocalFields({ ...record, title: '新标题' }, local);
    assert.equal(downloaded.title, '新标题');
    assert.equal(downloaded.agentWorkspace, local.agentWorkspace);
    assert.equal(downloaded.messages[0], local.messages[0]);
    assert.equal(isHistory({ id: 'empty', title: '新对话', messages: [], canvasCode: [''] }), false);
    assert.equal(isHistory({ id: 'canvas', title: '新对话', messages: [], canvasCode: ['print(1)'] }), true);
});

test('concurrent appends retain each branch and deduplicate shared messages by occurrence', () => {
    const msg = content => ({ role: 'assistant', content });
    const base = { id: 'chat', title: '标题', updatedAt: 1, messages: [msg('base')] };
    const remote = { ...base, updatedAt: 3, messages: [...base.messages, msg('both'), msg('remote')] };
    const local = { ...base, updatedAt: 2, messages: [...base.messages, msg('both'), msg('both'), msg('local')] };
    const merged = mergeChat(base, remote, local);
    assert.equal(merged.updatedAt, 3);
    assert.deepEqual(merged.messages.map(message => message.content), ['base', 'both', 'remote', 'both', 'local']);
    assert.equal(mergeChat(base, { ...remote, messages: [msg('edited base')] }, local), null);
    assert.equal(mergeChat({ ...base, canvasCode: ['initial'] }, { ...base, canvasCode: ['their edit'] },
        { ...base, canvasCode: ['our edit'] }), null);
    assert.equal(canonical({ a: 1, b: 2 }), canonical({ b: 2, a: 1 }));
});

test('retained chats stay with their account and sync aliases stay local', () => {
    const original = { id: 'shared', title: 'A', messages: [] };
    const draft = { id: 'draft', title: '新对话', messages: [] };
    assert.equal(claimChats([original, draft], 'first'), true);
    assert.equal(isChatInScope(original, 'second'), false);
    assert.equal(isChatInScope(original, undefined), false);
    assert.equal(draft.cloudOwner, undefined);
    const local = { ...original, id: 'alias', cloudId: 'shared' };
    assert.equal(claimChats([local], 'second'), false);
    assert.equal(chatSyncId(local), 'shared');
    const portable = projectChat({ ...local, id: chatSyncId(local) });
    assert.deepEqual(portable, { id: 'shared', title: 'A', messages: [] });
    assert.deepEqual(withLocalFields(portable, local), local);
});

test('concurrent new memories preserve unique text when both devices pick the same ID', () => {
    const make = text => ({ id: 'm1', number: 1, text });
    const remote = { lastId: 1, records: [make('first device')] };
    const local = { lastId: 1, records: [make('second device')] };
    assert.deepEqual(mergeMemory(null, remote, local), {
        lastId: 2, records: [{ id: 'm1', number: 1, text: 'first device' }, { id: 'm2', number: 2, text: 'second device' }]
    });
    assert.deepEqual(mergeMemory(null, remote, remote), remote);
});

test('desktop OAuth accepts one callback for the random loopback path', async () => {
    const received = [];
    const callback = await openCallback(async (code, error) => { received.push([code, error]); return true; });
    try {
        const wrongPath = new URL('/auth/callback/wrong', callback.url);
        assert.equal((await fetch(wrongPath)).status, 404);
        assert.equal((await fetch(callback.url)).status, 400);
        assert.equal((await fetch(callback.url + '?code=test-code')).status, 200);
        assert.equal((await fetch(callback.url + '?code=another')).status, 409);
        assert.deepEqual(received, [['test-code', null]]);
    } finally {
        callback.close();
    }
});

test('email registration and resend retain the confirmation callback and password login handles unconfirmed accounts', async () => {
    const requests = [];
    const auth = createCloudAuth({
        directory: '', safeStorage: { isEncryptionAvailable: () => false }, update() {},
        fetch: async (input, options) => {
            const url = new URL(input);
            const body = JSON.parse(options.body);
            requests.push({ url, body });
            if (url.pathname.endsWith('/token')) return Response.json({ code: 'email_not_confirmed', msg: 'Confirm first' }, {
                status: 400, headers: { 'X-Supabase-Api-Version': '2024-01-01' }
            });
            if (url.pathname.endsWith('/signup')) return Response.json({ id: 'test-user' });
            return Response.json({});
        }
    });
    try {
        const credentials = { email: ' tester@example.com ', password: 'test-password', nickname: 'Tester' };
        const registered = await auth.email({ ...credentials, signup: true });
        assert.equal(registered.user, null);
        assert.equal(registered.pending, 'email');
        assert.equal(registered.canResend, true);
        const redirect = requests[0].url.searchParams.get('redirect_to');
        assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback\//);
        assert.equal(requests[0].body.email, 'tester@example.com');
        assert.deepEqual(requests[0].body.data, { display_name: 'Tester' });
        assert.ok(requests[0].body.code_challenge);

        await auth.resendEmail(credentials.email);
        assert.equal(requests[1].url.pathname, '/auth/v1/resend');
        assert.equal(requests[1].url.searchParams.get('redirect_to'), redirect);
        assert.deepEqual(requests[1].body, { type: 'signup', email: 'tester@example.com', gotrue_meta_security: {} });
        assert.equal((await fetch(redirect)).status, 200);

        const unconfirmed = await auth.email({ ...credentials, signup: false });
        assert.match(unconfirmed.error, /确认链接/);
        assert.equal(unconfirmed.canResend, true);
    } finally { auth.dispose(); }
});

test('account deletion is bound to the active session and signs out only after confirmed server success', async () => {
    const user = { id: 'test-user', email: 'tester@example.com', app_metadata: {}, user_metadata: {} };
    const deletes = [];
    const auth = createCloudAuth({
        directory: '', safeStorage: { isEncryptionAvailable: () => false }, update() {},
        fetch: async (input, options) => {
            const url = new URL(input);
            if (url.pathname.endsWith('/token')) {
                return Response.json({ user, access_token: 'session-access-token', refresh_token: 'refresh-token', expires_in: 3600 });
            }
            if (url.pathname === '/functions/v1/delete-account') {
                const headers = new Headers(options.headers);
                deletes.push({ method: options.method, authorization: headers.get('authorization'), body: JSON.parse(options.body) });
                return deletes.length === 1 ? Response.json({ error: 'Storage failure' }, { status: 500 }) : Response.json({ deleted: true });
            }
            return Response.json({}, { status: 404 });
        }
    });
    try {
        assert.equal((await auth.email({ email: user.email, password: 'test-password' })).user.id, user.id);
        assert.match((await auth.deleteAccount('another-user')).error, /登录状态已变更/);
        assert.equal(deletes.length, 0);
        const failed = await auth.deleteAccount(user.id);
        assert.match(failed.error, /注销未完成/);
        assert.equal(failed.user.id, user.id);
        const deleted = await auth.deleteAccount(user.id);
        assert.equal(deleted.user, null);
        assert.match(deleted.notice, /已永久删除/);
        await assert.rejects(auth.session(user.id), /登录状态已变更/);
        assert.deepEqual(deletes, Array(2).fill({
            method: 'POST', authorization: 'Bearer session-access-token', body: { confirm: true }
        }));
    } finally { auth.dispose(); }
});
