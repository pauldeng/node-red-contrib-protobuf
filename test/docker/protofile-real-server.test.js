"use strict";

// Runs inside the container that scripts/run-docker-tests.js starts (no network, the checkout is
// mounted at /workspace). It packs the checkout, installs the tarball into a folder of its own
// next to the dependencies of the checkout, and starts a real Node-RED there.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { startNodeRed } = require("../helpers/node-red.js");

const run = promisify(execFile);
const PACKAGE = "@pauldeng/node-red-contrib-protobuf";
const PROTO = "node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/test_messages_proto3.proto";
// The official sample HelloWorld: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481
const TYPE = "protobuf_test_messages.proto3.TestAllTypesProto3";
const PAYLOAD = { optionalString: "Hello, World!" };
const FLOW = [
  { id: "tab", type: "tab", label: "docker smoke" },
  { id: "pf", type: "protobuf-file", protopath: PROTO, watchFile: false },
  { id: "in", type: "inject", z: "tab", props: [{ p: "payload", v: JSON.stringify(PAYLOAD), vt: "json" }], wires: [["enc"]] },
  { id: "enc", type: "encode", z: "tab", protofile: "pf", protoType: TYPE, wires: [["dec"]] },
  { id: "dec", type: "decode", z: "tab", protofile: "pf", protoType: TYPE, wires: [["out"]] },
  { id: "out", type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
];

describe("protobuf Docker integration", () => {
  let work;
  let nr;
  let packed;
  let installed;
  before(async () => {
    assert.equal(process.env.PROTOBUF_DOCKER_TEST, "1");
    work = await fs.mkdtemp(path.join(os.tmpdir(), "nr-protobuf-package-"));
    const consumer = path.join(work, "consumer");
    installed = path.join(consumer, "node_modules", PACKAGE);
    await fs.mkdir(path.dirname(installed), { recursive: true });
    const { stdout } = await run("npm", ["pack", "/workspace", "--pack-destination", work, "--json"], { cwd: work });
    // npm 12 gives an object keyed by package name; older versions give an array.
    const info = Object.values(JSON.parse(stdout))[0];
    packed = info.files.map((file) => file.path);
    await run("tar", ["-xzf", path.join(work, info.filename), "-C", work]);
    await fs.rename(path.join(work, "package"), installed);
    const { dependencies } = JSON.parse(await fs.readFile(path.join(installed, "package.json"), "utf8"));
    for (const name of Object.keys(dependencies)) {
      await fs.symlink(path.join("/workspace", "node_modules", name), path.join(consumer, "node_modules", name), "dir");
    }
    nr = await startNodeRed({ consumerDir: consumer });
  });
  after(async () => {
    try {
      await nr?.stop();
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  });

  it("packs the files needed by Node-RED and the shipped examples", () => {
    for (const file of [
      "package.json", "src/index.js", "src/nodes/protofile.js", "src/nodes/protofile.html", "src/nodes/encode.js", "src/nodes/encode.html",
      "src/nodes/decode.js", "src/nodes/decode.html", "examples/04 proto3 round trip.json", "examples/protos/test_messages_proto3.proto", "examples/protos/LICENSE", "README.md", "CHANGELOG.md", "LICENSE",
    ]) {
      assert.ok(packed.includes(file), `${file} is missing from npm pack output`);
    }
    // The main entry of the tarball loads, with the dependencies of the checkout.
    assert.equal(typeof require(installed), "function");
  });

  it("registers the node types and the library from the package", async () => {
    const sets = (await nr.api("GET", "/nodes", undefined, { accept: "application/json" })).filter((set) => set.module === PACKAGE);
    assert.deepEqual(sets.flatMap((set) => set.types).sort(), ["decode", "encode", "protobuf-file"]);
    assert.deepEqual(await nr.api("GET", "/library/local/protobuf"), []); // 400 if the type is not registered
  });

  it("runs an encode and decode flow against a packaged example proto path", async () => {
    await nr.deploy(FLOW);
    const start = nr.mark();
    await nr.inject("in");
    const { data } = await nr.waitFor("debug", (d) => d.id === "out", { after: start });
    assert.deepEqual(data.msg, PAYLOAD);
  });

  it("serves the protobuf-file types route over HTTP from the package", async () => {
    const { ok, types } = await nr.api("POST", "/protobuf-file/types", { protopath: PROTO });
    assert.equal(ok, true);
    assert.ok(types.includes(TYPE));
  });
});
