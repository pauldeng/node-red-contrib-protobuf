"use strict";

// Basic behavior of the encode and decode nodes with schema files on disk, in one real Node-RED
// process (see helpers/table.js for the case fields): missing or broken schemas, the message type
// lookup, the status stream, the output and input options, delimited mode, and round trips.
// Expected bytes come from protobuf.js directly, not from the nodes.
const path = require("node:path");
const protobuf = require("protobufjs");
const { defineTable } = require("../helpers/table.js");

const ASSETS = path.resolve(__dirname, "..", "assets");
const file = (name) => path.join(ASSETS, name);
const types = (name, type) => new protobuf.Root().loadSync(file(name)).lookupType(type);
const TestType = types("test.proto", "TestType");
const Options = types("options.proto", "OptionsType");
const Viessmann = types("issue3.proto", "Viessmann");

const hex = (buffer) => Buffer.from(buffer).toString("hex");
const encoded = (type, object) => hex(type.encode(type.fromObject(object)).finish());
const frame = (type, object) => hex(type.encodeDelimited(type.fromObject(object)).finish());
const bin = (hexText) => ({ vt: "bin", v: JSON.stringify([...Buffer.from(hexText, "hex")]) });
const json = (value) => ({ vt: "json", v: JSON.stringify(value) });
const OK = { fill: "green", text: "Processed" };
const NOT_VALID = "Message is not valid under selected message type.";

const configs = [
  { id: "pf-test", type: "protobuf-file", protopath: file("test.proto"), watchFile: false },
  { id: "pf-options", type: "protobuf-file", protopath: file("options.proto"), watchFile: false },
  { id: "pf-issue29", type: "protobuf-file", protopath: file("issue29.proto"), watchFile: false },
  { id: "pf-issue29-keep", type: "protobuf-file", protopath: file("issue29.proto"), watchFile: false, keepCase: true },
  { id: "pf-proto2", type: "protobuf-file", protopath: file("proto2.proto"), watchFile: false },
  { id: "pf-ed2023", type: "protobuf-file", protopath: file("edition2023.proto"), watchFile: false },
  { id: "pf-ed2024", type: "protobuf-file", protopath: file("edition2024.proto"), watchFile: false },
  { id: "pf-multi", type: "protobuf-file", protopath: `${file("test.proto")},${file("issue3.proto")}`, watchFile: false },
  { id: "pf-missing", type: "protobuf-file", protopath: file("missing.proto"), watchFile: false },
  { id: "pf-broken", type: "protobuf-file", sourceType: "inline", protocontent: "this is not a valid proto file" },
  { id: "pf-keep", type: "protobuf-file", sourceType: "inline", protocontent: 'syntax = "proto3"; message M { int32 my_field = 1; }', keepCase: true },
];

const cases = [];
const add = (c) => cases.push(c);

// A node without a schema, and with a schema that did not load.
for (const node of ["encode", "decode"]) {
  const payload = node === "encode" ? json({}) : bin("");
  add({ id: `no-schema-${node}`, node, type: "TestType", payload, caught: ["Error: No .proto file configured!"], status: { fill: "red", text: "Protofile missing" } });
  for (const schema of ["missing", "broken"]) {
    add({ id: `${schema}-schema-${node}`, node, schema, type: "TestType", payload, caught: [/^Error: No \.proto types loaded!/], status: { fill: "red", text: "Protofile not ready" } });
  }
  // The warning lists the types and does not dump the schema.
  add({
    id: `unknown-type-${node}`,
    node,
    schema: "test",
    type: "TestType",
    protobufType: "MissingType",
    payload,
    warned: [/^(?!.*"fields")Problem while looking up the message type "MissingType" in .*Available types: TestType\./s],
    status: { fill: "yellow", text: "Message type not found" },
  });
}

// msg.protobufType wins over the configured type.
add({ id: "msg-type-encode", node: "encode", schema: "test", type: "MissingType", protobufType: "TestType", payload: json({ test: "a" }), out: [encoded(TestType, { test: "a" })], status: OK });
add({ id: "msg-type-decode", node: "decode", schema: "test", type: "", protobufType: "TestType", payload: bin(encoded(TestType, { test: "a" })), out: ['{"test":"a"}'], status: OK });

// A steady stream sets the status once, and never "Ready".
const THREE = "return [[msg, RED.util.cloneMessage(msg), RED.util.cloneMessage(msg)]];";
add({ id: "status-encode", node: "encode", schema: "test", type: "TestType", payload: json({ test: "a" }), func: THREE, inputs: 3, out: Array(3).fill(encoded(TestType, { test: "a" })), status: OK, statuses: ["Processed"] });
add({ id: "status-decode", node: "decode", schema: "test", type: "TestType", payload: bin(encoded(TestType, { test: "a" })), func: THREE, inputs: 3, out: Array(3).fill('{"test":"a"}'), status: OK, statuses: ["Processed"] });

