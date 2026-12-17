"use strict";

// Defects of the encode and decode nodes, in one real Node-RED process. Each case has its own node,
// a Catch and a Complete node for it. The Complete node fires when the node calls done() without an
// error, and the Catch node when it calls done(error): after one of them, everything that the node
// did for the input (sends, warnings, status) has been recorded.
// Case fields: node ("encode" or "decode"), config (node settings), schema (key of SCHEMAS), type,
// payload ({ vt, v }, none for an undefined payload), func (function node code before the node, optional), protobufType (msg.protobufType, optional), and
// the expectation: out (output payloads: hex of a Buffer, else the object), caught and warned (texts,
// string or RegExp), status (last status text, and fill). Lists default to empty.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { startNodeRed } = require("../helpers/node-red.js");

const P2 = 'syntax = "proto2";\n';
const SCHEMAS = {
  bytes:
    'syntax = "proto3";\nmessage Inner { bytes d = 1; }\n' +
    "message Blob { bytes data = 1; repeated bytes list = 2; map<string, bytes> m = 3; Inner s = 4; repeated Inner subs = 5; }",
  deep:
    P2 +
    "message Item { required string id = 1; }\n" +
    "message Deep { required string a = 1; optional Item item = 2; repeated Item items = 3; map<string, Item> by = 4; }\n" +
    "message Rec { required string name = 1; optional Rec child = 2; }",
  values:
    P2 +
    "enum Color { RED = 0; BLUE = 1; }\n" +
    "message Values { required int64 big = 1; required bytes b = 2; required Color c = 3; required double d = 4; required float f = 5;" +
    " oneof pick { string s = 6; int32 i = 7; } }",
  edition:
    'edition = "2023";\nmessage Ed { string a = 1 [features.field_presence = LEGACY_REQUIRED]; string b = 2; }',
  color: 'syntax = "proto3";\nenum Color { RED = 0; BLUE = 1; }\nmessage Painted { Color color = 1; repeated int32 numbers = 2; }',
  req: P2 + "message Req { required string name = 1; optional string note = 2; }",
  plain: 'syntax = "proto3";\nmessage Plain { string text = 1; int32 n = 2; }',
};

const cases = [];
const add = (c) => cases.push(c);

// An empty type counts as absent.
for (const node of ["encode", "decode"]) {
  add({
    id: `type-${node}-config-empty`,
    node,
    schema: "plain",
    type: "",
    payload: node === "encode" ? { vt: "json", v: '{"text":"x"}' } : { vt: "bin", v: "[10,1,120]" },
    caught: ["Error: No protobuf type supplied!"],
    status: { fill: "red", text: "Protobuf type missing" },
  });
  add({
    id: `type-${node}-msg-empty`,
    node,
    schema: "plain",
    type: "",
    protobufType: "",
    payload: node === "encode" ? { vt: "json", v: '{"text":"x"}' } : { vt: "bin", v: "[10,1,120]" },
    caught: ["Error: No protobuf type supplied!"],
    status: { fill: "red", text: "Protobuf type missing" },
  });
}
// An empty msg.protobufType still falls back to the configured type.
add({
  id: "type-encode-msg-empty-fallback",
  node: "encode",
  schema: "plain",
  type: "Plain",
  protobufType: "",
  payload: { vt: "json", v: '{"text":"x"}' },
  out: ["0a0178"],
  status: { fill: "green", text: "Processed" },
});

// A payload that is not a Buffer. The delimited path must report it like the plain path does.
// A plain array of bytes decodes today, and keeps working.
for (const [name, payload] of Object.entries({
  string: { vt: "str", v: "abc" },
  undefined: undefined,
  number: { vt: "num", v: "5" },
})) {
  for (const delimited of [false, true]) {
    add({
      id: `payload-${name}-${delimited ? "delimited" : "plain"}`,
      node: "decode",
      config: { delimited },
      schema: "plain",
      type: "Plain",
      payload,
      caught: ["Error: Wire format is invalid: illegal buffer"],
      status: { fill: "red", text: "Wire format invalid" },
    });
  }
}
for (const delimited of [false, true]) {
  add({
    id: `payload-array-${delimited ? "delimited" : "plain"}`,
    node: "decode",
    config: { delimited },
    schema: "plain",
    type: "Plain",
    payload: { vt: "json", v: delimited ? "[3,10,1,120]" : "[10,1,120]" },
    out: ['{"text":"x"}'],
    status: { fill: "green", text: "Processed" },
  });
}

