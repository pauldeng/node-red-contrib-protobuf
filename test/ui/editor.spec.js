const { test, expect } = require('./coverage.js');
const fs = require('node:fs');
const path = require('node:path');
const { startNodeRed } = require('../helpers/node-red.js');

const ASSETS = path.join(__dirname, '..', 'assets');
const TEST_PROTO = path.join(ASSETS, 'test.proto');
const PROTO2 = path.join(ASSETS, 'proto2.proto');
const SAMPLES = JSON.parse(fs.readFileSync(path.join(ASSETS, 'protobuf-conformance', 'cases.json'), 'utf8'));
const RESULT = '#node-config-protobuf-validate-result';

const inject = (id, payload, wires, y) => ({ id, type: 'inject', z: 'tab', name: id, props: [{ p: 'payload', v: JSON.stringify(payload), vt: 'json' }], repeat: '', crontab: '', once: false, onceDelay: 0, x: 100, y, wires: [wires] });
const debug = (id, complete, y) => ({ id, type: 'debug', z: 'tab', name: id, active: true, tosidebar: true, complete, targetType: complete === 'payload' ? 'msg' : 'jsonata', x: 700, y, wires: [] });

async function start (page, flow) {
    const nr = await startNodeRed();
    try {
        await nr.deploy(flow);
        await page.goto(nr.base);
        const probe = flow.find((node) => node.z).id;
        await page.waitForFunction((id) => globalThis.RED && globalThis.RED.view && globalThis.RED.nodes.node(id), probe);
    }
    catch (error) {
        await nr.stop();
        throw error;
    }
    return nr;
}

const edit = async (page, id) => {
    await page.evaluate((nodeId) => globalThis.RED.editor.edit(globalThis.RED.nodes.node(nodeId)), id);
    await expect(page.locator('#dialog-form')).toBeVisible();
};
const save = async (page) => {
    await page.locator('#node-dialog-ok').click();
    await expect(page.locator('#dialog-form')).toBeHidden();
};
const deploy = async (page) => {
    await page.locator('#red-ui-header-button-deploy').click();
    await expect(page.locator('#red-ui-notifications .red-ui-notification', { hasText: /Successfully deployed/ })).toBeVisible();
};
// Counts the replies of the types route that the editor has handled.
const countReplies = (page) => page.evaluate(() => {
    globalThis.replies = 0;
    globalThis.$(globalThis.document).on('ajaxComplete', (event, request, settings) => { globalThis.replies += settings.url === 'protobuf-file/types' ? 1 : 0; });
});
const typeList = (page) => page.locator('#node-input-protoType').evaluate((input) => [...input.list.options].map((option) => option.value));
const click = (page, id) => page.locator(`#${id} .red-ui-flow-node-button-button`).click();

test('a new encode node: pick a schema, pick a suggested type, deploy, and read Debug', async ({ page }) => {
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'new node' },
        { id: 'pf', type: 'protobuf-file', name: 'proto3 schema', protopath: TEST_PROTO, watchFile: false },
        { id: 'pf2', type: 'protobuf-file', name: 'proto2 schema', protopath: PROTO2, watchFile: false },
        inject('go', { test: 'from a new node', bar: true }, [], 60),
        { id: 'dec', type: 'decode', z: 'tab', protofile: 'pf', protoType: 'TestType', x: 500, y: 60, wires: [['out']] },
        debug('out', 'payload', 60),
    ]);
    try {
        await page.locator('.red-ui-palette-node[data-palette-type="encode"]').dragTo(page.locator('#red-ui-workspace-chart'), { targetPosition: { x: 300, y: 250 } });
        await page.locator('.red-ui-flow-node-group, .red-ui-flow-node').filter({ hasText: 'encode' }).last().dblclick();
        await expect(page.locator('#dialog-form')).toBeVisible();
        // The reply for schema A is held. The user picks schema B, and B answers first. The late reply of A is ignored.
        const gate = Promise.withResolvers();
        await page.route('**/protobuf-file/types', async (route) => {
            if (route.request().postDataJSON().protopath === TEST_PROTO) {
                await gate.promise;
            }
            await route.continue();
        });
        await countReplies(page);
        const select = page.locator('#node-input-protofile');
        await select.selectOption({ label: 'proto3 schema' });
        await select.selectOption({ label: 'proto2 schema' });
        await expect.poll(() => typeList(page)).toEqual(['Proto2Type']);
        gate.resolve();
        await page.waitForFunction(() => globalThis.replies >= 2);
        expect(await typeList(page)).toEqual(['Proto2Type']);
        await page.unroute('**/protobuf-file/types');
        // A new selection clears the old names before the reply, and the new names come in.
        const second = Promise.withResolvers();
        await page.route('**/protobuf-file/types', async (route) => {
            await second.promise;
            await route.continue();
        });
        await select.selectOption({ label: 'proto3 schema' });
        expect(await typeList(page)).toEqual([]);
        second.resolve();
        await expect.poll(() => typeList(page)).toEqual(['TestType']);
        await page.locator('#node-input-protoType').fill('TestType');
        await save(page);

        await page.evaluate(() => {
            let created;
            globalThis.RED.nodes.eachNode((node) => { created = node.type === 'encode' ? node : created; });
            globalThis.RED.nodes.addLink({ source: globalThis.RED.nodes.node('go'), sourcePort: 0, target: created });
            globalThis.RED.nodes.addLink({ source: created, sourcePort: 0, target: globalThis.RED.nodes.node('dec') });
            globalThis.RED.nodes.dirty(true);
        });
        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        await deploy(page);
        await click(page, 'go');
        await expect(page.locator('.red-ui-debug-msg')).toContainText('test: "from a new node"');
    }
    finally {
        await nr.stop();
    }
});

