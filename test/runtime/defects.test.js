"use strict";

// Defects of the encode and decode nodes, in one real Node-RED process (see helpers/table.js for
// the case fields). `schema` is the key of SCHEMAS.
const { defineTable } = require("../helpers/table.js");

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
  builtin: 'syntax = "proto3";\nmessage Child { bytes b = 1; }\nmessage M { Child toString = 1; repeated Child valueOf = 2; }',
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

// After a partial frame in delimited mode, the status stays "Message incomplete". One warning for all frames.
const INCOMPLETE = "Received message contains empty fields. Incomplete message will be forwarded.";
const frames = "040a026f6b" + "0312016e" + "0312016e" + "040a026f6b"; // ok, 2 partial (no name), ok
for (const output of ["messages", "array"]) {
  add({
    id: `partial-${output}`,
    node: "decode",
    config: { delimited: true, delimitedOutput: output },
    schema: "req",
    type: "Req",
    payload: { vt: "bin", v: JSON.stringify([...Buffer.from(frames, "hex")]) },
    out: output === "array" ? ['[{"name":"ok"},{"note":"n"},{"note":"n"},{"name":"ok"}]'] : ['{"name":"ok"}', '{"note":"n"}', '{"note":"n"}', '{"name":"ok"}'],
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

// A field can have the name of a JavaScript built-in. If it is not in the message, it is not in the output.
add({ id: "builtin-name-absent", node: "decode", config: { bytesType: "Base64Url" }, schema: "builtin", type: "M", payload: { vt: "bin", v: "[]" }, out: ["{}"], status: { fill: "green", text: "Processed" } });
add({ id: "builtin-name-set", node: "decode", config: { bytesType: "Base64Url" }, schema: "builtin", type: "M", payload: { vt: "bin", v: "[10,3,10,1,255,18,3,10,1,255]" }, out: ['{"toString":{"b":"_w"},"valueOf":[{"b":"_w"}]}'], status: { fill: "green", text: "Processed" } });

defineTable("encode and decode defects", {
  configs: Object.entries(SCHEMAS).map(([key, source]) => ({ id: `pf-${key}`, type: "protobuf-file", sourceType: "inline", protocontent: source, watchFile: false })),
  cases,
  pf: (c) => `pf-${c.schema}`,
});
