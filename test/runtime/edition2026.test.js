"use strict";

// Real Node-RED runtime test for Edition 2026, delimited decode, and the missing required field
// rules. Run with: npm run test:runtime
//
// Golden bytes: made by protoc 37.0 from text-format input, for example
//   protoc -I test/assets --encode=examples.edition2026.Edition2026Type edition2026.proto \
//     <<< 'name: "beta" count: 0 level: LOW detail { id: "d2" }' | xxd -p
// test/assets/edition2026.binpb (used by a later step) is made with
//   protoc -I test/assets --include_imports --descriptor_set_out=test/assets/edition2026.binpb \
//     edition2026.proto
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { startNodeRed } = require("../helpers/node-red.js");
const { GOLDEN } = require("../helpers/edition2026-golden.js");

const FILE = path.join(__dirname, "..", "assets", "edition2026.proto");
const ED_TYPE = "examples.edition2026.Edition2026Type";

// A body whose nested Detail has no id (LEGACY_REQUIRED): name "beta", level LOW, detail { note: "x" }.
const NO_ID_BODY = "0a046265746120012a03120178";

const bytes = (hex) => [...Buffer.from(hex, "hex")];
const frame = (hex) => (hex.length / 2).toString(16).padStart(2, "0") + hex;

// A frame is a one-byte length (all bodies here are shorter than 128 bytes) and the body.
function splitFrames(hex) {
  const buffer = Buffer.from(hex, "hex");
  const frames = [];
  for (let at = 0; at < buffer.length; ) {
    const length = buffer[at];
    assert.ok(length < 0x80);
    frames.push({
      length,
      body: buffer.subarray(at + 1, at + 1 + length).toString("hex"),
    });
    at += 1 + length;
  }
  return frames;
}

const injectBin = (id, hex, wires) => ({
  id,
  type: "inject",
  props: [{ p: "payload", v: JSON.stringify(bytes(hex)), vt: "bin" }],
  wires: [[wires]],
});
const debugNode = (id, complete = "payload") => ({
  id,
  type: "debug",
  complete,
  targetType: "msg",
  tosidebar: true,
  wires: [],
});

describe("edition 2026 round trip", () => {
  let nr;
  before(async () => {
    nr = await startNodeRed();
    await nr.deploy([
      { id: "pf", type: "protobuf-file", protopath: FILE, watchFile: false, keepCase: false },
      {
        id: "in",
        type: "inject",
        props: [{ p: "payload", v: JSON.stringify(GOLDEN.map((g) => g.input)), vt: "json" }],
        wires: [["enc"]],
      },
      {
        id: "enc",
        type: "encode",
        protofile: "pf",
        protoType: ED_TYPE,
        delimited: true,
        wires: [["enc-out", "dec"]],
      },
      {
        id: "dec",
        type: "decode",
        protofile: "pf",
        protoType: ED_TYPE,
        delimited: true,
        wires: [["dec-out"]],
      },
      debugNode("enc-out"),
      debugNode("dec-out"),
    ]);
  });
  after(async () => {
    await nr.stop();
  });

  it("writes the protoc bytes, and decodes them back", async () => {
    const start = nr.mark();
    await nr.inject("in");
    const encoded = await nr.waitFor("debug", (d) => d.id === "enc-out", { after: start });
    // The length prefix is checked on its own, then each body against protoc.
    const frames = splitFrames(encoded.data.msg);
    assert.deepEqual(
      frames.map((f) => f.length),
      GOLDEN.map((g) => g.hex.length / 2),
    );
    assert.deepEqual(
      frames.map((f) => f.body),
      GOLDEN.map((g) => g.hex),
    );
    // The last decoded message is the third one; the messages arrive in order.
    await nr.waitFor("debug", (d) => d.id === "dec-out" && d.msg.tags?.[0] === "only", { after: start });
    const out = nr
      .history(start)
      .filter((r) => r.kind === "debug" && r.id === "dec-out")
      .map((r) => r.data.msg);
    assert.deepEqual(
      out,
      GOLDEN.map((g) => g.object),
    );
  });
});

