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

const dir = path.resolve(__dirname, "..", "..", "examples");
const PROTO_PREFIX = "node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/";
const ALLOWED = ["comment", "inject", "function", "debug", "encode", "decode", "protobuf-file"];
const P3 = "protobuf_test_messages.proto3.TestAllTypesProto3";
const P2 = "protobuf_test_messages.proto2.TestAllTypesProto2";
const EDITION = "protobuf_test_messages.editions.TestAllTypesEdition";
// The payloads are official samples, and the expected values come from protoc and from Google's Python
// library (see test/assets/protobuf-conformance/README.md), not from this package.
const CONFORMANCE = path.join(__dirname, "..", "assets", "protobuf-conformance");
const samples = JSON.parse(fs.readFileSync(path.join(CONFORMANCE, "cases.json"), "utf8"));
const sample = (name, type) => [...samples.json, ...samples.text].find((s) => s.name === name && s.type === type);
const goldenMessage = fs.readFileSync(path.join(CONFORMANCE, "golden_message.binpb"));

// path: the node types from the Inject node to the Debug node, following the wires.
// send: the payload of the Inject node. expect: what the Debug node shows (the list of every message).
const roundTrip = (proto, type, name) => ({ path: "inject>encode>decode>debug", proto, type, send: sample(name, type).json, expect: () => [sample(name, type).json] });
// The URL of each sample is at the example that uses it.
const stream = ["HelloWorld", "StringRepeatedField", "MessageRepeatedField"].map((name) => sample(name, P3).json);
const enums = ["EnumValueCustomJsonName", "RepeatedEnumValueCustomJsonName", "MapEnumValueCustomJsonName"].map((name) => JSON.parse(sample(name, `${EDITION}2026`).input));
const examples = {
  // Sample HelloWorld: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481
  "01 encode basics.json": { path: "inject>encode>debug", proto: "test_messages_proto3.proto", type: P3, send: sample("HelloWorld", P3).json, expect: () => [sample("HelloWorld", P3).hex] },
  // Sample HelloWorld: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481
  "02 decode basics.json": { path: "inject>function>decode>debug", proto: "test_messages_proto3.proto", type: P3, code: sample("HelloWorld", P3).hex, expect: () => [sample("HelloWorld", P3).json] },
  // Sample GroupFieldNoColon: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/text_format_conformance_suite.cc#L309
  "03 proto2 round trip.json": roundTrip("test_messages_proto2.proto", P2, "GroupFieldNoColon"),
  // Sample MessageRepeatedField: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L3458
  "04 proto3 round trip.json": roundTrip("test_messages_proto3.proto", P3, "MessageRepeatedField"),
  // Sample ValidDelimitedField.GroupLike: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L387
  "05 edition 2023 round trip.json": roundTrip("test_messages_edition2023.proto", `${EDITION}2023`, "ValidDelimitedField.GroupLike"),
  // Sample StringRepeatedField: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L3452
  "06 edition 2024 round trip.json": roundTrip("edition2024/test_messages_proto3.proto", P3, "StringRepeatedField"),
  // Sample HelloWorld: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481
  // Sample StringRepeatedField: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L3452
  // Sample MessageRepeatedField: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L3458
  "07 delimited stream.json": { path: "inject>encode>decode>debug", proto: "test_messages_proto3.proto", type: P3, delimited: true, send: stream, expect: () => stream },
  // Sample golden_message: https://github.com/protocolbuffers/protobuf/blob/v37.0/objectivec/Tests/golden_message
  "08 chained protos.json": {
    path: "inject>decode>debug",
    proto: "unittest.proto",
    type: "proto2_unittest.TestAllTypes",
    send: [...goldenMessage],
    expect: (type) => [type.toObject(type.decode(goldenMessage), { longs: String, enums: String, bytes: String })],
  },
  // Sample EnumValueCustomJsonName: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L433
  // Sample RepeatedEnumValueCustomJsonName: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L446
  // Sample MapEnumValueCustomJsonName: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L454
  "09 edition 2026 round trip.json": {
    path: "inject>encode>decode>debug",
    proto: "test_messages_edition2026.proto",
    type: `${EDITION}2026`,
    delimited: true,
    send: enums,
    // The output always has the ProtoJSON name of an enum value.
    expect: () => JSON.parse(JSON.stringify(enums).replaceAll("FOREIGN_ENUM_EDITION2026_BAZ", "customBaz")),
  },
  // Sample Int64FieldMaxValue: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2885
  "10 protojson and text format.json": { path: "inject>encode>decode>debug", proto: "test_messages_proto3.proto", type: P3, send: sample("Int64FieldMaxValue", P3).json, expect: () => [sample("Int64FieldMaxValue", P3).text.trim()] },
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
    let goldenType;
    before(async () => {
      nr = await startNodeRed();
      // All imports of this schema start in the folder of its first file.
      const root = new protobuf.Root();
      root.resolvePath = (origin, target) => (origin ? path.join(dir, "protos", target) : target);
      goldenType = root.loadSync(path.join(dir, "protos", "unittest.proto")).lookupType("proto2_unittest.TestAllTypes");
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
        if (want.send) assert.deepEqual(JSON.parse(inject.props.find((p) => p.p === "payload").v), want.send);
        if (want.code) assert.ok(nodes.find((n) => n.type === "function").func.includes(want.code));
        const expected = want.expect(goldenType);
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

  it("the first flow of the README uses an official sample and a part of the official schema", () => {
    const readme = fs.readFileSync(path.join(dir, "..", "README.md"), "utf8");
    const flow = readme.slice(readme.indexOf("## First flow"), readme.indexOf("## Options by task"));
    const payload = JSON.parse(flow.match(/JSON value `([^`]+)`/)[1]);
    // Sample HelloWorld: https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481
    const hello = sample("HelloWorld", P3);
    const type = protobuf.parse(flow.match(/```proto\n([\s\S]*?)```/)[1].replace(/^ {3}/gm, "")).root.lookupType(P3);
    assert.deepEqual(payload, hello.json);
    assert.equal(hex(type.encode(type.create(payload)).finish()), hello.hex);
    assert.ok(flow.includes([...Buffer.from(hello.hex, "hex")].slice(0, 6).join(", ")), "the bytes in the text");
  });
});
