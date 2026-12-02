'use strict';

const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { gzip, gunzip } = require('node:zlib');
const { createClient } = require('@supabase/supabase-js');

const PROJECT_URL = 'https://qkfiuhxwvoaavmapbvpc.supabase.co';
// The publishable key selects the project. Auth and RLS authorize each request.
const PUBLISHABLE_KEY = 'sb_publishable_xsVEMwCMo-6clQ4mtc7DNw_hfUJMoZs';
const CHUNK_BYTES = 360 * 1024;
const MAX_RECORD_BYTES = 256 * 1024 * 1024;
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const RECORD_FIELDS = 'record_key,revision,hash,parts';
const MAX_DIRECTORY_BYTES = 4096;
const AVATAR_BUCKET = 'aiui-avatars';
const MAX_AVATAR_BYTES = 128 * 1024;

function requestFetch(fetch) {
    return (input, options = {}) => {
        const timeout = AbortSignal.timeout(25000);
        const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        return fetch(input, { ...options, signal });
    };
}

function createAuthClient(fetch, storage) {
    return createClient(PROJECT_URL, PUBLISHABLE_KEY, {
        global: { fetch: requestFetch(fetch) },
        auth: { flowType: 'pkce', detectSessionInUrl: false, storage }
    });
}

async function isProviderEnabled(fetch, provider) {
    const response = await requestFetch(fetch)(PROJECT_URL + '/auth/v1/settings', {
        headers: { apikey: PUBLISHABLE_KEY }
    });
    if (!response.ok) throw new Error('无法读取 Supabase 登录设置');
    return (await response.json()).external?.[provider] === true;
}

function createUserClient(fetch, session) {
    return createClient(PROJECT_URL, PUBLISHABLE_KEY, {
        global: { fetch: requestFetch(fetch) },
        accessToken: async () => session.access_token
    });
}

async function deleteCloudAccount(fetch, session) {
    const response = await requestFetch(fetch)(PROJECT_URL + '/functions/v1/delete-account', {
        method: 'POST',
        headers: {
            apikey: PUBLISHABLE_KEY,
            authorization: 'Bearer ' + session.access_token,
            'content-type': 'application/json'
        },
        body: JSON.stringify({ confirm: true })
    });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.deleted === true) return;
    if (response.status === 401) throw new Error('登录已失效，请重新登录后再试。');
    if (response.status === 404) throw new Error('账号注销服务暂未启用。');
    throw new Error('账号注销未完成，请稍后重试。');
}

function createAvatarTransport(fetch, session) {
    const bucket = createUserClient(fetch, session).storage.from(AVATAR_BUCKET);
    const key = `${session.user.id}/avatar.jpg`;
    return {
        async download() {
            const { data, error } = await bucket.download(key, {}, { cache: 'no-store' });
            if (error || data.type !== 'image/jpeg' || data.size > MAX_AVATAR_BYTES) return null;
            return 'data:image/jpeg;base64,' + Buffer.from(await data.arrayBuffer()).toString('base64');
        },
        async upload(bytes) {
            const { error } = await bucket.upload(key, bytes, { contentType: 'image/jpeg', cacheControl: '0', upsert: true });
            if (error) throw new Error('头像上传失败：' + error.message);
        }
    };
}

function createCloudTransport(fetch, session) {
    const owner = session.user.id;
    const client = createUserClient(fetch, session);

    async function unwrap(request) {
        const { data, error } = await request;
        if (error) {
            const detail = error.code === 'PGRST205' || error.code === 'PGRST202'
                ? 'Supabase 云同步迁移尚未生效'
                : (error.message || '无法连接 Supabase');
            throw new Error(detail);
        }
        return data;
    }

    return {
        async changes(after) {
            return unwrap(client.from('aiui_cloud_records').select(RECORD_FIELDS)
                .eq('user_id', owner).gt('revision', after).order('revision').limit(200));
        },
        async downloadDirectory(hashes) {
            if (!Array.isArray(hashes) || !hashes.length || hashes.length > 50
                || hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) throw new Error('云端会话目录索引无效');
            const rows = await unwrap(client.from('aiui_cloud_chunks').select('hash,data')
                .eq('user_id', owner).in('hash', hashes).eq('part', 0));
            return Promise.all(rows.map(async row => {
                const json = await decompress(Buffer.from(row.data, 'base64'), { maxOutputLength: MAX_DIRECTORY_BYTES });
                if (sha256(json) !== row.hash) throw new Error('云端会话目录完整性校验失败');
                return [row.hash, json.toString('utf8')];
            }));
        },
        async download(hash, parts) {
            if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isInteger(parts) || parts < 1 || parts > 2048) {
                throw new Error('云端记录索引无效');
            }
            const chunks = [];
            for (let start = 0; start < parts; start += 4) {
                const rows = await unwrap(client.from('aiui_cloud_chunks').select('part,data')
                    .eq('user_id', owner).eq('hash', hash).gte('part', start).lt('part', Math.min(start + 4, parts)).order('part'));
                for (const row of rows) {
                    if (row.part !== chunks.length) throw new Error('云端记录缺少数据分块');
                    chunks.push(await decompress(Buffer.from(row.data, 'base64'), { maxOutputLength: CHUNK_BYTES }));
                }
            }
            if (parts !== chunks.length) throw new Error('云端记录缺少数据分块');
            const json = Buffer.concat(chunks);
            if (json.length > MAX_RECORD_BYTES) throw new Error('云端记录超过同步上限');
            if (sha256(json) !== hash) throw new Error('云端记录完整性校验失败');
            return json.toString('utf8');
        },
        async stage(hash, json) {
            if (typeof json !== 'string' || Buffer.byteLength(json) > MAX_RECORD_BYTES) {
                throw new Error('单条记录超过 256 MiB 的云同步上限');
            }
            if (sha256(json) !== hash) throw new Error('本地记录完整性校验失败');
            const encoded = Buffer.from(json);
            const parts = Math.ceil(encoded.length / CHUNK_BYTES);
            for (let start = 0; start < parts; start += 4) {
                const payload = [];
                for (let i = start; i < Math.min(start + 4, parts); i++) {
                    const chunk = await compress(encoded.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
                    payload.push(chunk.toString('base64'));
                }
                await unwrap(client.rpc('aiui_stage_cloud_chunks', { p_hash: hash, p_first: start, p_data: payload }));
            }
            return parts;
        },
        async apply(after, changes) {
            return unwrap(client.rpc('aiui_apply_cloud_changes', { p_after: after, p_changes: changes }));
        }
    };
}

module.exports = { PROJECT_URL, MAX_AVATAR_BYTES, createAuthClient, createAvatarTransport, createCloudTransport, deleteCloudAccount, isProviderEnabled };
