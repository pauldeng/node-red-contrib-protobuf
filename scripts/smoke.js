"use strict";

// Tarball smoke test: pack this package, install node-red and the tarball into an empty consumer
// folder, start that Node-RED, deploy example 09, and compare the decoded values with the official
// samples. Run with: npm run test:smoke
const { execFile } = require("node:child_process");
const { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const assert = require("node:assert/strict");
const { startNodeRed } = require("../test/helpers/node-red.js");
const { json: samples } = require("../test/assets/protobuf-conformance/cases.json");

const run = promisify(execFile);
const root = path.resolve(__dirname, "..");
const PACKAGE = "@pauldeng/node-red-contrib-protobuf";

async function main() {
  const work = await mkdtemp(path.join(os.tmpdir(), "protobuf-smoke-"));
  let nr;
  try {
    const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
    const redVersion = lock.packages["node_modules/node-red"].version;

    const packed = await run("npm", ["pack", "--json", "--pack-destination", work], { cwd: root });
    // npm 12 gives an object keyed by package name; older versions give an array.
    const tarball = path.join(work, Object.values(JSON.parse(packed.stdout))[0].filename);

    const consumer = path.join(work, "consumer");
    await mkdir(consumer);
    await writeFile(path.join(consumer, "package.json"), '{"private":true}');
    await run("npm", ["install", "--no-audit", "--no-fund", `node-red@${redVersion}`, tarball], { cwd: consumer });

    nr = await startNodeRed({
      consumerDir: consumer,
      redJs: path.join(consumer, "node_modules", "node-red", "red.js"),
    });

    // The three node types must come from the consumer folder, not from the checkout.
    const installed = await realpath(path.join(consumer, "node_modules", PACKAGE));
    assert.ok(!installed.startsWith(root + path.sep), "the package must be a copy, not a link to the checkout");
    const sets = (await nr.api("GET", "/nodes", undefined, { accept: "application/json" })).filter((set) => set.module === PACKAGE);
    assert.deepEqual(sets.flatMap((set) => set.types).sort(), ["decode", "encode", "protobuf-file"]);
    // The tarball has the "files" list of package.json only, and protobufjs sits in the consumer folder.
    // Node-RED logs the folder that it loaded the module from.
    await nr.waitFor("log", (l) => l.includes(`Module: ${PACKAGE}`) && l.endsWith(installed), { after: 0 });
    assert.ok(sets.every((set) => set.local === true));
    await assert.rejects(access(path.join(installed, "test")), { code: "ENOENT" });
    await access(path.join(consumer, "node_modules", "protobufjs", "package.json"));

    const example = JSON.parse(await readFile(path.join(installed, "examples", "09 edition 2026 round trip.json"), "utf8"));
    // The editor puts imported nodes on a tab; do the same here. Config nodes have no tab.
    await nr.deploy([
      { id: "smoke-tab", type: "tab", label: "smoke" },
      ...example.map((node) => (node.type === "protobuf-file" ? node : { ...node, z: "smoke-tab" })),
    ]);
    const start = nr.mark();
    await nr.inject(example.find((node) => node.type === "inject").id);
    const debugId = example.find((node) => node.type === "debug").id;
    await nr.waitFor("debug", (d) => d.id === debugId && d.msg.mapStringForeignEnum, { after: start });
    const out = nr.history(start).filter((r) => r.kind === "debug" && r.id === debugId).map((r) => r.data.msg);
    // Sample EnumValueCustomJsonName: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L433
    assert.equal(out.length, 3);
    assert.deepEqual(out[0], samples.find((sample) => sample.name === "EnumValueCustomJsonName").json);
    console.log(`smoke: PASS (node-red ${redVersion}, ${PACKAGE} from tarball ${path.basename(tarball)}, ${out.length} messages)`);
  } finally {
    try {
      await nr?.stop();
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}

(async () => {
  try {
    await main();
  } catch (err) {
    console.error(`smoke: FAIL ${err.stack ?? err}`);
    process.exitCode = 1;
  }
})();