// After a partial frame in delimited mode, the status stays "Message incomplete".
const INCOMPLETE = "Received message contains empty fields. Incomplete message will be forwarded.";
const frames = "040a026f6b" + "0312016e" + "040a026f6b"; // ok, partial (no name), ok
for (const output of ["messages", "array"]) {
  add({
    id: `partial-${output}`,
    node: "decode",
    config: { delimited: true, delimitedOutput: output },
    schema: "req",
    type: "Req",
    payload: { vt: "bin", v: JSON.stringify([...Buffer.from(frames, "hex")]) },
    out: output === "array" ? ['[{"name":"ok"},{"note":"n"},{"name":"ok"}]'] : ['{"name":"ok"}', '{"note":"n"}', '{"name":"ok"}'],
    warned: [INCOMPLETE],
    status: { fill: "yellow", text: "Message incomplete" },
  });
}

// Strict encode gives the verify reason, in the same format as Convert plain object.
const NOT_VALID = "Message is not valid under selected message type.";
const strictCases = [
  ["enum", "color", { vt: "json", v: '{"color":"GREEN"}' }, `${NOT_VALID} color: enum value expected`],
  ["not-object", "color", { vt: "str", v: "text" }, `${NOT_VALID} object expected`],
  ["required", "req", { vt: "json", v: '{"note":"n"}' }, `${NOT_VALID} name: string expected`],
];
for (const [name, schema, payload, text] of strictCases) {
  const type = schema === "req" ? "Req" : "Painted";
  add({ id: `reason-warn-${name}`, node: "encode", schema, type, payload, warned: [text], status: { fill: "yellow", text: "Message invalid" } });
  add({ id: `reason-error-${name}`, node: "encode", config: { validationFailure: "error" }, schema, type, payload, caught: [`Error: ${text}`], status: { fill: "red", text: "Message invalid" } });
}
add({
  id: "reason-delimited-index",
  node: "encode",
  config: { delimited: true, validationFailure: "error" },
  schema: "color",
  type: "Painted",
  payload: { vt: "json", v: '[{"numbers":[1]},{"color":"BAD"}]' },
  caught: [`Error: Message at index 1 is not valid under selected message type. color: enum value expected`],
  status: { fill: "red", text: "Message invalid" },
});

// Convert plain object reports a missing required field, and accepts valid messages.
const FROM_OBJECT = { inputConversion: "fromObject", validationFailure: "error" };
const missing = (name, schema, type, json, reason) =>
  add({ id: `required-${name}`, node: "encode", config: FROM_OBJECT, schema, type, payload: { vt: "json", v: json }, caught: [new RegExp(`^Error: ${NOT_VALID.replaceAll(".", "\\.")} .*${reason}`)], status: { fill: "red", text: "Message invalid" } });
missing("top-level", "deep", "Deep", '{"item":{"id":"x"}}', "a: string expected");
missing("nested", "deep", "Deep", '{"a":"x","item":{}}', "id: string expected");
missing("repeated", "deep", "Deep", '{"a":"x","items":[{"id":"1"},{}]}', "id: string expected");
missing("map", "deep", "Deep", '{"a":"x","by":{"k":{}}}', "id: string expected");
missing("recursive-child", "deep", "Rec", '{"name":"a","child":{}}', "name: string expected");
missing("recursive-root", "deep", "Rec", '{"child":{"name":"b"}}', "name: string expected");
missing("edition-legacy-required", "edition", "Ed", '{"b":"x"}', "a: string expected");
const ok = (name, schema, type, json, out) =>
  add({ id: `required-valid-${name}`, node: "encode", config: FROM_OBJECT, schema, type, payload: { vt: "json", v: json }, out: [out], status: { fill: "green", text: "Processed" } });
ok("all-levels", "deep", "Deep", '{"a":"x","item":{"id":"1"},"items":[{"id":"2"}],"by":{"k":{"id":"3"}}}', /^[0-9a-f]+$/);
ok("long-bytes-enum", "values", "Values", '{"big":"9007199254740993","b":"AQID","c":"BLUE","d":"NaN","f":"Infinity","s":"x"}', /^[0-9a-f]+$/);
ok("oneof-int", "values", "Values", '{"big":1,"b":"AQ==","c":0,"d":"-Infinity","f":1.5,"i":7}', /^[0-9a-f]+$/);
ok("edition", "edition", "Ed", '{"a":"x"}', "0a0178");

