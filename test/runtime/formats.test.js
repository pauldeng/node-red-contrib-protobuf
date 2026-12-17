"use strict";

// ProtoJSON and Text Format on the encode and decode nodes, in one real Node-RED process. Each case
// has its own node, a Catch node and a Complete node, as in defects.test.js. Case fields: node, config
// (node settings), type, payload ({ vt, v }), out (output payloads: hex of a Buffer, a string, else
// the object as JSON text), caught and warned (texts, string or RegExp), status ({ fill, text }).
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const protobuf = require("protobufjs");
const { startNodeRed } = require("../helpers/node-red.js");

// A file, because the imports of Timestamp and Any need a real path.
const PROTO =
  'syntax = "proto2";\nimport "google/protobuf/timestamp.proto";\nimport "google/protobuf/any.proto";\n' +
  'enum C { A = 0; B = 1 [(pb.enumvalue.json).string = "beta"]; }\n' +
  "message M { required string n = 1; optional int64 big = 2; optional bytes b = 3; optional C c = 4;" +
  " optional google.protobuf.Timestamp t = 5; optional google.protobuf.Any a = 6; optional M child = 7; repeated string tags = 8; }\n";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-protobuf-formats-"));
const protoPath = path.join(dir, "m.proto");
fs.writeFileSync(protoPath, PROTO);

// The expected bytes come from protobuf.js directly, not from the nodes.
const M = new protobuf.Root().loadSync(protoPath).lookupType("M");
const hex = (buffer) => Buffer.from(buffer).toString("hex");
const encoded = (object) => M.encode(M.fromObject(object)).finish();
const FULL = {
  n: "x",
  big: "9007199254740993",
  b: "AQID",
  c: "B",
  t: { seconds: 1577934245 },
  a: { type_url: "type.googleapis.com/M", value: encoded({ n: "y" }) },
  child: { n: "z" },
  tags: ["p", "q"],
};
const HEX = hex(encoded(FULL));
const frame = (object) => hex(M.encodeDelimited(M.fromObject(object)).finish());
const FRAMES = frame({ n: "a" }) + frame({ n: "b", c: "B" });
const bin = (hexText) => ({ vt: "bin", v: JSON.stringify([...Buffer.from(hexText, "hex")]) });

const PROTOJSON = {
  n: "x",
  big: "9007199254740993",
  b: "AQID",
  c: "beta",
  t: "2020-01-02T03:04:05Z",
  a: { "@type": "type.googleapis.com/M", n: "y" },
  child: { n: "z" },
  tags: ["p", "q"],
};
const TEXT =
  'n: "x"\nbig: 9007199254740993\nb: "\\001\\002\\003"\nc: B\nt {\n  seconds: 1577934245\n}\n' +
  'a {\n  type_url: "type.googleapis.com/M"\n  value: "\\n\\001y"\n}\nchild {\n  n: "z"\n}\ntags: "p"\ntags: "q"';
const TEXT_INPUT = TEXT.replace(/a \{[^}]*\}/, 'a { [type.googleapis.com/M] { n: "y" } }');

const OK = { fill: "green", text: "Processed" };
const INVALID = { fill: "yellow", text: "Message invalid" };
const RAISED = { fill: "red", text: "Message invalid" };
const NOT_VALID = "Message is not valid under selected message type.";
const cases = [];
const add = (c) => cases.push({ type: "M", ...c });

// Decode: the schema does not have the type that the Any message names.
for (const delimited of [false, true]) {
  const object = { n: "x", a: { type_url: "type.googleapis.com/Absent" } };
  add({ id: `decode-any-absent-type-${delimited}`, node: "decode", config: { outputFormat: "protojson", delimited }, payload: bin(delimited ? frame(object) : hex(encoded(object))), caught: ["Error: ProtoJSON output failed: no such type: Absent"], status: { fill: "red", text: "Output format failed" } });
}

// Text after the base64 padding is not valid. protobuf.js would fill the rest with old memory.
for (const inputConversion of ["protojson", "fromObject"]) {
  add({ id: `encode-after-padding-${inputConversion}`, node: "encode", config: { inputConversion }, payload: { vt: "json", v: '{"n":"x","b":"AA==junk"}' }, warned: ["Message is not valid under selected message type. invalid encoding"], status: { fill: "yellow", text: "Message invalid" } });
}

