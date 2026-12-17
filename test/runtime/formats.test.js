"use strict";

// ProtoJSON and Text Format on the encode and decode nodes, in one real Node-RED process (see
// helpers/table.js for the case fields).
const { after } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const protobuf = require("protobufjs");
const { defineTable } = require("../helpers/table.js");

// A file, because the imports of Timestamp and Any need a real path.
const PROTO =
  'syntax = "proto2";\nimport "google/protobuf/timestamp.proto";\nimport "google/protobuf/any.proto";\n' +
  'enum C { A = 0; B = 1 [(pb.enumvalue.json).string = "beta"]; }\n' +
  "message M { required string n = 1; optional int64 big = 2; optional bytes b = 3; optional C c = 4;" +
  " optional google.protobuf.Timestamp t = 5; optional google.protobuf.Any a = 6; optional M child = 7; repeated string tags = 8; extensions 100 to 199; }\n" +
  "extend M { optional google.protobuf.Any extra_any = 100; }\n";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-protobuf-formats-"));
const protoPath = path.join(dir, "m.proto");
fs.writeFileSync(protoPath, PROTO);

// The expected bytes come from protobuf.js directly, not from the nodes.
// A Google type can also be the type of the whole message. The suite of protobuf has these types only as
// fields, so these bytes are not samples of it. protoc 37.0 made them, for example for Timestamp:
//   echo 'seconds: 1700000000' | protoc --encode=google.protobuf.Timestamp google/protobuf/timestamp.proto
// The schemas are in https://github.com/protocolbuffers/protobuf/tree/v37.0/src/google/protobuf
const googlePath = path.join(dir, "google.proto");
const GOOGLE_FILES = ["duration", "empty", "field_mask", "struct", "timestamp", "wrappers"];
fs.writeFileSync(googlePath, 'syntax = "proto3";\n' + GOOGLE_FILES.map((name) => `import "google/protobuf/${name}.proto";\n`).join(""));
const GOOGLE_BYTES = {
  "Value-true": "1a0474727565",
  "Value-123": "1a03313233",
  "Value-null-text": "1a046e756c6c",
  "Value-hello": "1a0568656c6c6f",
  "Value-null": "0800",
  "Value-list": "32160a0911000000000000f03f0a09110000000000000040",
  ListValue: "0a0911000000000000f03f0a09110000000000000040",
  Struct: "0a080a016112031a0131",
  Timestamp: "0880e2cfaa06",
  Duration: "08031080cab5ee01",
  FieldMask: "0a07666f6f5f6261720a0362617a",
  StringValue: "0a0474727565",
  BytesValue: "0a020102",
  Int64Value: "088180808080808010",
  UInt64Value: "08ffffffffffffffffff01",
  DoubleValue: "09000000000000f87f",
  FloatValue: "0d000080ff",
  Int32Value: "0805",
  UInt32Value: "0805",
  BoolValue: "0801",
  Empty: "",
};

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

// Encode: conformance.test.js has the plain conversions. These cases are about the node settings.
const json = (value) => ({ vt: "json", v: JSON.stringify(value) });
const str = (value) => ({ vt: "str", v: value });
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
// Google's library refuses these too. protobuf.js dropped the content of the Any.
const NO_TYPE = 'google.protobuf.Any: "@type" with a message type name expected';
bad("pj-any-no-type", "protojson", json({ n: "x", a: { n: "y" } }), NO_TYPE);
bad("pj-any-no-type-text", "protojson", str('{"n":"x","a":{"n":"y"}}'), NO_TYPE);
bad("pj-any-no-type-nested", "protojson", json({ n: "x", child: { n: "z", a: { n: "y" } } }), NO_TYPE);
bad("pj-any-no-type-in-any", "protojson", json({ n: "x", a: { "@type": "type.googleapis.com/M", n: "y", a: { n: "y" } } }), NO_TYPE);
bad("pj-any-no-type-in-any-value", "protojson", json({ n: "x", a: { "@type": "type.googleapis.com/google.protobuf.Any", value: { n: "y" } } }), NO_TYPE);
bad("pj-any-no-type-extension", "protojson", json({ n: "x", "[extra_any]": { n: "y" } }), NO_TYPE);
add({ id: "pj-any-empty", node: "encode", config: { inputConversion: "protojson" }, payload: json({ n: "x", a: {} }), out: [hex(encoded({ n: "x", a: {} }))], status: OK });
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

