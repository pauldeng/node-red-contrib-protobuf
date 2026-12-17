'use strict';

// Line coverage of the three editor scripts (src/nodes/*.html), from the raw Chromium coverage
// that test/ui/coverage.js writes to coverage/editor-raw.
//   node scripts/check-editor-coverage.js --reset   delete the old raw data
//   node scripts/check-editor-coverage.js [gate]    print the result; exit 1 if a file is below gate percent
// Without a gate it only reports. A missing report always fails.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RAW = path.join(ROOT, 'coverage', 'editor-raw');
const FILES = ['encode', 'decode', 'protofile'];

if (process.argv[2] === '--reset') {
    fs.rmSync(RAW, { recursive: true, force: true });
    process.exit(0);
}
const gate = Number(process.argv[2] || 0);

const entries = fs.existsSync(RAW)
    ? fs.readdirSync(RAW).flatMap((name) => JSON.parse(fs.readFileSync(path.join(RAW, name), 'utf8')))
    : [];

// A line counts as covered when its first character is in a V8 range with a count above 0.
// Ranges nest, so apply the longest first and let the inner ones override it.
function coveredChars (entry) {
    const mask = new Uint8Array(entry.source.length);
    const ranges = entry.functions.flatMap((fn) => fn.ranges);
    ranges.sort((a, b) => (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset) || (b.count > 0) - (a.count > 0));
    for (const range of ranges) {
        mask.fill(range.count > 0 ? 1 : 0, range.startOffset, range.endOffset);
    }
    return mask;
}

let failed = false;
for (const name of FILES) {
    const html = fs.readFileSync(path.join(ROOT, 'src', 'nodes', `${name}.html`), 'utf8');
    const body = /<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(html)[1];
    const lines = body.split('\n');
    const covered = lines.map(() => false);
    for (const entry of entries.filter((item) => item.source.includes(body))) {
        const mask = coveredChars(entry);
        let offset = entry.source.indexOf(body);
        lines.forEach((line, index) => {
            const first = line.search(/\S/);
            covered[index] = covered[index] || (first >= 0 && mask[offset + first] === 1);
            offset += line.length + 1;
        });
    }
    const total = lines.filter((line) => line.trim() !== '').length;
    const hit = covered.filter(Boolean).length;
    const percent = (hit / total) * 100;
    console.log(`editor coverage ${name}.html: ${percent.toFixed(1)}% lines (${hit}/${total})`);
    failed = failed || hit === 0 || percent < gate;
}
if (failed) {
    console.error(`editor coverage failed: a file has no data or is below ${gate}%`);
    process.exit(1);
}