// Encode: each input gives the bytes that protobuf.js gives.
const json = (value) => ({ vt: "json", v: JSON.stringify(value) });
const str = (value) => ({ vt: "str", v: value });
add({ id: "encode-protojson-object", node: "encode", config: { inputConversion: "protojson" }, payload: json(PROTOJSON), out: [HEX], status: OK });
add({ id: "encode-protojson-text", node: "encode", config: { inputConversion: "protojson" }, payload: str(JSON.stringify(PROTOJSON)), out: [HEX], status: OK });
add({ id: "encode-protojson-field-names", node: "encode", config: { inputConversion: "protojson" }, payload: json({ n: "x", child: { n: "z" } }), out: [hex(encoded({ n: "x", child: { n: "z" } }))], status: OK });
add({ id: "encode-textformat", node: "encode", config: { inputConversion: "textformat" }, payload: str(TEXT_INPUT), out: [HEX], status: OK });
add({ id: "encode-delimited-protojson", node: "encode", config: { inputConversion: "protojson", delimited: true }, payload: json([{ n: "a" }, { n: "b", c: "beta" }]), out: [FRAMES], status: OK });
add({ id: "encode-delimited-protojson-text", node: "encode", config: { inputConversion: "protojson", delimited: true }, payload: json(['{"n":"a"}', '{"n":"b","c":"beta"}']), out: [FRAMES], status: OK });
add({ id: "encode-delimited-textformat", node: "encode", config: { inputConversion: "textformat", delimited: true }, payload: json(['n: "a"', 'n: "b" c: B']), out: [FRAMES], status: OK });
// A number above 2^53 loses its low digits before protobuf.js sees it. The help text says so.
add({ id: "encode-protojson-big-number", node: "encode", config: { inputConversion: "protojson" }, payload: str('{"n":"x","big":9007199254740993}'), out: [hex(encoded({ n: "x", big: "9007199254740992" }))], status: OK });

// Encode: invalid payloads, with Warn and with Raise error.
const bad = (name, inputConversion, payload, reason, extra = {}) => {
  const text = `${extra.prefix || NOT_VALID} ${reason}`;
  add({ id: `bad-${name}-warn`, node: "encode", config: { inputConversion, ...extra.config }, payload, warned: [text], status: INVALID });
  add({ id: `bad-${name}-raise`, node: "encode", config: { inputConversion, validationFailure: "error", ...extra.config }, payload, caught: [`Error: ${text}`], status: RAISED });
};
bad("pj-unknown-field", "protojson", json({ n: "x", zz: 1 }), '.M: unknown field: "zz"');
bad("pj-base64", "protojson", json({ n: "x", b: "!!!" }), "invalid encoding");
bad("pj-required", "protojson", json({ big: "1" }), "n: string expected");
bad("pj-required-nested", "protojson", json({ n: "x", child: {} }), "child.n: string expected");
bad("pj-bad-json", "protojson", str("{bad"), "Expected property name or '}' in JSON at position 1 (line 1 column 2)");
bad("pj-number", "protojson", { vt: "num", v: "5" }, ".M: expected object: 5");
bad("pj-array", "protojson", json([1]), ".M: expected object: [1]");
bad("tf-unknown-field", "textformat", str('n: "x" zz: 1'), ".M: unknown field 'zz' (line 1)");
bad("tf-required", "textformat", str("big: 1"), ".M.n: missing required field");
bad("tf-required-nested", "textformat", str('n: "x" child { big: 1 }'), ".M.n: missing required field");
bad("tf-syntax", "textformat", str('n: "x'), "unterminated string (line 1)");
bad("tf-object", "textformat", json({ n: "x" }), "string expected");
bad("tf-number", "textformat", { vt: "num", v: "5" }, "string expected");
bad("delimited-index", "protojson", json([{ n: "a" }, { n: "b", zz: 1 }]), '.M: unknown field: "zz"', {
  config: { delimited: true },
  prefix: "Message at index 1 is not valid under selected message type.",
});

// Decode: the object format stays the default, and the other two formats are new.
const OBJECT = '{"n":"x","big":"9007199254740993","b":"AQID","c":"B","t":{"seconds":"1577934245"},"a":{"type_url":"type.googleapis.com/M","value":"CgF5"},"child":{"n":"z"},"tags":["p","q"]}';
for (const [name, config] of Object.entries({ absent: {}, object: { outputFormat: "object" }, unknown: { outputFormat: "xml" }, "other-options": { outputFormat: "protojsonx", longsType: "Number" } })) {
  add({ id: `decode-${name}`, node: "decode", config, payload: bin(HEX), out: [name === "other-options" ? OBJECT.replace('"9007199254740993"', "9007199254740992").replace('"1577934245"', "1577934245") : OBJECT], status: OK });
}
add({ id: "decode-protojson", node: "decode", config: { outputFormat: "protojson" }, payload: bin(HEX), out: [JSON.stringify(PROTOJSON)], status: OK });
add({ id: "decode-textformat", node: "decode", config: { outputFormat: "textformat" }, payload: bin(HEX), out: [TEXT], status: OK });
// The options of the object format do not change the other two formats.
add({ id: "decode-protojson-ignores-options", node: "decode", config: { outputFormat: "protojson", longsType: "Number", bytesType: "Buffer", enumsType: "Number", decodeDefaults: true }, payload: bin(HEX), out: [JSON.stringify(PROTOJSON)], status: OK });
for (const [format, items] of Object.entries({ protojson: [{ n: "a" }, { n: "b", c: "beta" }].map((o) => JSON.stringify(o)), textformat: ['n: "a"', 'n: "b"\nc: B'] })) {
  add({ id: `decode-delimited-${format}-messages`, node: "decode", config: { outputFormat: format, delimited: true }, payload: bin(FRAMES), out: items, status: OK });
  add({ id: `decode-delimited-${format}-array`, node: "decode", config: { outputFormat: format, delimited: true, delimitedOutput: "array" }, payload: bin(FRAMES), out: [JSON.stringify(format === "textformat" ? items : items.map((s) => JSON.parse(s)))], status: OK });
}