// New nodes must convert as the official tools do, with no option changed. Each sample has its line in the
// field `source` of test/assets/protobuf-conformance/cases.json, with the results of protoc and of Google's library:
// https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc
test('new encode and decode nodes give the official results with their default settings', async ({ page }) => {
    const type = 'protobuf_test_messages.proto3.TestAllTypesProto3';
    const samples = ['TimestampMaxValue', 'Int64FieldMaxValue', 'EnumField', 'OptionalWrapperTypesWithNonDefaultValue', 'BytesField']
        .map((name) => SAMPLES.json.find((sample) => sample.name === name && sample.type === type));
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'defaults' },
        { id: 'pf', type: 'protobuf-file', name: 'official', protopath: path.join(ASSETS, '..', '..', 'examples', 'protos', 'test_messages_proto3.proto'), watchFile: false },
        inject('go', samples.map((sample) => sample.json), ['split'], 60),
        { id: 'split', type: 'function', z: 'tab', func: 'return [msg.payload.map((payload) => ({ payload }))];', outputs: 1, x: 300, y: 60, wires: [[]] },
        ...['bytes', 'out'].map((id) => ({ ...debug(id, 'true', 60), targetType: 'full' })),
    ]);
    try {
        for (const [kind, y] of [['encode', 250], ['decode', 350]]) {
            await page.locator(`.red-ui-palette-node[data-palette-type="${kind}"]`).dragTo(page.locator('#red-ui-workspace-chart'), { targetPosition: { x: 300, y } });
            await page.locator('.red-ui-flow-node-group, .red-ui-flow-node').filter({ hasText: kind }).last().dblclick();
            await expect(page.locator('#dialog-form')).toBeVisible();
            await page.locator('#node-input-protofile').selectOption({ label: 'official' });
            await page.locator('#node-input-protoType').fill(type);
            await save(page);
        }
        await page.evaluate(() => {
            const { nodes } = globalThis.RED;
            const made = {};
            nodes.eachNode((node) => { made[node.type] = node; });
            for (const [source, target] of [[nodes.node('split'), made.encode], [made.encode, made.decode], [made.encode, nodes.node('bytes')], [made.decode, nodes.node('out')]]) {
                nodes.addLink({ source, sourcePort: 0, target });
            }
            nodes.dirty(true);
        });
        await deploy(page);
        const mark = nr.mark();
        const got = { bytes: [], out: [] };
        await nr.inject('go');
        await nr.waitFor('debug', (d) => {
            got[d.id]?.push(d.msg.payload);
            return got.bytes.length === samples.length && got.out.length === samples.length;
        }, { after: mark });
        expect(got.bytes.map((bytes) => Buffer.from(bytes.data).toString('hex'))).toEqual(samples.map((sample) => sample.hex));
        expect(got.out).toEqual(samples.map((sample) => sample.json));
    }
    finally {
        await nr.stop();
    }
});