// Several files in one node, and keepCase on an inline schema.
add({ id: "multi-file-first", node: "encode", schema: "multi", type: "TestType", payload: json({ test: "a" }), out: [encoded(TestType, { test: "a" })], status: OK });
add({ id: "multi-file-second", node: "encode", schema: "multi", type: "Viessmann", payload: json({ ID: 2, Leistungist: 3 }), out: [encoded(Viessmann, { ID: 2, Leistungist: 3 })], status: OK });
add({ id: "inline-keep-case", node: "decode", schema: "keep", type: "M", payload: bin("0805"), out: ['{"my_field":5}'], status: OK });

// Decode output options. The input has the color GREEN, the long 42, the bytes 01 ff, and the oneof text.
const POPULATED = bin(encoded(Options, { color: 1, big: 42, data: Buffer.from([1, 255]), text: "hi" }));
const decodes = (id, config, payload, out) => add({ id: `decode-${id}`, node: "decode", schema: "options", type: "OptionsType", config, payload, out: [out], status: OK });
decodes("default", {}, POPULATED, '{"color":"GREEN","data":"Af8=","big":"42","text":"hi"}');
decodes("enums-number", { enumsType: "Number" }, POPULATED, '{"color":1,"data":"Af8=","big":"42","text":"hi"}');
decodes("longs-number", { longsType: "Number" }, POPULATED, '{"color":"GREEN","data":"Af8=","big":42,"text":"hi"}');
decodes("longs-long", { longsType: "Long" }, POPULATED, '{"color":"GREEN","data":"Af8=","big":{"low":42,"high":0,"unsigned":false},"text":"hi"}');
decodes("longs-bigint", { longsType: "BigInt" }, bin(encoded(Options, { big: "9007199254740993" })), '{"big":{"__enc__":true,"type":"bigint","data":"9007199254740993"}}');
decodes("bytes-array", { bytesType: "Array" }, POPULATED, '{"color":"GREEN","data":[1,255],"big":"42","text":"hi"}');
decodes("bytes-buffer", { bytesType: "Buffer" }, POPULATED, '{"color":"GREEN","data":{"type":"Buffer","data":[1,255],"__enc__":true,"length":2},"big":"42","text":"hi"}');
decodes("bytes-base64url", { bytesType: "Base64Url" }, bin(encoded(Options, { data: Buffer.from([251, 255]) })), '{"data":"-_8"}');
decodes("defaults", { decodeDefaults: true }, bin(""), '{"numbers":[],"chunks":[],"nestedItems":[],"labels":{},"dataByName":{},"nestedByName":{},"color":"RED","data":"","big":"0","ratio":0,"nested":null}');
decodes("arrays", { decodeArrays: true }, bin(""), '{"numbers":[],"chunks":[],"nestedItems":[]}');
decodes("objects", { decodeObjects: true }, bin(""), '{"labels":{},"dataByName":{},"nestedByName":{}}');
decodes("oneofs", { decodeOneofs: true }, POPULATED, '{"color":"GREEN","data":"Af8=","big":"42","text":"hi","choice":"text"}');
decodes("json-nan", { decodeJson: true }, bin(encoded(Options, { ratio: NaN })), '{"ratio":"NaN"}');
add({
  id: "decode-options-delimited-array",
  node: "decode",
  schema: "options",
  type: "OptionsType",
  config: { delimited: true, delimitedOutput: "array", enumsType: "Number", longsType: "Number", bytesType: "Array" },
  payload: bin(frame(Options, { color: 1, big: 42, data: Buffer.from([1, 255]) }) + frame(Options, { color: 1, big: 7, data: Buffer.from([2, 3]) })),
  out: ['[{"color":1,"data":[1,255],"big":42},{"color":1,"data":[2,3],"big":7}]'],
  status: OK,
});

// Encode input options. The expected bytes are those of the already converted object.
const FROM_OBJECT = { inputConversion: "fromObject" };
const BYTES = Buffer.from([251, 255]);
const encodes = (id, config, payload, expected, extra) => add({ id: `encode-${id}`, node: "encode", schema: "options", type: "OptionsType", config, payload: json(payload), out: [expected], status: OK, ...extra });
encodes("from-object", FROM_OBJECT, { color: "GREEN", data: "+/8=", big: "9007199254740993", text: "hi" }, encoded(Options, { color: 1, data: BYTES, big: "9007199254740993", text: "hi" }));
encodes(
  "base64url-everywhere",
  { ...FROM_OBJECT, inputBytesType: "Base64Url" },
  { data: "-_8", chunks: ["AQI", "-_8"], dataByName: { first: "-_8" }, nested: { data: "-_8" }, nestedItems: [{ data: "AQI" }, { data: "-_8" }], nestedByName: { first: { data: "-_8" } } },
  encoded(Options, { data: BYTES, chunks: [Buffer.from([1, 2]), BYTES], dataByName: { first: BYTES }, nested: { data: BYTES }, nestedItems: [{ data: Buffer.from([1, 2]) }, { data: BYTES }], nestedByName: { first: { data: BYTES } } }),
);
add({
  id: "encode-delimited-from-object",
  node: "encode",
  schema: "options",
  type: "OptionsType",
  config: { delimited: true, ...FROM_OBJECT, inputBytesType: "Base64Url" },
  payload: json([{ color: "GREEN", data: "-_8", big: "42", text: "first" }, { color: "GREEN", data: "AQI", big: "7", count: 2 }]),
  out: [frame(Options, { color: 1, data: BYTES, big: 42, text: "first" }) + frame(Options, { color: 1, data: Buffer.from([1, 2]), big: 7, count: 2 })],
  status: OK,
});
add({ id: "encode-from-object-bad-map", node: "encode", schema: "options", type: "OptionsType", config: { ...FROM_OBJECT, validationFailure: "error" }, payload: json({ labels: "invalid map" }), caught: [`Error: ${NOT_VALID} .OptionsType.labels: object expected`], status: { fill: "red", text: "Message invalid" } });
add({ id: "encode-from-object-bad-array-warn", node: "encode", schema: "options", type: "OptionsType", config: FROM_OBJECT, payload: json({ chunks: "not an array" }), warned: [/^Message is not valid under selected message type\./], status: { fill: "yellow", text: "Message invalid" } });