// The ProtoJSON of a Google type can be a string, and that string is the value and not JSON text.
const google = (name) => ({ pf: "google", type: `google.protobuf.${name.split("-")[0]}` });
const ROUND_TRIP = { outputFormat: "protojson", inputConversion: "protojson" };
for (const [name, bytes] of Object.entries(GOOGLE_BYTES)) {
  add({ id: `google-${name}`, node: "decode>encode", ...google(name), config: ROUND_TRIP, payload: bin(bytes), out: [bytes], status: OK });
}
// The 8 bytes of the key 4050765991979987505 are the text "12345678". Both keys must stay.
// protoc 37.0 made the bytes for the field map_fixed64_fixed64 of the official proto3 schema.
const TWINS = { pf: "official", type: "protobuf_test_messages.proto3.TestAllTypesProto3" };
const TWINS_HEX = "fa0312094e61bc0000000000110200000000000000fa0312093132333435363738110100000000000000";
const TWINS_JSON = { mapFixed64Fixed64: { 12345678: "2", "4050765991979987505": "1" } };
for (const outputFormat of ["object", "protojson"]) {
  add({ id: `two-keys-with-the-same-characters-${outputFormat}`, node: "decode", ...TWINS, config: { outputFormat }, payload: bin(TWINS_HEX), out: [JSON.stringify(TWINS_JSON)], status: OK });
}
add({ id: "two-keys-with-the-same-characters-textformat", node: "decode", ...TWINS, config: { outputFormat: "textformat" }, payload: bin(TWINS_HEX), out: ["map_fixed64_fixed64 {\n  key: 12345678\n  value: 2\n}\nmap_fixed64_fixed64 {\n  key: 4050765991979987505\n  value: 1\n}"], status: OK });
// protobuf.js keeps a 64-bit map key as raw characters. The text must have the number, at each level. The
// suite of protobuf has such keys only at the top level (sample Int64MapField), so protoc 37.0 made these
// bytes and this text, with the official schema:
// https://github.com/protocolbuffers/protobuf/blob/v37.0/src/google/protobuf/test_messages_proto3.proto
const KEYS = { pf: "official", type: "protobuf_test_messages.proto3.TestAllTypesProto3" };
const KEYS_HEX = "9201221220ca030d08808080808080808080011001da030d08ffffffffffffffffff01100282031712158a041209ffffffffffffffff110300000000000000ba04230a016b121e121cea03040800100afa0312094e61bc0000000000110400000000000000";
const KEYS_TEXT = ["optional_nested_message {", "  corecursive {", "    map_int64_int64 {", "      key: -9223372036854775808", "      value: 1", "    }", "    map_uint64_uint64 {", "      key: 18446744073709551615", "      value: 2", "    }", "  }", "}", "repeated_nested_message {", "  corecursive {", "    map_sfixed64_sfixed64 {", "      key: -1", "      value: 3", "    }", "  }", "}", "map_string_nested_message {", "  key: \"k\"", "  value {", "    corecursive {", "      map_sint64_sint64 {", "        key: 0", "        value: 5", "      }", "      map_fixed64_fixed64 {", "        key: 12345678", "        value: 4", "      }", "    }", "  }", "}"];
add({ id: "textformat-nested-64-bit-keys", node: "decode", ...KEYS, config: { outputFormat: "textformat" }, payload: bin(KEYS_HEX), out: [KEYS_TEXT.join("\n")], status: OK });
add({ id: "textformat-nested-64-bit-keys-back", node: "encode", ...KEYS, config: { inputConversion: "textformat" }, payload: str(KEYS_TEXT.join("\n")), out: [KEYS_HEX], status: OK });
// A delimited array is always the list of messages. A message that is a list needs its own array.
const LIST = GOOGLE_BYTES.ListValue;
const VALUE_LIST = GOOGLE_BYTES["Value-list"];
const delimited = { inputConversion: "protojson", delimited: true };
add({ id: "google-delimited-one-list", node: "encode", ...google("ListValue"), config: delimited, payload: json([[1, 2]]), out: ["16" + LIST], status: OK });
add({ id: "google-delimited-two-value-lists", node: "encode", ...google("Value"), config: delimited, payload: json([[1, 2], [1, 2]]), out: [("18" + VALUE_LIST).repeat(2)], status: OK });

defineTable("ProtoJSON and Text Format", {
  configs: [
    { id: "pf", type: "protobuf-file", protopath: protoPath, watchFile: false },
    { id: "official", type: "protobuf-file", protopath: path.join(__dirname, "..", "..", "examples", "protos", "test_messages_proto3.proto"), watchFile: false },
    { id: "google", type: "protobuf-file", protopath: googlePath, watchFile: false },
  ],
  cases,
  pf: (c) => c.pf ?? "pf",
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));