test('a flow of version 2 does not get the default format of a new node', async ({ page }) => {
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'old' },
        { id: 'pf', type: 'protobuf-file', protopath: TEST_PROTO, watchFile: false },
        ...['open', 'closed', 'untouched'].flatMap((key, index) => [
            { id: `${key}-enc`, type: 'encode', z: 'tab', protofile: 'pf', protoType: 'TestType', x: 300, y: 60 + index * 60, wires: [[]] },
            { id: `${key}-dec`, type: 'decode', z: 'tab', protofile: 'pf', protoType: 'TestType', x: 500, y: 60 + index * 60, wires: [[]] },
        ]),
    ]);
    try {
        await edit(page, 'open-enc');
        await expect(page.locator('#node-input-inputConversion')).toHaveValue('strict');
        await save(page);
        await edit(page, 'open-dec');
        await expect(page.locator('#node-input-outputFormat')).toHaveValue('object');
        await expect(page.locator('#node-input-dropHostile')).toBeChecked();
        await save(page);
        // The user can turn the protection off, and the value stays.
        await edit(page, 'closed-dec');
        await page.locator('#node-input-outputFormat').selectOption('protojson');
        await page.locator('#node-input-dropHostile').uncheck();
        await save(page);
        await edit(page, 'closed-dec');
        await expect(page.locator('#node-input-dropHostile')).not.toBeChecked();
        await page.locator('#node-dialog-cancel').click();
        await page.evaluate(() => globalThis.RED.nodes.dirty(true));
        await deploy(page);
        const flow = await nr.api('GET', '/flows');
        const saved = (id) => (flow.flows ?? flow).find((node) => node.id === id);
        expect(saved('open-enc').inputConversion).toBe('strict');
        expect(saved('open-dec').outputFormat).toBe('object');
        expect(saved('open-dec').dropHostile).toBe(true);
        expect(saved('closed-dec').dropHostile).toBe(false);
        // A value here would change what the node does.
        expect(saved('closed-enc').inputConversion).toBeUndefined();
        expect(saved('untouched-dec').outputFormat).toBeUndefined();
        expect(saved('untouched-dec').dropHostile).toBeUndefined();
    }
    finally {
        await nr.stop();
    }
});

test('Validate: count, error as text, clear on edit, and a late reply is ignored', async ({ page }) => {
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'validate' },
        { id: 'pf', type: 'protobuf-file', name: 'schema', protopath: TEST_PROTO, watchFile: false },
        { id: 'enc', type: 'encode', z: 'tab', protofile: 'pf', protoType: 'TestType', x: 200, y: 60, wires: [[]] },
    ]);
    try {
        await edit(page, 'enc');
        await page.locator('#node-input-btn-protofile-edit').click();
        const validate = page.locator('#node-config-protobuf-validate');
        await validate.click();
        await expect(page.locator(`${RESULT} summary`)).toHaveText('1 message type');
        await expect(page.locator(`${RESULT} details`)).toContainText('TestType');
        // An edit of any schema field clears the result.
        await page.locator('#node-config-input-keepCase').check();
        await expect(page.locator(RESULT)).toBeEmpty();

        // The error is text, not HTML.
        await page.route('**/protobuf-file/types', (route) => route.fulfill({ json: { ok: false, error: '<img src=x onerror="globalThis.hacked=1">' } }));
        await validate.click();
        await expect(page.locator(RESULT)).toHaveText('<img src=x onerror="globalThis.hacked=1">');
        await expect(page.locator(`${RESULT} img`)).toHaveCount(0);
        await page.unroute('**/protobuf-file/types');

        // The reply is held. The user edits the path and does not validate again. The late reply is ignored.
        const gate = Promise.withResolvers();
        await page.route('**/protobuf-file/types', async (route) => {
            await gate.promise;
            await route.continue();
        });
        await countReplies(page);
        await validate.click();
        await page.locator('#node-config-input-protopath').fill(PROTO2);
        gate.resolve();
        await page.waitForFunction(() => globalThis.replies >= 1);
        await expect(page.locator(RESULT)).toBeEmpty();

        // A refused request says so, and it is not "no answer".
        await page.unroute('**/protobuf-file/types');
        await page.route('**/protobuf-file/types', (route) => route.fulfill({ status: 403, body: 'denied' }));
        await validate.click();
        await expect(page.locator(RESULT)).toHaveText('Validation request failed (HTTP 403).');
        await page.unroute('**/protobuf-file/types');

        // A user who picks inline gets the template. The label names the editor, and typing clears the result.
        const editorText = page.locator('#node-config-input-protocontent-editor [role=textbox]');
        await page.locator('#node-config-input-sourceType').selectOption('inline');
        await expect(page.locator('#node-config-input-protocontent-editor')).toContainText('MyMessage');
        await expect(editorText).toHaveAttribute('aria-label', 'Definition');
        await page.locator('#protobuf-definition-label').click();
        await expect(editorText).toBeFocused();
        await validate.click();
        await expect(page.locator(`${RESULT} summary`)).toHaveText('1 message type');
        await page.locator('#protobuf-definition-label').click();
        await page.keyboard.type(' ');
        await expect(page.locator(RESULT)).toBeEmpty();
        await page.locator('#node-config-dialog-cancel').click();
    }
    finally {
        await nr.stop();
    }
});

