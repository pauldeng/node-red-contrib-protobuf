"use strict";

// The shipped example flows, deployed as they are in real Node-RED, then run with their own Inject
// node. The package-content checks at the top read the JSON files only: no runtime can tell which
// files ship or which node types they use.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const protobuf = require("protobufjs");
const { startNodeRed } = require("../helpers/node-red.js");
const { GOLDEN } = require("../helpers/edition2026-golden.js");

const dir = path.resolve(__dirname, "..", "..", "examples");
const PROTO_PREFIX = "node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/";
const ALLOWED = ["comment", "inject", "function", "debug", "encode", "decode", "protobuf-file"];
const DECODED = { timestamp: 1533295590569, foo: 1.5, bar: true, test: "Hello from the decode example", noMoreSnakeCase: true };
const TEXT = 'timestamp: 1533295590569\nfoo: 1.5\nbar: true\ntest: "hello"\nno_more_snake_case: true';

// path: the node types from the Inject node to the Debug node, following the wires.
// expect: what the Debug node shows for the payload of the Inject node (the list of every message).
const examples = {
  "01 encode basics.json": { path: "inject>encode>debug", proto: "proto3.proto", type: "TestType", expect: (p, type) => [hex(type.encode(type.fromObject(p)).finish())] },
  "02 decode basics.json": { path: "inject>function>decode>debug", proto: "proto3.proto", type: "TestType", expect: () => [DECODED] },
  "03 proto2 round trip.json": { path: "inject>encode>decode>debug", proto: "proto2.proto", type: "Proto2Type", expect: (p) => [p] },
  "04 proto3 round trip.json": { path: "inject>encode>decode>debug", proto: "proto3.proto", type: "TestType", expect: (p) => [p] },
  "05 edition 2023 round trip.json": { path: "inject>encode>decode>debug", proto: "edition2023.proto", type: "Edition2023Type", expect: (p) => [p] },
  "06 edition 2024 round trip.json": { path: "inject>encode>decode>debug", proto: "edition2024.proto", type: "Edition2024Type", expect: (p) => [p] },
  "07 delimited stream.json": { path: "inject>encode>decode>debug", proto: "proto3.proto", type: "TestType", delimited: true, expect: (p) => p },
  "08 chained protos.json": { path: "inject>encode>decode>debug", proto: "sensor.proto", type: "SensorReport", expect: (p) => [p] },
  "09 edition 2026 round trip.json": { path: "inject>encode>decode>debug", proto: "edition2026.proto", type: "examples.edition2026.Edition2026Type", delimited: true, expect: () => GOLDEN.map((g) => g.object) },
  "10 protojson and text format.json": { path: "inject>encode>decode>debug", proto: "proto3.proto", type: "TestType", expect: () => [TEXT] },
};
const hex = (buffer) => Buffer.from(buffer).toString("hex");
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

describe("shipped example flows", () => {
  it("the folder has exactly the documented files, with core and protobuf nodes only", () => {
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort(), Object.keys(examples));
    for (const [name, want] of Object.entries(examples)) {
      const nodes = read(name);
      assert.deepEqual(nodes.map((n) => n.type).filter((t) => !ALLOWED.includes(t)), [], name);
      assert.ok(nodes.some((n) => n.type === "comment") && nodes.some((n) => n.type === "debug"), `${name} needs a comment and a debug node`);
      const [config, ...more] = nodes.filter((n) => n.type === "protobuf-file");
      assert.equal(more.length, 0, `${name}: one schema node`);
      const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
      const route = [nodes.find((n) => n.type === "inject")];
      while (route.at(-1).wires?.flat().length) {
        assert.equal(route.at(-1).wires.flat().length, 1, `${name}: one wire out of each node`);
        route.push(byId[route.at(-1).wires.flat()[0]]);
      }
      assert.equal(route.map((n) => n.type).join(">"), want.path, `${name}: wiring`);
      assert.equal(config.watchFile, false, `${name}: examples do not watch files`);
      assert.equal(config.protopath, PROTO_PREFIX + want.proto);
      for (const node of nodes.filter((n) => n.type === "encode" || n.type === "decode")) {
        assert.equal(node.protofile, config.id);
        assert.equal(node.protoType, want.type);
        assert.equal(node.delimited === true, want.delimited === true, `${name}: delimited`);
      }
    }
  });

  describe("deployed", () => {
    let nr;
    before(async () => {
      nr = await startNodeRed();
      // The editor puts imported nodes on a tab; do the same here. Config nodes have no tab.
      const flows = Object.keys(examples).flatMap((name) => read(name).map((n) => (n.type === "protobuf-file" ? n : { ...n, z: "examples-tab" })));
      await nr.deploy([{ id: "examples-tab", type: "tab", label: "examples" }, ...flows]);
    });
    after(async () => {
      await nr.stop();
    });

    for (const [name, want] of Object.entries(examples)) {
      it(name, async () => {
        const nodes = read(name);
        const inject = nodes.find((n) => n.type === "inject");
        const payload = JSON.parse(inject.props.find((p) => p.p === "payload").v || "null");
        const type = new protobuf.Root().loadSync(path.join(dir, "protos", want.proto)).lookupType(want.type);
        const expected = want.expect(payload, type);
        const debug = nodes.find((n) => n.type === "debug");
        // The Debug node shows the payload, or the whole message; a Buffer is shown as { type, data }.
        const shown = (msg) => {
          const value = debug.complete === "true" ? msg.payload : msg;
          return value?.type === "Buffer" ? hex(value.data) : value;
        };
        const start = nr.mark();
        await nr.inject(inject.id);
        await nr.waitFor("debug", (d) => d.id === debug.id && isDeepStrictEqual(shown(d.msg), expected.at(-1)), { after: start, ms: 3000 });
        const seen = nr.history(start).filter((r) => r.kind === "debug" && r.id === debug.id).map((r) => shown(r.data.msg));
        assert.deepEqual(seen, expected);
      });
    }
  });
});
