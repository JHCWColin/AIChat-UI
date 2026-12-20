'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const profile = path.join(os.tmpdir(), 'aiui-composer-' + process.pid);
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
setTimeout(() => { console.error('Composer smoke timed out'); app.exit(1); }, 45000).unref();

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1140, height: 800, frame: false,
        webPreferences: { backgroundThrottling: false, offscreen: true } });
    const evaluate = source => win.webContents.executeJavaScript(source, true);
    const errors = [];
    win.webContents.on('console-message', ({level, message}) => {
        if (level === 'error') errors.push(message);
    });
    await win.loadFile(path.join(__dirname, '../index.html'));
    while (!await evaluate("document.getElementById('setup-guide-modal').classList.contains('modal-active')")) await sleep(50);
    await evaluate("closeSetupGuide(); I18N.setLocale('zh-CN'); setTheme('dark',false); window.electronAPI = {isElectron:true,updateAppearance(){}}; true");
    await sleep(400);

    async function capture(name) {
        await sleep(400);
        const bounds = await evaluate("document.querySelector('#input-footer').getBoundingClientRect().toJSON()");
        const extra = name === 'remove' ? 76 : 0;
        const screenshot = await win.webContents.capturePage({
            x: Math.floor(bounds.x), y: Math.floor(bounds.y) - extra, width: Math.floor(bounds.width), height: Math.ceil(bounds.height) + extra
        });
        await fs.writeFile(path.join(profile, name + '.png'), screenshot.toPNG());
    }
    async function checkLayout(count) {
        const state = await evaluate('(' + (function () {
            const bounds = selector => document.querySelector(selector).getBoundingClientRect();
            const area = bounds('.input-area');
            const input = bounds('#user-input');
            const plus = bounds('#attach-plus-btn');
            const send = bounds('#send-btn');
            const preview = bounds('#attachments-preview');
            return {
                cards: document.querySelectorAll('.input-area .attachment-card').length,
                contained: preview.height === 0 || (preview.top > area.top && preview.bottom <= input.top),
                aligned: plus.top >= input.bottom && plus.top === send.top && plus.left - area.left < 12 &&
                    area.right >= send.right && area.right - send.right < 12 && send.bottom <= area.bottom,
                icon: !!document.querySelector('#send-btn svg.lucide-corner-down-left'),
                fullWidth: input.width > area.width - 24
            };
        }).toString() + ')()');
        assert.deepEqual(state, { cards: count, contained: true, aligned: true, icon: true, fullWidth: true });
    }
    await checkLayout(0);
    assert.equal(await evaluate("document.documentElement.hasAttribute('data-ui-pending') || !!document.querySelector('#readme-container img')"), false);
    const modelIds = ['gpt-6.3-astra', 'claude-fable-5-2', 'gemini-3-pro-preview'];
    await evaluate(`applyTextModelList(${JSON.stringify(modelIds)}, 'gpt-6.3-astra')`);
    const label = "document.querySelector('#model-selector-trigger > span').textContent";
    assert.equal(await evaluate(label), 'GPT 6.3 Astra');
    await evaluate("document.getElementById('model-selector-trigger').click()");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.model-choice-popover .choice-option')].map(item => item.firstElementChild.textContent)"), modelIds);
    await evaluate("document.querySelectorAll('.model-choice-popover .choice-option')[1].click()");
    assert.equal(await evaluate(label), 'Claude Fable 5.2');
    assert.equal(await evaluate("getSelectedModelName()"), 'claude-fable-5-2');
    await evaluate("document.getElementById('model-selector-trigger').click(); document.querySelector('.model-choice-popover .choice-option').click()");
    await capture('empty');
    // Cloud can be the first opener. Adding a document must upgrade v1 without losing tool results.
    await evaluate("AIUICloudLocal.storeAsset('tool:before', {id:'before',content:'old result'})");
    const pdf = path.join(profile, '20261118183430168-项目设计文档-0932.pdf');
    await fs.writeFile(pdf, '%PDF-1.4\n' + ' '.repeat(18000));
    const cdp = win.webContents.debugger;
    cdp.attach('1.3');
    const data = { items: [], files: [path.join(__dirname, '../assets/backgrounds/9.JPG'), pdf], dragOperationsMask: 1 };
    const drag = type => cdp.sendCommand('Input.dispatchDragEvent', { type, x: 500, y: 150, data });
    await evaluate("document.getElementById('user-input').value='请结合这张图片，总结文档中的设计要点。'");
    await drag('dragEnter');
    await drag('dragOver');
    assert.equal(await evaluate("document.getElementById('attachment-drop-hint').hidden"), false);
    await capture('drag');
    await drag('drop');
    cdp.detach();
    await evaluate('pendingAttachments');
    assert.deepEqual(await evaluate("[currentAttachments.length, currentAttachments[0]?.isImage, !!currentAttachments[1]?.documentAttachmentId, document.getElementById('attachment-drop-hint').hidden]"), [2, true, true, true]);
    await checkLayout(2);
    await capture('mixed-dark');
    for (const [locale, expected] of Object.entries({
        en: 'Remove 9.JPG', ja: '9.JPG を削除', ko: '9.JPG 삭제',
        ru: 'Убрать 9.JPG', 'zh-TW': '移除 9.JPG', 'zh-CN': '移除 9.JPG'
    })) {
        await evaluate(`I18N.setLocale('${locale}'); document.querySelector('.attachment-remove').dispatchEvent(new MouseEvent('mouseenter'))`);
        assert.equal(await evaluate("document.getElementById('attachment-remove-tip').textContent"), expected);
    }
    await evaluate("document.querySelector('.attachment-file .attachment-remove').focus(); document.querySelector('.attachment-file .attachment-remove').dispatchEvent(new FocusEvent('focus'))");
    await capture('remove');
    assert.equal(await evaluate(`(() => {
        const remove = document.querySelector('.attachment-file .attachment-remove');
        const button = remove.getBoundingClientRect();
        const tip = document.getElementById('attachment-remove-tip');
        const rect = tip.getBoundingClientRect();
        return tip.textContent === '移除 ' + currentAttachments[1].name && rect.height > 0 &&
            rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= button.top &&
            button.top < remove.parentElement.getBoundingClientRect().top;
    })()`), true);
    await evaluate("document.querySelector('.attachment-file .attachment-remove').dispatchEvent(new FocusEvent('blur')); document.querySelector('.attachment-file .attachment-remove').blur()");
    assert.equal(await evaluate("getAgentStoredResult('before')"), 'old result');
    assert.deepEqual(await evaluate("AIUICloudLocal.allKeys('tool')"), ['before']);
    await evaluate("AIUICloudLocal.storeAsset('tool:after', {id:'after',content:'new result'})");
    assert.equal(await evaluate("AIUICloudLocal.readAsset('tool:after').then(item => item.content)"), 'new result');
    assert.equal(await evaluate("getAgentStoredResult('after')"), 'new result');
    await evaluate("setTheme('light',false)");
    await capture('mixed-light');
    win.setSize(420, 680);
    await sleep(250);
    await checkLayout(2);
    assert.equal(await evaluate("document.getElementById('attachments-preview').scrollWidth <= document.getElementById('attachments-preview').clientWidth"), true);
    await capture('narrow');
    await evaluate("document.querySelector('.attachment-image').click()");
    assert.equal(await evaluate("document.getElementById('lightbox-img').src === currentAttachments[0].fullDataUrl"), true);
    await evaluate("closeLightbox(); document.querySelector('.attachment-remove').click()");
    assert.equal(await evaluate("document.getElementById('image-detail-container').hidden"), true);
    await checkLayout(1);
    await evaluate("document.querySelector('.attachment-remove').click()");
    await checkLayout(0);
    assert.deepEqual(await evaluate('(' + (async function () {
        const text = new DataTransfer();
        text.setData('text/plain', 'plain text');
        const allowed = document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: text, bubbles: true, cancelable: true }));
        const input = document.getElementById('user-input');
        const clipboard = new DataTransfer();
        const blob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
        clipboard.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
        const file = new File(['abc'], 'a & b.txt', { type: 'text/plain' });
        const picker = document.getElementById('hidden-file-input');
        const selection = new DataTransfer();
        selection.items.add(file);
        picker.files = selection.files;
        picker.dispatchEvent(new Event('change'));
        await pendingAttachments;
        const names = getComposerAttachments().map(att => att.isImage ? 'image' : att.name);
        const alerts = [];
        window.alert = message => alerts.push(message);
        await addAttachments(Array(7).fill(file));
        await addAttachments([{ name: 'large.txt', size: AIUIDocumentVisual.maxFileBytes + 1 }]);
        const count = currentAttachments.length;
        const reading = addAttachments([file]);
        await Promise.resolve();
        clearAttachments();
        await reading;
        return [allowed, names, count, alerts.length, currentAttachments.length];
    }).toString() + ')()'), [true, ['image', 'a & b.txt'], 2, 2, 0]);
    assert.deepEqual(errors, []);
    console.log('Composer and IndexedDB smoke passed', profile);
    app.exit(0);
}).catch(error => { console.error(error, profile); app.exit(1); });