// In strict mode, a bytes string that is not base64 is an invalid payload, wherever the
// field is. The padding may be missing, both alphabets are accepted, and ASCII whitespace is
// ignored: these keep the bytes they give today, with either Bytes option.
const BAD = [
  ["bad-chars", '{"data":"!!!"}', "data"],
  ["one-char", '{"data":"A"}', "data"],
  ["five-chars", '{"data":"AQIDB"}', "data"],
  ["padding-inside", '{"data":"AQ=ID"}', "data"],
  ["three-pads", '{"data":"AQ==="}', "data"],
  ["only-padding", '{"data":"=="}', "data"],
  ["repeated", '{"list":["AQID","!!!"]}', "list\\[1\\]"],
  ["map", '{"m":{"k":"AQID","j":"!!!"}}', "m\\[j\\]"],
  ["nested", '{"s":{"d":"!!!"}}', "s\\.d"],
  ["nested-repeated", '{"subs":[{"d":"AQID"},{"d":"!!!"}]}', "subs\\[1\\]\\.d"],
];
const GOOD = [
  ["padded", '{"data":"AQI="}', "0a020102"],
  ["unpadded", '{"data":"AQI"}', "0a020102"],
  ["url-alphabet", '{"data":"A-_B"}', "0a0303efc1"],
  ["standard-alphabet", '{"data":"A+/B"}', "0a0303efc1"],
  ["newline", '{"data":"AQ\\nID"}', "0a03010203"],
  ["tab-and-space", '{"data":"AQ\\t I="}', "0a020102"],
  ["repeated", '{"list":["AQI","A-_B"]}', "120201021203" + "03efc1"],
  ["map-and-nested", '{"s":{"d":"AQI"}}', "22040a020102"],
];
for (const inputBytesType of ["String", "Base64Url"]) {
  const strict = { inputBytesType, validationFailure: "error" };
  for (const [name, json, field] of BAD) {
    add({ id: `base64-${inputBytesType}-bad-${name}`, node: "encode", config: strict, schema: "bytes", type: "Blob", payload: { vt: "json", v: json }, caught: [new RegExp(`^Error: ${NOT_VALID.replaceAll(".", "\\.")} ${field}: invalid base64`)], status: { fill: "red", text: "Message invalid" } });
  }
  for (const [name, json, out] of GOOD) {
    add({ id: `base64-${inputBytesType}-good-${name}`, node: "encode", config: strict, schema: "bytes", type: "Blob", payload: { vt: "json", v: json }, out: [out], status: { fill: "green", text: "Processed" } });
  }
}
// protobuf.js ignores an inherited property, so it cannot make a payload invalid.
add({ id: "base64-inherited", node: "encode", schema: "bytes", type: "Blob", payload: { vt: "json", v: "{}" }, func: 'msg.payload = { s: Object.create({ d: "!!!" }), list: ["AQI"] }; return msg;', out: ["120201022200"], status: { fill: "green", text: "Processed" } });
// Convert plain object already rejects invalid base64 (and whitespace); it must still do so.
add({ id: "base64-fromobject-bad", node: "encode", config: { ...FROM_OBJECT, inputBytesType: "Base64Url" }, schema: "bytes", type: "Blob", payload: { vt: "json", v: '{"data":"!!!"}' }, caught: [/^Error: Message is not valid under selected message type\. .*invalid encoding/], status: { fill: "red", text: "Message invalid" } });
add({ id: "base64-fromobject-good", node: "encode", config: { ...FROM_OBJECT, inputBytesType: "Base64Url" }, schema: "bytes", type: "Blob", payload: { vt: "json", v: '{"data":"A-_B"}' }, out: ["0a0303efc1"], status: { fill: "green", text: "Processed" } });

function matches(actual, wanted = []) {
  assert.equal(actual.length, wanted.length, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
  wanted.forEach((w, i) => (w instanceof RegExp ? assert.match(actual[i], w) : assert.equal(actual[i], w)));
}

describe("encode and decode defects", () => {
  let nr;
  before(async () => {
    const flows = [];
    for (const [key, source] of Object.entries(SCHEMAS)) {
      flows.push({ id: `pf-${key}`, type: "protobuf-file", sourceType: "inline", protocontent: source, watchFile: false });
    }
    for (const c of cases) {
      const props = [{ p: "protobufType", v: c.protobufType ?? "", vt: "str" }];
      if (c.protobufType === undefined) props.shift();
      if (c.payload) props.unshift({ p: "payload", v: c.payload.v, vt: c.payload.vt });
      flows.push(
        { id: `${c.id}-in`, type: "inject", z: "tab", props, wires: [[c.func ? `${c.id}-func` : c.id]] },
        ...(c.func ? [{ id: `${c.id}-func`, type: "function", z: "tab", func: c.func, outputs: 1, wires: [[c.id]] }] : []),
        { id: c.id, type: c.node, z: "tab", protofile: `pf-${c.schema}`, protoType: c.type, ...c.config, wires: [[`${c.id}-out`]] },
        { id: `${c.id}-catch`, type: "catch", z: "tab", scope: [c.id], wires: [[`${c.id}-err`]] },
        { id: `${c.id}-complete`, type: "complete", z: "tab", scope: [c.id], wires: [[`${c.id}-done`]] },
        { id: `${c.id}-out`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
        { id: `${c.id}-err`, type: "debug", z: "tab", complete: "error.message", targetType: "msg", tosidebar: true, wires: [] },
        { id: `${c.id}-done`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
      );
    }
    nr = await startNodeRed();
    await nr.deploy([{ id: "tab", type: "tab", label: "defects" }, ...flows]);
  });
  after(async () => {
    await nr.stop();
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
