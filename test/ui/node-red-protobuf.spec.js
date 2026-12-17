const { test, expect } = require('./coverage.js');
const path = require('node:path');
const { startNodeRed: startNodeRedProcess } = require('../helpers/node-red.js');

const repoRoot = path.resolve(__dirname, '../..');
const protoPath = path.join(repoRoot, 'test', 'assets', 'test.proto');

function encodeDecodeFlow () {
    const testPayload = {
        timestamp: 1533295590569,
        foo: 1.5,
        bar: true,
        test: 'Playwright protobuf UI',
        noMoreSnakeCase: true,
    };

    return [
        {
            id: 'flow-tab',
            type: 'tab',
            label: 'protobuf ui test',
            disabled: false,
            info: '',
        },
        {
            id: 'inject-node',
            type: 'inject',
            z: 'flow-tab',
            name: 'protobuf input',
            props: [
                { p: 'payload', v: JSON.stringify(testPayload), vt: 'json' },
                { p: 'topic', v: '', vt: 'str' },
            ],
            repeat: '',
            crontab: '',
            once: false,
            onceDelay: 0.1,
            x: 150,
            y: 120,
            wires: [['encode-node']],
        },
        {
            id: 'encode-node',
            type: 'encode',
            z: 'flow-tab',
            name: 'encode TestType',
            protofile: 'proto-config',
            protoType: 'TestType',
            x: 360,
            y: 120,
            wires: [['decode-node']],
        },
        {
            id: 'decode-node',
            type: 'decode',
            z: 'flow-tab',
            name: 'decode TestType',
            protofile: 'proto-config',
            protoType: 'TestType',
            x: 570,
            y: 120,
            wires: [['debug-node']],
        },
        {
            id: 'debug-node',
            type: 'debug',
            z: 'flow-tab',
            name: 'decoded payload',
            active: true,
            tosidebar: true,
            console: false,
            tostatus: false,
            complete: 'payload',
            targetType: 'msg',
            statusVal: '',
            statusType: 'auto',
            x: 790,
            y: 120,
            wires: [],
        },
        {
            id: 'proto-config',
            type: 'protobuf-file',
            z: '',
            name: 'UI test schema',
            protopath: protoPath,
            watchFile: false,
            keepCase: false,
        },
    ];
}

async function startNodeRed () {
    const nr = await startNodeRedProcess();
    try {
        await nr.deploy(encodeDecodeFlow());
    } catch (err) {
        await nr.stop();
        throw err;
    }
    return {
        baseUrl: nr.base,
        stop: nr.stop,
        get processOutput () {
            return nr.history().filter((record) => record.kind === 'log').map((record) => `${record.data}\n`);
        },
    };
}

async function openNodeDialog (page, nodeId) {
    await page.evaluate((id) => {
        globalThis.RED.editor.edit(globalThis.RED.nodes.node(id));
    }, nodeId);
    await expect(page.locator('#dialog-form')).toBeVisible();
}

async function closeNodeDialog (page) {
    await page.locator('#node-dialog-cancel').click();
    await expect(page.locator('#dialog-form')).toBeHidden();
}

async function getNodeHelpText (page, type) {
    return page.evaluate((nodeType) => {
        const help = globalThis.document.querySelector(`script[data-help-name="${nodeType}"]`);
        return help ? help.textContent : '';
    }, type);
}

test('Node-RED editor flow encodes and decodes a protobuf message', async ({ page }) => {
    const nodeRed = await startNodeRed();

    try {
        await page.goto(nodeRed.baseUrl);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.nodes.node('inject-node'));

        await expect(page.locator('.red-ui-palette-node[data-palette-type="encode"]')).toBeVisible();
        await expect(page.locator('.red-ui-palette-node[data-palette-type="decode"]')).toBeVisible();

        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        await page.locator('#inject-node .red-ui-flow-node-button-button').click();

        const debugPayload = page.locator('.red-ui-debug-msg-payload').last();
        await expect(debugPayload).toContainText('Playwright protobuf UI');
        await expect(debugPayload).toContainText('noMoreSnakeCase');
        await expect(debugPayload).toContainText('1533295590569');
    }
    catch (error) {
        throw new Error(`${error.message}\nNode-RED output:\n${nodeRed.processOutput.join('')}`, { cause: error });
    }
    finally {
        await nodeRed.stop();
    }
});

