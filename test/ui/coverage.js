const fs = require('node:fs');
const path = require('node:path');
const base = require('@playwright/test');

// Raw Chromium coverage of the editor scripts, one file per test, for scripts/check-editor-coverage.js.
// Node-RED adds the node scripts with no URL, so anonymous scripts must be reported.
const DIR = path.join(__dirname, '..', '..', 'coverage', 'editor-raw');
const OURS = /registerType\('(?:encode|decode|protobuf-file)'/;

const test = base.test.extend({
    page: async ({ page }, use, testInfo) => {
        await page.coverage.startJSCoverage({ reportAnonymousScripts: true, resetOnNavigation: false });
        await use(page);
        const entries = await page.coverage.stopJSCoverage();
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(path.join(DIR, `${testInfo.testId}.json`), JSON.stringify(entries.filter((entry) => OURS.test(entry.source || ''))));
    },
});

module.exports = { test, expect: base.expect };