test('decode dialog: object options by keyboard, count in the title, open when not default', async ({ page }) => {
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'decode' },
        { id: 'pf', type: 'protobuf-file', name: 'schema', protopath: TEST_PROTO, watchFile: false },
        { id: 'plain', type: 'decode', z: 'tab', protofile: 'pf', protoType: 'TestType', x: 200, y: 60, wires: [[]] },
        { id: 'changed', type: 'decode', z: 'tab', protofile: 'pf', protoType: 'TestType', longsType: 'Number', decodeJson: true, x: 200, y: 120, wires: [[]] },
    ]);
    const title = page.locator('#node-input-details-title');
    try {
        await edit(page, 'changed');
        await expect(page.locator('#node-input-details')).toHaveJSProperty('open', true);
        await expect(title).toHaveText('Object options (2 changed)');
        await page.locator('#node-input-longsType').selectOption('String');
        await expect(title).toHaveText('Object options (1 changed)');
        await page.locator('#node-dialog-cancel').click();
        await expect(page.locator('#dialog-form')).toBeHidden();

        await edit(page, 'plain');
        await expect(page.locator('#node-input-details')).toHaveJSProperty('open', false);
        await expect(title).toHaveText('Object options');
        // Wait for the suggestions first: a list that fills while the field has focus can take a key press.
        await expect.poll(() => typeList(page)).toEqual(['TestType']);
        await page.locator('#node-input-protoType').focus();
        const next = async (selector, key = 'Tab') => {
            await page.keyboard.press(key);
            await expect(page.locator(selector)).toBeFocused();
        };
        await next('#node-input-delimited');
        await page.keyboard.press('Space');
        await expect(page.locator('#node-input-delimitedOutput-row')).toBeVisible();
        await next('#node-input-delimitedOutput');
        await next('#node-input-outputFormat');
        await next('#node-input-dropHostile');
        await next('#node-input-details-title');
        await page.keyboard.press('Enter');
        await expect(page.locator('#node-input-details')).toHaveJSProperty('open', true);
        await expect(page.locator('#node-input-enumsType')).toBeVisible();
        await next('#node-input-enumsType');
        // ArrowDown at the last option does nothing, so the key press can be repeated.
        await expect(async () => {
            await page.keyboard.press('ArrowDown');
            await expect(title).toHaveText('Object options (1 changed)', { timeout: 1000 });
        }).toPass();
        // Defaults includes the empty arrays and objects, so these two cannot change while it is on.
        const included = page.locator('#node-input-decodeArrays, #node-input-decodeObjects');
        await page.locator('#node-input-decodeArrays').check();
        await page.locator('#node-input-decodeDefaults').check();
        for (const box of await included.all()) {
            await expect(box).toBeDisabled();
        }
        await page.locator('#node-input-outputFormat').selectOption('textformat');
        await expect(page.locator('#node-input-details')).toBeHidden();
        await save(page);
        const saved = await page.evaluate(() => {
            const { enumsType, decodeDefaults, decodeArrays, decodeObjects } = globalThis.RED.nodes.node('plain');
            return { enumsType, decodeDefaults, decodeArrays, decodeObjects };
        });
        expect(saved).toEqual({ enumsType: 'Number', decodeDefaults: true, decodeArrays: true, decodeObjects: false });
        await edit(page, 'plain');
        await page.locator('#node-input-outputFormat').selectOption('object');
        await expect(page.locator('#node-input-decodeArrays')).toBeDisabled();
        await page.locator('#node-input-decodeDefaults').uncheck();
        for (const box of await included.all()) {
            await expect(box).toBeEnabled();
        }
        await page.locator('#node-dialog-cancel').click();
    }
    finally {
        await nr.stop();
    }
});

