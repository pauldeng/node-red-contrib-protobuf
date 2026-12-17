const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { startNodeRed } = require('../helpers/node-red.js');
const { GOLDEN } = require('../helpers/edition2026-golden.js');

const DESCRIPTOR = path.resolve(__dirname, '..', 'assets', 'edition2026.binpb');
const ED_TYPE = 'examples.edition2026.Edition2026Type';

// In the real editor: enter the path of a binary descriptor, click Validate, Deploy, and click
// Inject. The object goes through encode and decode and shows in the Debug sidebar.
test('a descriptor path validates, deploys, encodes, and decodes', async ({ page }) => {
    const nr = await startNodeRed();
    try {
        await nr.deploy([
            { id: 'tab', type: 'tab', label: 'descriptor' },
            { id: 'pf', type: 'protobuf-file', protopath: '/absent/schema.proto', watchFile: false },
            { id: 'in', type: 'inject', z: 'tab', name: 'send', props: [{ p: 'payload' }], payload: JSON.stringify(GOLDEN[0].input), payloadType: 'json', topic: '', repeat: '', crontab: '', once: false, onceDelay: 0, x: 100, y: 60, wires: [['enc']] },
            { id: 'enc', type: 'encode', z: 'tab', name: '', protofile: 'pf', protoType: ED_TYPE, x: 260, y: 60, wires: [['dec']] },
            { id: 'dec', type: 'decode', z: 'tab', name: '', protofile: 'pf', protoType: ED_TYPE, x: 420, y: 60, wires: [['out']] },
            { id: 'out', type: 'debug', z: 'tab', name: '', active: true, tosidebar: true, complete: 'payload', targetType: 'msg', x: 580, y: 60, wires: [] },
        ]);
        await page.goto(nr.base);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.view && globalThis.RED.nodes.node('enc'));

        await page.evaluate(() => globalThis.RED.editor.edit(globalThis.RED.nodes.node('enc')));
        await page.locator('#node-input-btn-protofile-edit').click();
        await expect(page.locator('#node-config-input-protopath')).toHaveAttribute('placeholder', /schema\.binpb/);
        await expect(page.locator('#node-config-protopath-tip')).toContainText('.binpb, .desc, or .protoset');
        await page.locator('#node-config-input-protopath').fill(DESCRIPTOR);
        await page.locator('#node-config-protobuf-validate').click();
        await expect(page.locator('#node-config-protobuf-validate-result')).toContainText(`Loaded 2 type(s): ${ED_TYPE}`);
        await page.locator('#node-config-dialog-ok').click();
        await expect(page.locator('#node-config-dialog-ok')).toBeHidden();
        await page.locator('#node-dialog-ok').click();
        await expect(page.locator('#dialog-form')).toBeHidden();

        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        await page.locator('#red-ui-header-button-deploy').click();
        await expect(page.locator('#red-ui-notifications .red-ui-notification', { hasText: /Successfully deployed/ })).toBeVisible();

        await page.locator('.red-ui-flow-node-button').first().locator('.red-ui-flow-node-button-button').click();
        const message = page.locator('.red-ui-debug-msg');
        await expect(message).toHaveCount(1);
        await expect(message).toContainText('name: "alpha"');
        await expect(message).toContainText('level: "HIGH"');
        await page.screenshot({ path: path.join(__dirname, '..', '..', 'test-results', 'descriptor.png') });
    }
    finally {
        await nr.stop();
    }
});