// Missing required fields. Every case has its own decode node, a Catch node for it, and a
// barrier: after the case input, a valid input goes through the same node. When the valid output
// arrives, anything the case input would have sent has arrived too (messages keep their order).
const EDITION_ONLY = {}; // the schema file test/assets/edition2026.proto
const P2 = 'syntax = "proto2";\n';
const SCHEMAS = {
  flat: P2 + "message Flat { required string name = 1; optional int32 n = 2; }",
  empty: P2 + "message Empty {}",
  outer: P2 + "message Outer { optional string t = 1; optional Inner n = 2; }\nmessage Inner { required string id = 1; }",
  rec: P2 + "message Rec { required string name = 1; optional Rec child = 2; }",
  mutual: P2 + "message A { required string a = 1; optional B b = 2; }\nmessage B { required string x = 1; optional A a = 2; }",
  unused:
    'syntax = "proto3";\nimport "google/protobuf/timestamp.proto";\nmessage Used { int32 a = 1; }\nmessage Unused { google.protobuf.Timestamp t = 1; }',
  rep: P2 + "message Rep { repeated Inner items = 1; }\nmessage Inner { required string id = 1; }",
  map: P2 + "message Mp { map<string, Inner> m = 1; }\nmessage Inner { required string id = 1; }",
};
// Valid inputs for the barrier.
const OK_FLAT = "0a0161"; // name "a"

const MISSING = /missing required 'id'/;
const cases = [
  // (a) three frames, nested field missing in the middle one: one error, nothing sent.
  ...["messages", "array"].map((output) => ({
    id: `a-${output}`,
    title: `delimited, nested field missing in the middle frame, output ${output}`,
    schema: EDITION_ONLY,
    type: ED_TYPE,
    delimited: true,
    output,
    bad: frame(GOLDEN[0].hex) + frame(NO_ID_BODY) + frame(GOLDEN[2].hex),
    ok: frame(GOLDEN[0].hex),
    okObjects: output === "array" ? [[GOLDEN[0].object]] : [GOLDEN[0].object],
    error: MISSING,
  })),
  // (b) not delimited: used to send the inner message as if it were the outer one.
  {
    id: "b",
    title: "not delimited, nested field missing",
    schema: EDITION_ONLY,
    type: ED_TYPE,
    bad: NO_ID_BODY,
    ok: GOLDEN[0].hex,
    okObjects: [GOLDEN[0].object],
    error: MISSING,
  },
  {
    id: "b-inline",
    title: "inline schema, nested field missing",
    schema: { inline: SCHEMAS.outer },
    type: "Outer",
    bad: "0a0161" + "1200", // t "a", n {} without id
    ok: "0a016112030a0162",
    okObjects: [{ t: "a", n: { id: "b" } }],
    error: MISSING,
  },
  // (d) truncated last frame, and a frame with a length but no body.
  {
    id: "d-truncated",
    title: "delimited, truncated last frame",
    schema: EDITION_ONLY,
    type: ED_TYPE,
    delimited: true,
    bad: frame(GOLDEN[0].hex) + frame(GOLDEN[1].hex).slice(0, -6),
    ok: frame(GOLDEN[0].hex),
    okObjects: [GOLDEN[0].object],
    error: /./,
  },
  {
    id: "d-empty-type",
    title: "delimited, length prefix without a body for an empty message type",
    schema: { inline: SCHEMAS.empty },
    type: "Empty",
    delimited: true,
    bad: "01",
    ok: "00",
    okObjects: [{}],
    error: /./,
  },
  // (e) recursive types: protobuf.js does not say which level lacks the field.
  {
    id: "e-child",
    title: "recursive type, child missing the field",
    schema: { inline: SCHEMAS.rec },
    type: "Rec",
    bad: "0a0161" + "1200",
    ok: "0a0161",
    okObjects: [{ name: "a" }],
    error: /missing required 'name'/,
  },
  {
    id: "e-root",
    title: "recursive type, root missing the field",
    schema: { inline: SCHEMAS.rec },
    type: "Rec",
    bad: "12030a0162",
    ok: "0a0161",
    okObjects: [{ name: "a" }],
    error: /missing required 'name'/,
  },
  {
    id: "e-mutual",
    title: "mutually recursive types, root missing the field",
    schema: { inline: SCHEMAS.mutual },
    type: "A",
    bad: "12030a0162",
    ok: "0a0161",
    okObjects: [{ a: "a" }],
    error: /missing required 'a'/,
  },
  {
    id: "e-mutual-no-b",
    title: "mutually recursive types, root missing the field and no b on the wire",
    schema: { inline: SCHEMAS.mutual },
    type: "A",
    bad: "",
    ok: "0a0161",
    okObjects: [{ a: "a" }],
    error: /missing required 'a'/,
  },
  // Nested through a repeated field and a map.
  {
    id: "rep",
    title: "repeated nested field missing",
    schema: { inline: SCHEMAS.rep },
    type: "Rep",
    bad: "0a03" + "0a0161" + "0a00",
    ok: "0a030a0161",
    okObjects: [{ items: [{ id: "a" }] }],
    error: MISSING,
  },
  {
    id: "map",
    title: "map value missing the field",
    schema: { inline: SCHEMAS.map },
    type: "Mp",
    bad: "0a05" + "0a0161" + "1200",
    ok: "0a080a016112030a0162",
    okObjects: [{ m: { a: { id: "b" } } }],
    error: MISSING,
  },
];