test('proto2 and proto3 round trips, and an error that a Catch node handles', async ({ page }) => {
    const chain = (key, protofile, type, payload, y, failure) => [
        inject(`${key}-in`, payload, [`${key}-enc`], y),
        { id: `${key}-enc`, type: 'encode', z: 'tab', protofile, protoType: type, validationFailure: failure, x: 300, y, wires: [[`${key}-dec`]] },
        { id: `${key}-dec`, type: 'decode', z: 'tab', protofile, protoType: type, x: 500, y, wires: [['out']] },
    ];
    const nr = await start(page, [
        { id: 'tab', type: 'tab', label: 'round trips' },
        { id: 'p3', type: 'protobuf-file', protopath: TEST_PROTO, watchFile: false },
        { id: 'p2', type: 'protobuf-file', protopath: PROTO2, watchFile: false },
        ...chain('a', 'p3', 'TestType', { test: 'proto3 ok' }, 60, 'warn'),
        ...chain('b', 'p2', 'Proto2Type', { name: 'proto2 ok', tags: ['x'] }, 120, 'warn'),
        ...chain('c', 'p3', 'TestType', { foo: 'not a number' }, 180, 'error'),
        { id: 'catch', type: 'catch', z: 'tab', scope: null, uncaught: false, x: 300, y: 240, wires: [['err']] },
        debug('out', 'payload', 60),
        debug('err', 'error.message', 240),
    ]);
    try {
        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        for (const key of ['a', 'b', 'c']) {
            await click(page, `${key}-in`);
        }
        const messages = page.locator('.red-ui-debug-msg');
        await expect(messages).toHaveCount(3);
        const text = (await messages.allInnerTexts()).join('\n');
        expect(text).toContain('test: "proto3 ok"');
        expect(text).toContain('name: "proto2 ok"');
        expect(text).toContain('foo: number expected');
    }
    finally {
        await nr.stop();
    }
});

test('a 2.0.2 flow opens and saves with the same values', async ({ page }) => {
    const flow = JSON.parse(fs.readFileSync(path.join(ASSETS, 'upgrade', 'flow-2.0.2.json'), 'utf8').replaceAll('__ASSETS__', ASSETS));
    // An inline schema with no text: opening and saving it must not insert the template.
    flow.push({ id: 'pf:empty', type: 'protobuf-file', name: 'empty inline', sourceType: 'inline', protopath: '', protocontent: '', watchFile: true, keepCase: false });
    const nodes = flow.filter((node) => node.type === 'encode' || node.type === 'decode');
    const nr = await start(page, flow);
    try {
        const ids = nodes.filter((node, index) => index % 4 === 0).map((node) => node.id);
        for (const id of ids) {
            await edit(page, id);
            await save(page);
        }
        for (const configId of ['pf:opts', 'pf:empty']) {
            await page.evaluate((id) => globalThis.RED.editor.editConfig('', 'protobuf-file', id), configId);
            await page.locator('#node-config-dialog-ok').click();
            await expect(page.locator('#node-config-dialog-ok')).toBeHidden();
        }

        const exported = await page.evaluate(() => globalThis.RED.nodes.createCompleteNodeSet({ credentials: false }));
        for (const id of [...ids, 'pf:opts', 'pf:empty']) {
            const before = flow.find((node) => node.id === id);
            const after = exported.find((node) => node.id === id);
            for (const key of Object.keys(before).filter((name) => !['x', 'y', 'z', 'wires'].includes(name))) {
                expect(after[key], `${id} ${key}`).toEqual(before[key]);
            }
        }
        expect(ids.length).toBeGreaterThan(10);
    }
    finally {
        await nr.stop();
    }
});

test('the help of the three nodes renders with no literal colon entries', async ({ page }) => {
    const nr = await start(page, [{ id: 'tab', type: 'tab', label: 'help' }, { id: 'e', type: 'encode', z: 'tab', x: 100, y: 60, wires: [[]] }]);
    try {
        const stray = await page.evaluate(() => ['encode', 'decode', 'protobuf-file'].map((type) => {
            const box = globalThis.document.createElement('div');
            box.innerHTML = globalThis.RED.nodes.getNodeHelp(type);
            // An untyped ": name : text" entry stays literal text inside a definition list that has no term.
            return [type, box.querySelectorAll('dt').length, [...box.querySelectorAll('p, dl')].filter((element) => element.textContent.trim().startsWith(':') || (element.tagName === 'DL' && !element.querySelector('dt'))).length];
        }));
        expect(stray.map(([, terms]) => terms > 0)).toEqual([true, true, false]);
        expect(stray.map(([, , colons]) => colons)).toEqual([0, 0, 0]);
    }
    finally {
        await nr.stop();
    }
});
