const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { startNodeRed } = require('../helpers/node-red.js');
const { GOLDEN } = require('../helpers/edition2026-golden.js');

// The tracer path in the real editor: import the shipped example 09 from the Examples menu,
// deploy with the button, click Inject, and read the decoded objects in the Debug sidebar.
test('example 09 imports, deploys, and shows three decoded Edition 2026 messages', async ({ page }) => {
    const nr = await startNodeRed();
    try {
        await page.goto(nr.base);
        await page.waitForFunction(() => globalThis.RED && globalThis.RED.nodes && globalThis.RED.view);

        await page.evaluate(() => globalThis.RED.actions.invoke('core:show-examples-import-dialog'));
        const examplesTab = page.locator('#red-ui-clipboard-dialog-import-tab-examples');
        await examplesTab.locator('.red-ui-treeList-label', { hasText: '@pauldeng/node-red-contrib-protobuf' }).locator('i.fa-angle-right').click();
        await examplesTab.locator('.red-ui-treeList-label', { hasText: '09 edition 2026 round trip' }).click();
        await page.locator('#red-ui-clipboard-dialog-ok').click();
        // The imported nodes follow the pointer until the next click on the canvas.
        await page.locator('#red-ui-workspace-chart').click({ position: { x: 300, y: 200 } });
        await page.waitForFunction(() => {
            let decode = 0;
            globalThis.RED.nodes.eachNode((node) => { decode += node.type === 'decode' ? 1 : 0; });
            return decode === 1;
        });

        await page.evaluate(() => globalThis.RED.sidebar.show('debug'));
        await page.locator('#red-ui-header-button-deploy').click();
        await expect(page.locator('#red-ui-notifications .red-ui-notification', { hasText: /Successfully deployed/ })).toBeVisible();

        await page.locator('.red-ui-flow-node-button').first().locator('.red-ui-flow-node-button-button').click();

        await expect(page.locator('.red-ui-debug-msg')).toHaveCount(GOLDEN.length);
        // The sidebar shows the top-level fields of each object.
        const text = await page.locator('.red-ui-debug-msg').allInnerTexts();
        const names = text.map((entry) => entry.match(/name: "([^"]*)"/)?.[1]);
        expect(names).toEqual(GOLDEN.map((golden) => golden.object.name));
        expect(text.join('\n')).toContain('level: "HIGH"');
        await page.screenshot({ path: path.join(__dirname, '..', '..', 'test-results', 'edition2026-example.png') });
    }
    finally {
        await nr.stop();
    }
});