test('Node-RED import menu lists the packaged example flows', async ({ page }) => {
    const nodeRed = await startNodeRed();

    try {
        await page.goto(nodeRed.baseUrl);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.nodes.node('encode-node'));

        await page.evaluate(() => globalThis.RED.actions.invoke('core:show-examples-import-dialog'));
        await expect(page.locator('#red-ui-clipboard-dialog')).toBeVisible();

        const examplesTab = page.locator('#red-ui-clipboard-dialog-import-tab-examples');
        const packageEntry = examplesTab.locator('.red-ui-treeList-label', { hasText: '@pauldeng/node-red-contrib-protobuf' });
        await expect(packageEntry).toBeVisible();
        await packageEntry.locator('i.fa-angle-right').click();

        const exampleNames = [
            '01 encode basics',
            '02 decode basics',
            '03 proto2 round trip',
            '04 proto3 round trip',
            '05 edition 2023 round trip',
            '06 edition 2024 round trip',
            '07 delimited stream',
            '08 chained protos',
            '09 edition 2026 round trip',
            '10 protojson and text format',
        ];
        for (const name of exampleNames) {
            await expect(examplesTab.locator('.red-ui-treeList-label', { hasText: name })).toBeVisible();
        }

        await examplesTab.locator('.red-ui-treeList-label', { hasText: '04 proto3 round trip' }).click();
        await page.locator('#red-ui-clipboard-dialog-ok').click();

        await page.waitForFunction(() => {
            let imported = 0;
            globalThis.RED.nodes.eachNode((node) => {
                if (node.type === 'encode') {
                    imported += 1;
                }
            });
            return imported >= 2;
        });
    }
    catch (error) {
        throw new Error(`${error.message}\nNode-RED output:\n${nodeRed.processOutput.join('')}`, { cause: error });
    }
    finally {
        await nodeRed.stop();
    }
});

