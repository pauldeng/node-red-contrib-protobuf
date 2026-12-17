"use strict";
// Hostile buffers: a few bytes that make very many objects. The decode node drops them, and Node-RED
// stays up. The schema is the official proto3 test schema of protobuf.
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const protobuf = require("protobufjs");
const { startNodeRed } = require("../helpers/node-red.js");

const TYPE = "protobuf_test_messages.proto3.TestAllTypesProto3";
const PROTO = path.join(__dirname, "..", "..", "examples", "protos", "test_messages_proto3.proto");
const { fields } = new protobuf.Root().loadSync(PROTO).lookupType(TYPE);
const hex = (writer) => Buffer.from(writer.finish()).toString("hex");
const field = (name) => protobuf.Writer.create().uint32((fields[name].id << 3) | 2);
// The field with a length that says how many bytes of `unit` follow.
const list = (name, length, head = "") => hex(field(name).uint32(length + head.length / 2)) + head;
const EMPTY_MESSAGE = hex(field("repeatedNestedMessage").uint32(0));
const anyHead = (length) => hex(protobuf.Writer.create().uint32(10).string(`type.googleapis.com/${TYPE}`).uint32(18).uint32(length));

const deep = (n) => {
  let head = list("repeatedInt32", n);
  for (let level = 0; level < 90; level++) {
    head = list("recursiveMessage", n, head);
  }
  return head;
};

const MANY = 1_100_000;
const SMALL = 100_000;
// An empty message of the official type has 85 lists and maps. It takes 100 times fewer of them.
const LARGE_TYPE = { many: 20_000, small: 5_000 };
const DROPPED = /^Error: Buffer dropped: \d+ bytes make more than 1000000 items\. To decode it, clear "Drop hostile buffers"\.$/;
// head, then `unit` count times. size: how many items a decoded payload has.
const cases = {
  "empty messages, ProtoJSON": { unit: EMPTY_MESSAGE, config: { outputFormat: "protojson" } },
  "empty messages, object, in a flow without the option": { unit: EMPTY_MESSAGE, config: {} },
  "empty messages, Text Format": { unit: EMPTY_MESSAGE, config: { outputFormat: "textformat" } },
  "empty strings": { unit: hex(field("repeatedString").uint32(0)), config: { outputFormat: "protojson" } },
  "64-bit numbers in a packed list": { head: (n) => list("repeatedInt64", n), unit: "01", config: { outputFormat: "protojson" } },
  "numbers in a packed list, Text Format": { head: (n) => list("repeatedInt32", n), unit: "01", config: { outputFormat: "textformat" } },
  // The spaces before each line use more memory than the number.
  "numbers 90 levels deep, Text Format": { many: 60_000, small: 5_000, head: deep, unit: "01", config: { outputFormat: "textformat" } },
  "empty messages of a large type": { ...LARGE_TYPE, unit: hex(field("repeatedNestedMessage").uint32(2).uint32(18).uint32(0)), config: { outputFormat: "protojson" } },
  "empty frames": { ...LARGE_TYPE, unit: "00", config: { outputFormat: "protojson", delimited: true, delimitedOutput: "array" } },
  "empty messages inside an Any": { head: (n) => list("optionalAny", (n * EMPTY_MESSAGE.length) / 2, anyHead((n * EMPTY_MESSAGE.length) / 2)), unit: EMPTY_MESSAGE, config: { outputFormat: "protojson" } },
};

describe("hostile buffers", () => {
  let nr;
  before(async () => {
    nr = await startNodeRed();
    const build = (head, unit, count) => `msg.payload = Buffer.concat([Buffer.from("${head}", "hex"), Buffer.alloc(${(count * unit.length) / 2}, Buffer.from("${unit}", "hex"))]); return msg;`;
    const chain = (id, { head = () => "", unit, config }, count) => [
      { id: `${id}-in`, type: "inject", z: "tab", props: [], wires: [[`${id}-make`]] },
      { id: `${id}-make`, type: "function", z: "tab", func: build(head(count), unit, count), outputs: 1, wires: [[`${id}-dec`]] },
      { id: `${id}-dec`, type: "decode", z: "tab", protofile: "pf", protoType: TYPE, ...config, wires: [[`${id}-sum`]] },
      { id: `${id}-sum`, type: "function", z: "tab", func: "msg.payload = 'decoded'; return msg;", outputs: 1, wires: [["out"]] },
    ];
    await nr.deploy([
      { id: "tab", type: "tab", label: "hostile" },
      { id: "pf", type: "protobuf-file", protopath: PROTO, watchFile: false },
      ...Object.values(cases).flatMap((c, index) => [
        ...chain(`many${index}`, c, c.many ?? MANY),
        ...chain(`small${index}`, c, c.small ?? SMALL),
        ...chain(`off${index}`, { ...c, config: { ...c.config, dropHostile: false } }, c.many ?? MANY),
      ]),
      // The sender has a newer schema. protobuf.js skips field 10000, so this costs no memory.
      ...chain("unknown", { unit: "82f10400", config: { outputFormat: "protojson" } }, MANY),
      { id: "errors", type: "catch", z: "tab", scope: null, uncaught: false, wires: [["out"]] },
      { id: "out", type: "debug", z: "tab", active: true, tosidebar: true, complete: "$string(error ? error.message : payload)", targetType: "jsonata", wires: [] },
    ]);
  });
  after(async () => {
    await nr?.stop();
  });

  const run = async (id) => {
    const start = nr.mark();
    await nr.inject(`${id}-in`);
    return (await nr.waitFor("debug", (d) => d.id === "out", { after: start })).data.msg;
  };
  test("fields that are not in the schema do not count", async () => {
    assert.equal(await run("unknown"), "decoded");
  });
  Object.keys(cases).forEach((name, index) => {
    test(`${name}: dropped above the limit, decoded below it, decoded with the option off`, async () => {
      const start = nr.mark();
      assert.match(await run(`many${index}`), DROPPED);
      const status = nr.history(start).filter((r) => r.kind === "status" && r.id === `many${index}-dec`).map((r) => r.data.text);
      assert.deepEqual(status, ["Buffer dropped"]);
      assert.equal(await run(`small${index}`), "decoded");
      assert.equal(await run(`off${index}`), "decoded");
    });
  });
});