// Delimited mode. Messages of 128 bytes or more need a length prefix of two bytes or more.
// Keys are in field order, as the decode node writes them.
const SHORT = [{ bar: true, test: "first" }, { foo: 2.5, test: "second" }, { timestamp: 1533295590569, test: "third" }];
const LONG = { test: "x".repeat(500) };
const MIXED = [{ test: "short" }, { test: "y".repeat(20000) }, { bar: true, test: "also short" }];
add({ id: "delimited-encode-single", node: "encode", schema: "test", type: "TestType", config: { delimited: true }, payload: json(SHORT[0]), out: [frame(TestType, SHORT[0])], status: OK });
add({ id: "delimited-encode-array", node: "encode", schema: "test", type: "TestType", config: { delimited: true }, payload: json(SHORT), out: [SHORT.map((m) => frame(TestType, m)).join("")], status: OK });
add({ id: "delimited-encode-long", node: "encode", schema: "test", type: "TestType", config: { delimited: true }, payload: json(LONG), out: [frame(TestType, LONG)], status: OK });
add({ id: "delimited-decode-default-messages", node: "decode", schema: "test", type: "TestType", config: { delimited: true }, payload: bin(SHORT.map((m) => frame(TestType, m)).join("")), out: SHORT.map((m) => JSON.stringify(m)), status: OK });
add({ id: "delimited-decode-long", node: "decode", schema: "test", type: "TestType", config: { delimited: true, delimitedOutput: "array" }, payload: bin(MIXED.map((m) => frame(TestType, m)).join("")), out: [JSON.stringify(MIXED)], status: OK });
add({ id: "delimited-round-trip-mixed", node: "encode>decode", schema: "test", type: "TestType", config: { delimited: true, delimitedOutput: "array" }, payload: json(MIXED), out: [JSON.stringify(MIXED)], status: OK });
// A frame whose length prefix points past the end: nothing is sent, also not the earlier frame.
add({ id: "delimited-decode-truncated", node: "decode", schema: "test", type: "TestType", config: { delimited: true }, payload: bin(frame(TestType, SHORT[0]) + "7f"), caught: [/^Error: Wire format is invalid/], status: { fill: "red", text: "Wire format invalid" } });
add({ id: "delimited-decode-empty", node: "decode", schema: "test", type: "TestType", config: { delimited: true }, payload: bin(""), warned: ["Delimited payload is empty. Nothing to decode."], status: { fill: "yellow", text: "Payload empty" } });

// Round trips through an encode node and a decode node, for each schema family.
const trip = (id, schema, type, object, config) => add({ id: `round-trip-${id}`, node: "encode>decode", schema, type, config, payload: json(object), out: [JSON.stringify(object)], status: OK });
trip("proto3", "test", "TestType", { timestamp: 1533295590569, foo: 1, bar: true, test: "A string value", noMoreSnakeCase: true });
trip("camel-case", "issue29", "Department", { departmentId: 12345, name: "Test department" });
trip("keep-case", "issue29-keep", "Department", { department_id: 12345, name: "Test department" });
trip("proto2", "proto2", "Proto2Type", { name: "proto2 message", note: "explicit note", count: 7, tags: ["required", "optional", "defaulted"] });
trip("edition-2023", "ed2023", "Edition2023Type", { name: "edition 2023 message", count: 2023, tags: ["edition", "2023"] });
trip("edition-2024", "ed2024", "Edition2024Type", { name: "edition 2024 message", count: 2024, tags: ["edition", "2024"] });
trip("base64url", "options", "OptionsType", { color: "GREEN", data: "-_8", big: "42", text: "hi" }, { ...FROM_OBJECT, inputBytesType: "Base64Url", bytesType: "Base64Url" });
// Proto2 default values do not come back unless they were sent.
add({ id: "round-trip-proto2-no-defaults", node: "encode>decode", schema: "proto2", type: "Proto2Type", payload: json({ name: "n" }), out: ['{"name":"n"}'], status: OK });

defineTable("encode and decode nodes", { configs, cases, pf: (c) => (c.schema ? `pf-${c.schema}` : undefined) });