test('Node-RED editor dialogs expose modern protobuf configuration UI', async ({ page }) => {
    const nodeRed = await startNodeRed();

    try {
        await page.goto(nodeRed.baseUrl);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.nodes.node('encode-node'));

        const definitions = await page.evaluate(() => {
            const encode = globalThis.RED.nodes.getType('encode');
            const decode = globalThis.RED.nodes.getType('decode');
            const protofile = globalThis.RED.nodes.getType('protobuf-file');

            return {
                encode: {
                    color: encode.color,
                    icon: encode.icon,
                    protofileRequired: encode.defaults.protofile.required,
                    protoTypeRequired: encode.defaults.protoType.required,
                    inputLabel: encode.inputLabels,
                    outputLabel: encode.outputLabels,
                    delimitedDefault: encode.defaults.delimited && encode.defaults.delimited.value,
                    inputConversionDefault: encode.defaults.inputConversion && encode.defaults.inputConversion.value,
                    inputBytesTypeDefault: encode.defaults.inputBytesType && encode.defaults.inputBytesType.value,
                    validationFailureDefault: encode.defaults.validationFailure && encode.defaults.validationFailure.value,
                },
                decode: {
                    color: decode.color,
                    icon: decode.icon,
                    protofileRequired: decode.defaults.protofile.required,
                    protoTypeRequired: decode.defaults.protoType.required,
                    inputLabel: decode.inputLabels,
                    outputLabel: decode.outputLabels,
                    delimitedDefault: decode.defaults.delimited && decode.defaults.delimited.value,
                    delimitedOutputDefault: decode.defaults.delimitedOutput && decode.defaults.delimitedOutput.value,
                    dropHostileDefault: decode.defaults.dropHostile && decode.defaults.dropHostile.value,
                    outputFormatDefault: decode.defaults.outputFormat && decode.defaults.outputFormat.value,
                    enumsTypeDefault: decode.defaults.enumsType && decode.defaults.enumsType.value,
                    longsTypeDefault: decode.defaults.longsType && decode.defaults.longsType.value,
                    bytesTypeDefault: decode.defaults.bytesType && decode.defaults.bytesType.value,
                    decodeDefaultsDefault: decode.defaults.decodeDefaults && decode.defaults.decodeDefaults.value,
                    decodeArraysDefault: decode.defaults.decodeArrays && decode.defaults.decodeArrays.value,
                    decodeObjectsDefault: decode.defaults.decodeObjects && decode.defaults.decodeObjects.value,
                    decodeOneofsDefault: decode.defaults.decodeOneofs && decode.defaults.decodeOneofs.value,
                    decodeJsonDefault: decode.defaults.decodeJson && decode.defaults.decodeJson.value,
                },
                protofile: {
                    hasPrototypesDefault: Object.prototype.hasOwnProperty.call(protofile.defaults, 'prototypes'),
                    protopathRequiredInFileMode: protofile.defaults.protopath.validate.call({ sourceType: 'file' }, ''),
                    protopathOptionalInInlineMode: protofile.defaults.protopath.validate.call({ sourceType: 'inline' }, ''),
                    hasNameDefault: Object.prototype.hasOwnProperty.call(protofile.defaults, 'name'),
                    labelWithName: protofile.label.call({ name: 'Custom schema name', protopath: '/srv/protos/thing.proto' }),
                    labelWithoutName: protofile.label.call({ name: '', protopath: '/srv/protos/thing.proto' }),
                    sourceTypeDefault: protofile.defaults.sourceType && protofile.defaults.sourceType.value,
                    hasProtocontentDefault: Object.prototype.hasOwnProperty.call(protofile.defaults, 'protocontent'),
                },
            };
        });

        expect(definitions.encode.color).not.toBe(definitions.decode.color);
        expect(definitions.encode.icon).not.toBe(definitions.decode.icon);
        expect(definitions.encode.protofileRequired).toBe(true);
        expect(definitions.decode.protofileRequired).toBe(true);
        expect(definitions.encode.protoTypeRequired).toBe(false);
        expect(definitions.decode.protoTypeRequired).toBe(false);
        expect(definitions.encode.inputLabel).toBe('message');
        expect(definitions.encode.outputLabel).toBe('protobuf buffer');
        expect(definitions.decode.inputLabel).toBe('protobuf buffer');
        expect(definitions.decode.outputLabel).toBe('message');
        expect(definitions.protofile.hasPrototypesDefault).toBe(false);
        expect(definitions.protofile.protopathRequiredInFileMode).toBe(false);
        expect(definitions.protofile.protopathOptionalInInlineMode).toBe(true);
        expect(definitions.protofile.hasNameDefault).toBe(true);
        expect(definitions.protofile.labelWithName).toBe('Custom schema name');
        expect(definitions.protofile.labelWithoutName).toBe('thing.proto');
        expect(definitions.protofile.sourceTypeDefault).toBe('file');
        expect(definitions.protofile.hasProtocontentDefault).toBe(true);
        expect(definitions.encode.delimitedDefault).toBe(false);
        expect(definitions.encode.inputConversionDefault).toBe('protojson');
        expect(definitions.encode.inputBytesTypeDefault).toBe('String');
        expect(definitions.encode.validationFailureDefault).toBe('warn');
        expect(definitions.decode.delimitedDefault).toBe(false);
        expect(definitions.decode.delimitedOutputDefault).toBe('messages');
        expect(definitions.decode.dropHostileDefault).toBe(true);
        expect(definitions.decode.outputFormatDefault).toBe('protojson');
        expect(definitions.decode.enumsTypeDefault).toBe('String');
        expect(definitions.decode.longsTypeDefault).toBe('String');
        expect(definitions.decode.bytesTypeDefault).toBe('String');
        expect(definitions.decode.decodeDefaultsDefault).toBe(false);
        expect(definitions.decode.decodeArraysDefault).toBe(false);
        expect(definitions.decode.decodeObjectsDefault).toBe(false);
        expect(definitions.decode.decodeOneofsDefault).toBe(false);
        expect(definitions.decode.decodeJsonDefault).toBe(false);

        // One label column: every label starts at the same x and has the same width.
        for (const [id, labels] of [['encode-node', ['name', 'protofile', 'protoType', 'inputConversion', 'delimited', 'validationFailure']], ['decode-node', ['name', 'protofile', 'protoType', 'delimited', 'outputFormat', 'dropHostile']]]) {
            await openNodeDialog(page, id);
            const boxes = await page.evaluate((names) => names.map((name) => {
                const box = globalThis.document.querySelector(`label[for="node-input-${name}"]`).getBoundingClientRect();
                return [box.left, box.width, box.height];
            }), labels);
            expect(new Set(boxes.map((box) => `${box[0]}:${box[1]}`)).size).toBe(1);
            expect(Math.max(...boxes.map((box) => box[2]))).toBeLessThanOrEqual(24);
            const scroll = await page.evaluate(() => [globalThis.document.querySelector('#dialog-form').scrollWidth, globalThis.document.querySelector('#dialog-form').clientWidth]);
            expect(scroll[0]).toBeLessThanOrEqual(scroll[1]);
            if (id === 'encode-node') {
                await expect(page.locator('#node-input-inputBytesType')).toHaveCount(0);
                await expect(page.locator('#node-input-inputConversion')).toHaveValue('strict');
                await expect(page.locator('#node-input-inputConversion')).toContainText('Convert plain object');
                await expect(page.locator('#node-input-validationFailure')).toHaveValue('warn');
                await expect(page.locator('#node-input-validationFailure')).toContainText('Raise error');
                // The config-node dropdown shows the protobuf-file node's custom name.
                await expect(page.locator('#node-input-protofile option:checked')).toHaveText('UI test schema');
            }
            else {
                await expect(page.locator('#node-input-delimitedOutput-row')).toBeHidden();
                await page.locator('#node-input-delimited').check();
                await expect(page.locator('#node-input-delimitedOutput-row')).toBeVisible();
                await expect(page.locator('#node-input-delimitedOutput')).toHaveValue('messages');
                await expect(page.locator('#node-input-longsType')).toContainText('BigInt');
                await expect(page.locator('#node-input-bytesType')).toContainText('String (base64url)');
            }
            await expect(page.locator('#node-input-protoType')).toHaveAttribute('placeholder', 'package.Message');
            await closeNodeDialog(page);
        }

        await openNodeDialog(page, 'encode-node');
        await page.locator('#node-input-btn-protofile-edit').click();
        await expect(page.locator('#node-config-input-name')).toBeVisible();

        // Source defaults to file mode: path row visible, inline editor hidden.
        await expect(page.locator('#node-config-input-protopath')).toBeVisible();
        await expect(page.locator('#protobuf-inline-row')).toBeHidden();

        // Switching to inline reveals the Monaco editor and library buttons, hides the path and Watch file.
        await page.locator('#node-config-input-sourceType').selectOption('inline');
        await expect(page.locator('#node-config-input-protocontent-editor .monaco-editor')).toBeVisible();
        await expect(page.locator('#protobuf-file-row')).toBeHidden();
        await expect(page.locator('#protobuf-watch-row')).toBeHidden();
        // The library Save/Open button is injected next to the Name field.
        await expect(page.locator('#node-input-proto-lookup')).toBeVisible();
        await page.locator('#node-config-input-sourceType').selectOption('file');
        await expect(page.locator('#node-config-input-protopath')).toBeVisible();
        await expect(page.locator('#protobuf-watch-row')).toBeVisible();
        for (const field of ['protopath', 'watchFile', 'keepCase', 'sourceType']) {
            await expect(page.locator(`label[for="node-config-input-${field}"]`)).toBeVisible();
        }
        await page.locator('#node-config-dialog-cancel').click();
        await closeNodeDialog(page);

        await expect(page.locator('.red-ui-palette-node[data-palette-type="encode"]')).toBeVisible();
        await expect(page.locator('.red-ui-palette-node[data-palette-type="decode"]')).toBeVisible();

        await expect(page.locator('.red-ui-palette-node[data-palette-type="encode"] .red-ui-palette-label')).toHaveText('encode');
        await expect(page.locator('.red-ui-palette-node[data-palette-type="decode"] .red-ui-palette-label')).toHaveText('decode');

        const scriptTypes = await page.evaluate(() => {
            const types = {};
            for (const nodeType of ['encode', 'decode', 'protobuf-file']) {
                const template = globalThis.document.querySelector(`script[data-template-name="${nodeType}"]`);
                const help = globalThis.document.querySelector(`script[data-help-name="${nodeType}"]`);
                types[nodeType] = {
                    template: template && template.getAttribute('type'),
                    help: help && help.getAttribute('type'),
                };
            }
            return types;
        });

        for (const nodeType of ['encode', 'decode', 'protobuf-file']) {
            expect(scriptTypes[nodeType].template).toBe('text/html');
            expect(scriptTypes[nodeType].help).toBe('text/markdown');
        }

        const encodeHelp = await getNodeHelpText(page, 'encode');
        const decodeHelp = await getNodeHelpText(page, 'decode');
        const protofileHelp = await getNodeHelpText(page, 'protobuf-file');

        for (const [text, links] of [
            [encodeHelp, ['protobufjs.github.io/protobuf.js/Type.html', 'protobuf.dev/programming-guides/techniques/#streaming', 'protobuf.dev/programming-guides/json/', 'protobuf.dev/reference/protobuf/textformat-spec/', 'nodered.org/docs/user-guide/handling-errors', 'protobuf.dev/programming-guides/field_presence/']],
            [decodeHelp, ['protobufjs.github.io/protobuf.js/IConversionOptions.html', 'protobuf.dev/programming-guides/techniques/#streaming', 'protobuf.dev/programming-guides/json/', 'protobuf.dev/reference/protobuf/textformat-spec/']],
            [protofileHelp, ['protobuf.dev/programming-guides/techniques/#self-description', 'protobufjs.github.io/protobuf.js/IParseOptions.html', 'protobuf.dev/editions/features/', 'nodejs.org/api/fs.html#fswatch']],
        ]) {
            for (const link of links) {
                expect(text).toContain(link);
            }
        }
        expect(encodeHelp).toContain('### Delimited');
        expect(encodeHelp).toContain('### Invalid payload');
        expect(decodeHelp).toContain('- [Longs](https://protobufjs.github.io/protobuf.js/IConversionOptions.html)');
        expect(decodeHelp).toContain('BigInt does not work with JSON');
        expect(decodeHelp).not.toContain('Output option examples');
        expect(protofileHelp).toContain('### Edition 2026');
        expect(protofileHelp).toContain('--descriptor_set_out');
        expect(protofileHelp).toContain('**Validate** does not check them');
    }
    catch (error) {
        throw new Error(`${error.message}\nNode-RED output:\n${nodeRed.processOutput.join('')}`, { cause: error });
    }
    finally {
        await nodeRed.stop();
    }
});
