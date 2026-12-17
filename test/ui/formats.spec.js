const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { startNodeRed } = require('../helpers/node-red.js');

const protopath = path.join(__dirname, '..', 'assets', 'test.proto');
const OBJECT_OPTIONS = '#node-input-objectOptions';

// Two chains of inject, encode, decode and debug. Chain a gets ProtoJSON in both dialogs, and chain b
// gets Text Format. Chain a starts with options for the object format, which must survive.
function flow () {
    const chain = (key, payload, vt, extra, y) => [
        { id: `${key}-inject`, type: 'inject', z: 'tab', name: key, props: [{ p: 'payload', v: payload, vt }], repeat: '', crontab: '', once: false, onceDelay: 0.1, x: 150, y, wires: [[`${key}-encode`]] },
        { id: `${key}-encode`, type: 'encode', z: 'tab', protofile: 'pf', protoType: 'TestType', inputBytesType: 'Base64Url', x: 350, y, wires: [[`${key}-decode`]] },
        { id: `${key}-decode`, type: 'decode', z: 'tab', protofile: 'pf', protoType: 'TestType', ...extra, x: 550, y, wires: [[`${key}-debug`]] },
        { id: `${key}-debug`, type: 'debug', z: 'tab', complete: 'payload', targetType: 'msg', tosidebar: true, x: 750, y, wires: [] },
    ];
    return [
        { id: 'tab', type: 'tab', label: 'formats' },
        { id: 'pf', type: 'protobuf-file', protopath, watchFile: false },
        ...chain('a', '{"test":"from json","foo":1.5,"bar":true}', 'json', { longsType: 'Number', decodeDefaults: true }, 120),
        ...chain('b', 'test: "from text"\nbar: true', 'str', {}, 220),
    ];
}

async function setFormats (page, key, encodeValue, decodeValue) {
    await page.evaluate((id) => globalThis.RED.editor.edit(globalThis.RED.nodes.node(id)), `${key}-encode`);
    await expect(page.locator('#dialog-form')).toBeVisible();
    await expect(page.locator('#node-input-inputBytesType')).toBeVisible();
    await page.selectOption('#node-input-inputConversion', encodeValue);
    await expect(page.locator('#node-input-inputBytesType')).toBeHidden();
    await page.locator('#node-dialog-ok').click();
    await expect(page.locator('#dialog-form')).toBeHidden();

    await page.evaluate((id) => globalThis.RED.editor.edit(globalThis.RED.nodes.node(id)), `${key}-decode`);
    await expect(page.locator('#dialog-form')).toBeVisible();
    await expect(page.locator(OBJECT_OPTIONS)).toBeVisible();
    await page.selectOption('#node-input-outputFormat', decodeValue);
    await expect(page.locator(OBJECT_OPTIONS)).toBeHidden();
    await page.locator('#node-dialog-ok').click();
    await expect(page.locator('#dialog-form')).toBeHidden();
}

// The dialog shows what was saved. Bytes and the object options follow the formats.
async function expectDialogs (page, key, encodeValue, decodeValue, options) {
    await page.evaluate((id) => globalThis.RED.editor.edit(globalThis.RED.nodes.node(id)), `${key}-encode`);
    await expect(page.locator('#node-input-inputConversion')).toHaveValue(encodeValue);
    await expect(page.locator('#node-input-inputBytesType')).toBeHidden();
    await expect(page.locator('#node-input-inputBytesType')).toHaveValue('Base64Url');
    await page.locator('#node-dialog-cancel').click();
    await expect(page.locator('#dialog-form')).toBeHidden();

    await page.evaluate((id) => globalThis.RED.editor.edit(globalThis.RED.nodes.node(id)), `${key}-decode`);
    await expect(page.locator('#node-input-outputFormat')).toHaveValue(decodeValue);
    await expect(page.locator(OBJECT_OPTIONS)).toBeHidden();
    // The saved values stay, so the object format shows them again.
    await expect(page.locator('#node-input-longsType')).toHaveValue(options.longsType);
    await expect(page.locator('#node-input-decodeDefaults')).toBeChecked({ checked: options.decodeDefaults });
    await page.selectOption('#node-input-outputFormat', 'object');
    await expect(page.locator(OBJECT_OPTIONS)).toBeVisible();
    await page.locator('#node-dialog-cancel').click();
    await expect(page.locator('#dialog-form')).toBeHidden();
}

test('the dialogs save ProtoJSON and Text Format, and the flow runs with them', async ({ page }) => {
    const nr = await startNodeRed();
    try {
        await nr.deploy(flow());
        await page.goto(nr.base);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.nodes.node('a-encode'));

        await setFormats(page, 'a', 'protojson', 'protojson');
        await setFormats(page, 'b', 'textformat', 'textformat');
        await page.locator('#red-ui-header-button-deploy').click();
        await expect(page.locator('#red-ui-notifications .red-ui-notification', { hasText: /Successfully deployed/ })).toBeVisible();

        const saved = await page.evaluate(() => ['a', 'b'].map((key) => ['encode', 'decode'].map((type) => {
            const { inputConversion, outputFormat, longsType, decodeDefaults } = globalThis.RED.nodes.node(`${key}-${type}`);
            return { inputConversion, outputFormat, longsType, decodeDefaults };
        })));
        expect(saved).toEqual([
            [{ inputConversion: 'protojson' }, { outputFormat: 'protojson', longsType: 'Number', decodeDefaults: true }],
            [{ inputConversion: 'textformat' }, { outputFormat: 'textformat', longsType: 'String', decodeDefaults: false }],
        ]);

        await expectDialogs(page, 'a', 'protojson', 'protojson', { longsType: 'Number', decodeDefaults: true });
        await expectDialogs(page, 'b', 'textformat', 'textformat', { longsType: 'String', decodeDefaults: false });

        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        await page.locator('#a-inject .red-ui-flow-node-button-button').click();
        await page.locator('#b-inject .red-ui-flow-node-button-button').click();
        await expect(page.locator('.red-ui-debug-msg')).toHaveCount(2);
        // ProtoJSON gives an object without the defaults, and Text Format gives a string.
        const text = (await page.locator('.red-ui-debug-msg').allInnerTexts()).join('\n');
        expect(text).toContain('test: "from json"');
        expect(text).not.toContain('noMoreSnakeCase');
        expect(text).toContain('bar: true\u21b5test: "from text"');
    }
    finally {
        await nr.stop();
    }
});
