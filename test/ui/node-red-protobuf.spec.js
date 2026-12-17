const { test, expect } = require('@playwright/test');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const repoRoot = path.resolve(__dirname, '../..');
const nodeRedBin = path.join(repoRoot, 'node_modules', '.bin', 'node-red');
const protoPath = path.join(repoRoot, 'test', 'assets', 'test.proto');

async function getFreePort () {
    const server = net.createServer();

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    const address = server.address();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.close(resolve);
    });

    return address.port;
}

async function waitForEditor (baseUrl, processOutput) {
    const deadline = Date.now() + 30000;
    let lastError;

    while (Date.now() < deadline) {
        try {
            await new Promise((resolve, reject) => {
                const request = http.get(baseUrl, (response) => {
                    response.resume();
                    if (response.statusCode === 200) {
                        resolve();
                        return;
                    }
                    reject(new Error(`Node-RED returned HTTP ${response.statusCode}`));
                });

                request.once('error', reject);
                request.setTimeout(1000, () => {
                    request.destroy(new Error('Node-RED editor request timed out'));
                });
            });
            return;
        }
        catch (error) {
            lastError = error;
            await delay(250);
        }
    }

    throw new Error(`Node-RED did not start in time: ${lastError}\n${processOutput.join('')}`);
}

async function waitForExit (processHandle) {
    if (processHandle.exitCode !== null) {
        return;
    }

    await new Promise((resolve) => {
        processHandle.once('exit', resolve);
    });
}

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
    const userDir = await fs.mkdtemp(path.join(os.tmpdir(), 'node-red-protobuf-ui-'));
    const nodeModulesDir = path.join(userDir, 'node_modules');
    const scopeDir = path.join(nodeModulesDir, '@pauldeng');
    const moduleLink = path.join(scopeDir, 'node-red-contrib-protobuf');
    const settingsPath = path.join(userDir, 'settings.js');
    const flowPath = path.join(userDir, 'flows.json');
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const processOutput = [];

    await fs.mkdir(scopeDir, { recursive: true });
    await fs.symlink(repoRoot, moduleLink, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.writeFile(
        path.join(userDir, 'package.json'),
        JSON.stringify({
            private: true,
            dependencies: {
                '@pauldeng/node-red-contrib-protobuf': `file:${repoRoot}`,
            },
        }, null, 2),
    );
    await fs.writeFile(flowPath, JSON.stringify(encodeDecodeFlow(), null, 2));
    await fs.writeFile(settingsPath, [
        'module.exports = {',
        '    flowFile: "flows.json",',
        '    credentialSecret: false,',
        '    logging: { console: { level: "fatal", metrics: false, audit: false } },',
        '    externalModules: { palette: { allowInstall: false, allowUpload: false } },',
        '    editorTheme: { tours: false },',
        '};',
        '',
    ].join('\n'));

    const processHandle = childProcess.spawn(nodeRedBin, [
        '--userDir', userDir,
        '--settings', settingsPath,
        '--port', String(port),
        '--no-telemetry',
    ], {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    processHandle.stdout.on('data', (data) => processOutput.push(data.toString()));
    processHandle.stderr.on('data', (data) => processOutput.push(data.toString()));

    try {
        await waitForEditor(baseUrl, processOutput);
    }
    catch (error) {
        processHandle.kill();
        await waitForExit(processHandle);
        await fs.rm(userDir, { recursive: true, force: true });
        throw error;
    }

    return {
        baseUrl,
        processOutput,
        async stop () {
            processHandle.kill();
            await waitForExit(processHandle);
            await fs.rm(userDir, { recursive: true, force: true });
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
        expect(definitions.encode.inputLabel).toBe('object');
        expect(definitions.encode.outputLabel).toBe('protobuf buffer');
        expect(definitions.decode.inputLabel).toBe('protobuf buffer');
        expect(definitions.decode.outputLabel).toBe('object');
        expect(definitions.protofile.hasPrototypesDefault).toBe(false);
        expect(definitions.protofile.protopathRequiredInFileMode).toBe(false);
        expect(definitions.protofile.protopathOptionalInInlineMode).toBe(true);
        expect(definitions.protofile.hasNameDefault).toBe(true);
        expect(definitions.protofile.labelWithName).toBe('Custom schema name');
        expect(definitions.protofile.labelWithoutName).toBe('thing.proto');
        expect(definitions.protofile.sourceTypeDefault).toBe('file');
        expect(definitions.protofile.hasProtocontentDefault).toBe(true);
        expect(definitions.encode.delimitedDefault).toBe(false);
        expect(definitions.encode.inputConversionDefault).toBe('strict');
        expect(definitions.encode.inputBytesTypeDefault).toBe('String');
        expect(definitions.encode.validationFailureDefault).toBe('warn');
        expect(definitions.decode.delimitedDefault).toBe(false);
        expect(definitions.decode.delimitedOutputDefault).toBe('messages');
        expect(definitions.decode.enumsTypeDefault).toBe('String');
        expect(definitions.decode.longsTypeDefault).toBe('String');
        expect(definitions.decode.bytesTypeDefault).toBe('String');
        expect(definitions.decode.decodeDefaultsDefault).toBe(false);
        expect(definitions.decode.decodeArraysDefault).toBe(false);
        expect(definitions.decode.decodeObjectsDefault).toBe(false);
        expect(definitions.decode.decodeOneofsDefault).toBe(false);
        expect(definitions.decode.decodeJsonDefault).toBe(false);

        await openNodeDialog(page, 'encode-node');
        await expect(page.locator('label[for="node-input-protofile"]')).toContainText('Proto file');
        await expect(page.locator('label[for="node-input-protoType"]')).toContainText('Type');
        await expect(page.locator('#node-input-protoType')).toHaveAttribute('placeholder', 'Example: package.Message');
        await expect(page.locator('#node-input-protobuf-type-tip')).toContainText('When msg.protobufType is set, the value overrides this field');
        await expect(page.locator('#node-input-delimited')).toBeVisible();
        await expect(page.locator('#dialog-form').getByText('Input options', { exact: true })).toBeVisible();
        await expect(page.locator('#node-input-inputConversion')).toBeVisible();
        await expect(page.locator('#node-input-inputConversion')).toHaveValue('strict');
        await expect(page.locator('#node-input-inputConversion')).toContainText('Convert plain object');
        await expect(page.locator('#node-input-inputBytesType')).toBeVisible();
        await expect(page.locator('#node-input-inputBytesType')).toHaveValue('String');
        await expect(page.locator('#node-input-inputBytesType')).toContainText('String (base64url)');
        await expect(page.locator('#node-input-validationFailure')).toBeVisible();
        await expect(page.locator('#node-input-validationFailure')).toHaveValue('warn');
        await expect(page.locator('#node-input-validationFailure')).toContainText('Raise error');
        const encodeInputLayout = await page.evaluate(() => {
            function rect (selector) {
                return globalThis.document.querySelector(selector).getBoundingClientRect();
            }
            return {
                inputConversionLabelHeight: rect('label[for="node-input-inputConversion"]').height,
                validationFailureLabelHeight: rect('label[for="node-input-validationFailure"]').height,
                inputBytesTypeLabelHeight: rect('label[for="node-input-inputBytesType"]').height,
                selectWidths: [
                    rect('#node-input-inputConversion').width,
                    rect('#node-input-inputBytesType').width,
                    rect('#node-input-validationFailure').width,
                ],
            };
        });
        expect(encodeInputLayout.inputConversionLabelHeight).toBeLessThanOrEqual(24);
        expect(encodeInputLayout.inputBytesTypeLabelHeight).toBeLessThanOrEqual(24);
        expect(encodeInputLayout.validationFailureLabelHeight).toBeLessThanOrEqual(24);
        expect(Math.max(...encodeInputLayout.selectWidths)).toBeLessThanOrEqual(320);
        // The config-node dropdown shows the protobuf-file node's custom name.
        await expect(page.locator('#node-input-protofile option:checked')).toHaveText('UI test schema');
        await closeNodeDialog(page);

        await openNodeDialog(page, 'decode-node');
        await expect(page.locator('label[for="node-input-protofile"]')).toContainText('Proto file');
        await expect(page.locator('label[for="node-input-protoType"]')).toContainText('Type');
        await expect(page.locator('#node-input-protoType')).toHaveAttribute('placeholder', 'Example: package.Message');
        await expect(page.locator('#node-input-protobuf-type-tip')).toContainText('When msg.protobufType is set, the value overrides this field');
        await expect(page.locator('#node-input-delimited')).toBeVisible();
        await expect(page.locator('#node-input-delimitedOutput-row')).toBeHidden();
        await page.locator('#node-input-delimited').check();
        await expect(page.locator('#node-input-delimitedOutput-row')).toBeVisible();
        await expect(page.locator('#node-input-delimitedOutput')).toHaveValue('messages');
        await page.locator('#node-input-delimited').uncheck();
        await expect(page.locator('#node-input-delimitedOutput-row')).toBeHidden();
        // Output conversion options.
        await expect(page.locator('#node-input-enumsType')).toBeVisible();
        await expect(page.locator('#node-input-longsType')).toBeVisible();
        await expect(page.locator('#node-input-longsType')).toContainText('BigInt');
        await expect(page.locator('#node-input-bytesType')).toBeVisible();
        await expect(page.locator('#node-input-bytesType')).toContainText('String (base64url)');
        await expect(page.locator('#node-input-enumsType')).toHaveValue('String');
        await expect(page.locator('#node-input-longsType')).toHaveValue('String');
        await expect(page.locator('#node-input-bytesType')).toHaveValue('String');
        await expect(page.locator('#node-input-decodeDefaults')).toBeVisible();
        await expect(page.locator('#node-input-decodeArrays')).toBeVisible();
        await expect(page.locator('#node-input-decodeObjects')).toBeVisible();
        await expect(page.locator('#node-input-decodeOneofs')).toBeVisible();
        await expect(page.locator('#node-input-decodeJson')).toBeVisible();
        const decodeOutputLayout = await page.evaluate(() => {
            function rect (selector) {
                return globalThis.document.querySelector(selector).getBoundingClientRect();
            }
            function centerY (selector) {
                const box = rect(selector);
                return box.top + (box.height / 2);
            }
            return {
                selectWidths: [
                    rect('#node-input-enumsType').width,
                    rect('#node-input-longsType').width,
                    rect('#node-input-bytesType').width,
                ],
                emptyArraysLabelHeight: rect('label[for="node-input-decodeArrays"]').height,
                emptyObjectsLabelHeight: rect('label[for="node-input-decodeObjects"]').height,
                emptyArraysAlignment: Math.abs(
                    centerY('#node-input-decodeArrays')
                    - centerY('#node-input-decodeArrays + span'),
                ),
            };
        });
        expect(Math.max(...decodeOutputLayout.selectWidths)).toBeLessThanOrEqual(320);
        expect(decodeOutputLayout.emptyArraysLabelHeight).toBeLessThanOrEqual(24);
        expect(decodeOutputLayout.emptyObjectsLabelHeight).toBeLessThanOrEqual(24);
        expect(decodeOutputLayout.emptyArraysAlignment).toBeLessThanOrEqual(4);
        await closeNodeDialog(page);

        await openNodeDialog(page, 'encode-node');
        await page.locator('#node-input-btn-protofile-edit').click();
        await expect(page.locator('#node-config-input-name')).toBeVisible();
        await expect(page.locator('label[for="node-config-input-name"]')).toContainText('Name');

        // Source defaults to file mode: path row visible, inline editor hidden.
        await expect(page.locator('#node-config-input-sourceType')).toBeVisible();
        await expect(page.locator('#node-config-input-protopath')).toBeVisible();
        await expect(page.locator('#protobuf-inline-row')).toBeHidden();

        // Switching to inline reveals the Monaco editor and library buttons, hides the path row.
        await page.locator('#node-config-input-sourceType').selectOption('inline');
        await expect(page.locator('#node-config-input-protocontent-editor')).toBeVisible();
        await expect(page.locator('#protobuf-file-row')).toBeHidden();
        await expect(page.locator('#node-config-input-protocontent-editor .monaco-editor')).toBeVisible();
        // The library Save/Open button is injected next to the Name field.
        await expect(page.locator('#node-input-proto-lookup')).toBeVisible();
        await page.locator('#node-config-input-sourceType').selectOption('file');
        await expect(page.locator('#node-config-input-protopath')).toBeVisible();
        await expect(page.locator('#protobuf-inline-row')).toBeHidden();

        await expect(page.locator('label[for="node-config-input-protopath"]')).toContainText('Proto path');
        await expect(page.locator('label[for="node-config-input-watchFile"]')).toContainText('Watch file');
        await expect(page.locator('label[for="node-config-input-keepCase"]')).toContainText('Keep case');
        await expect(page.locator('label[for="node-config-input-keepCase"]').locator('..')).toContainText('Keep names like');
        await expect(page.locator('#node-config-protopath-tip')).toContainText('Use commas to load multiple .proto files');
        await expect(page.locator('#node-config-watch-tip')).toContainText('All listed files are watched');

        // Validate button lists the message types for the configured path.
        await expect(page.locator('#node-config-protobuf-validate')).toBeVisible();
        await page.locator('#node-config-protobuf-validate').click();
        await expect(page.locator('#node-config-protobuf-validate-result')).toContainText('TestType');

        // A bad path surfaces the load error instead of a type list.
        await page.locator('#node-config-input-protopath').fill('/no/such/schema.proto');
        await page.locator('#node-config-protobuf-validate').click();
        await expect(page.locator('#node-config-protobuf-validate-result')).toContainText('could not be loaded');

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

        expect(encodeHelp).toContain('msg.protobufType overrides the configured message type');
        expect(encodeHelp).toContain('Delimited');
        expect(encodeHelp).toContain('Convert plain object');
        expect(encodeHelp).toContain('String (base64url)');
        expect(encodeHelp).toContain('protobuf.js fromObject');
        expect(encodeHelp).toContain('Raise error');
        expect(encodeHelp).toContain('Example');
        expect(encodeHelp).toContain('https://protobufjs.github.io/protobuf.js/Type.html');
        expect(encodeHelp).toContain('https://protobuf.dev/programming-guides/encoding/');
        expect(encodeHelp).toContain('[!WARNING]');
        expect(encodeHelp).toContain('false vs not set');
        expect(encodeHelp).toContain('https://protobuf.dev/programming-guides/field_presence/');
        expect(decodeHelp).toContain('partial decoded message');
        expect(decodeHelp).toContain('one message per decoded item');
        expect(decodeHelp).toContain('Example');
        expect(decodeHelp).toContain('| Option | Default | Effect | Example |');
        expect(decodeHelp).toContain('| Defaults | unchecked |');
        expect(decodeHelp).toContain('| Empty arrays | unchecked |');
        expect(decodeHelp).toContain('| Empty objects | unchecked |');
        expect(decodeHelp).toContain('| Virtual oneofs | unchecked |');
        expect(decodeHelp).toContain('| JSON floats | unchecked |');
        expect(decodeHelp).toContain('Output option examples');
        expect(decodeHelp).toContain('With **Defaults** checked');
        expect(decodeHelp).toContain('With **Longs** set to `BigInt`');
        expect(decodeHelp).toContain('With **Virtual oneofs** checked');
        expect(decodeHelp).not.toContain(': Enums :');
        expect(decodeHelp).toContain('https://protobufjs.github.io/protobuf.js/Type.html');
        expect(decodeHelp).toContain('https://protobuf.dev/programming-guides/techniques/#streaming');
        expect(decodeHelp).toContain('[!WARNING]');
        expect(decodeHelp).toContain('`BigInt` is not JSON-serializable');
        expect(decodeHelp).toContain('false vs not set');
        expect(decodeHelp).toContain('optional bool enabled = 1;');
        expect(decodeHelp).toContain('https://protobuf.dev/programming-guides/field_presence/');
        expect(protofileHelp).toContain('syntax = "proto3"');
        expect(protofileHelp).toContain('https://protobuf.dev/programming-guides/editions/');
        expect(protofileHelp).toContain('https://protobufjs.github.io/protobuf.js/Root.html');
        expect(protofileHelp).toContain('[!TIP]');
        expect(protofileHelp).toContain('https://protobuf.dev/programming-guides/field_presence/');
        expect(protofileHelp).toContain('Use commas to load multiple');
        expect(protofileHelp).toContain('/flows/protos/messages.proto,/flows/protos/common.proto');
        expect(protofileHelp).toContain('All listed files are watched');
        expect(protofileHelp).toContain('keepCase');
        expect(protofileHelp).toContain('Validate');
        expect(protofileHelp).toContain('device_id');
        expect(protofileHelp).toContain('deviceId');
    }
    catch (error) {
        throw new Error(`${error.message}\nNode-RED output:\n${nodeRed.processOutput.join('')}`, { cause: error });
    }
    finally {
        await nodeRed.stop();
    }
});