describe("missing required fields", () => {
  let nr;
  const flows = [
    { id: "pf-file", type: "protobuf-file", protopath: FILE, watchFile: false, keepCase: false },
  ];
  const fixture = (c) => {
    const pf = c.schema.inline ? `pf-${c.id}` : "pf-file";
    if (c.schema.inline) {
      flows.push({ id: pf, type: "protobuf-file", sourceType: "inline", protocontent: c.schema.inline, watchFile: false });
    }
    flows.push(
      injectBin(`${c.id}-in`, c.bad, c.id),
      injectBin(`${c.id}-ok`, c.ok, c.id),
      {
        id: c.id,
        type: "decode",
        protofile: pf,
        protoType: c.type,
        delimited: c.delimited === true,
        delimitedOutput: c.output || "messages",
        wires: [[`${c.id}-out`]],
      },
      { id: `${c.id}-catch`, type: "catch", scope: [c.id], wires: [[`${c.id}-err`]] },
      debugNode(`${c.id}-out`),
      debugNode(`${c.id}-err`, "error.message"),
    );
  };

  before(async () => {
    cases.forEach(fixture);
    // (c) flat top-level miss: the partial message is still sent.
    fixture({ id: "c", schema: { inline: SCHEMAS.flat }, type: "Flat", bad: "1005", ok: OK_FLAT });
    // An inline schema with a type that cannot be resolved still loads, if the flow does not use it.
    fixture({ id: "unused", schema: { inline: SCHEMAS.unused }, type: "Used", bad: "0801", ok: "0801" });
    nr = await startNodeRed();
    await nr.deploy(flows);
  });
  after(async () => {
    await nr.stop();
  });

  it("an inline schema with an unused unresolvable type still decodes", async () => {
    const start = nr.mark();
    await nr.inject("unused-in");
    const out = await nr.waitFor("debug", (d) => d.id === "unused-out", { after: start });
    assert.deepEqual(out.data.msg, { a: 1 });
  });

  for (const c of cases) {
    it(c.title, async () => {
      const start = nr.mark();
      await nr.inject(`${c.id}-in`);
      const first = await nr.waitFor("debug", (d) => d.id === `${c.id}-err` || d.id === `${c.id}-out`, { after: start });
      assert.equal(first.id, `${c.id}-err`, `expected an error, but the node sent ${JSON.stringify(first.data.msg)}`);
      assert.match(first.data.msg, c.error);
      await nr.inject(`${c.id}-ok`);
      await nr.waitFor("debug", (d) => d.id === `${c.id}-out`, { after: start });
      const seen = nr
        .history(start)
        .filter((r) => r.kind === "debug" && r.id.startsWith(`${c.id}-`) && r.id !== `${c.id}-in`);
      // One error, then only the output of the valid input.
      assert.deepEqual(
        seen.map((r) => r.id),
        [`${c.id}-err`, ...c.okObjects.map(() => `${c.id}-out`)],
      );
      assert.deepEqual(
        seen.slice(1).map((r) => r.data.msg),
        c.okObjects,
      );
    });
  }

  it("a flat top-level missing field still sends the partial message", async () => {
    const start = nr.mark();
    await nr.inject("c-in");
    const out = await nr.waitFor("debug", (d) => d.id === "c-out", { after: start });
    assert.deepEqual(out.data.msg, { n: 5 });
    await nr.waitFor("status", (d, r) => r.id === "c" && d.text === "Message incomplete", { after: start });
    assert.deepEqual(
      nr.history(start).filter((r) => r.kind === "debug" && r.id === "c-err"),
      [],
    );
  });
});