// Decode: a missing required field is an error for the new formats, nothing is sent, also not
// the earlier frames.
const MISSING = "Error: Required field is missing: missing required 'n'";
const NO_NAME = "1001"; // big = 1 without n
const NESTED = "0a01783a00"; // child without n
const FAILED = { fill: "red", text: "Required field missing" };
for (const outputFormat of ["protojson", "textformat"]) {
  add({ id: `missing-top-${outputFormat}`, node: "decode", config: { outputFormat }, payload: bin(NO_NAME), caught: [MISSING], status: FAILED });
  add({ id: `missing-nested-${outputFormat}`, node: "decode", config: { outputFormat }, payload: bin(NESTED), caught: [MISSING], status: FAILED });
  for (const delimitedOutput of ["messages", "array"]) {
    add({
      id: `missing-delimited-${outputFormat}-${delimitedOutput}`,
      node: "decode",
      config: { outputFormat, delimited: true, delimitedOutput },
      payload: bin(frame({ n: "a" }) + "02" + NO_NAME),
      caught: [MISSING],
      status: FAILED,
    });
  }
}
// The object format keeps its own text. M can contain itself, so the miss counts as nested.
add({ id: "missing-top-object", node: "decode", payload: bin(NO_NAME), caught: ["Error: Required field is missing in a nested or recursive message: missing required 'n'"], status: FAILED });

function matches(actual, wanted = []) {
  assert.equal(actual.length, wanted.length, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
  wanted.forEach((w, i) => (w instanceof RegExp ? assert.match(actual[i], w) : assert.equal(actual[i], w)));
}

describe("ProtoJSON and Text Format", () => {
  let nr;
  before(async () => {
    const flows = [{ id: "pf", type: "protobuf-file", protopath: protoPath, watchFile: false }];
    for (const c of cases) {
      flows.push(
        { id: `${c.id}-in`, type: "inject", z: "tab", props: [{ p: "payload", v: c.payload.v, vt: c.payload.vt }], wires: [[c.id]] },
        { id: c.id, type: c.node, z: "tab", protofile: "pf", protoType: c.type, ...c.config, wires: [[`${c.id}-out`]] },
        { id: `${c.id}-catch`, type: "catch", z: "tab", scope: [c.id], wires: [[`${c.id}-err`]] },
        { id: `${c.id}-complete`, type: "complete", z: "tab", scope: [c.id], wires: [[`${c.id}-done`]] },
        { id: `${c.id}-out`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
        { id: `${c.id}-err`, type: "debug", z: "tab", complete: "error.message", targetType: "msg", tosidebar: true, wires: [] },
        { id: `${c.id}-done`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
      );
    }
    nr = await startNodeRed();
    await nr.deploy([{ id: "tab", type: "tab", label: "formats" }, ...flows]);
  });
  after(async () => {
    await nr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const c of cases) {
    it(c.id, async () => {
      const start = nr.mark();
      await nr.inject(`${c.id}-in`);
      await nr.waitFor("debug", (d) => d.id === `${c.id}-done` || d.id === `${c.id}-err`, { after: start });
      const seen = nr.history(start);
      const debugs = (id) => seen.filter((r) => r.kind === "debug" && r.data.id === id).map((r) => r.data);
      matches(debugs(`${c.id}-out`).map((d) => (typeof d.msg === "string" ? d.msg : JSON.stringify(d.msg))), c.out);
      matches(debugs(`${c.id}-err`).map((d) => d.msg), c.caught);
      matches(debugs(c.id).filter((d) => d.level === 30).map((d) => d.msg), c.warned);
      const statuses = seen.filter((r) => r.kind === "status" && r.id === c.id).map((r) => r.data);
      assert.deepEqual(statuses.at(-1) && { fill: statuses.at(-1).fill, text: statuses.at(-1).text }, c.status);
    });
  }
});
