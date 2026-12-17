"use strict";

// The official conformance samples of the protobuf project, in one real Node-RED process. See
// test/assets/protobuf-conformance/README.md for the source of the data. Each sample has the field
// `source`: the file and the line in the suite, below this URL. A failed test shows the full URL. The
// nodes must give what protoc and the Python library of Google give, and must refuse each invalid sample.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const protobuf = require("protobufjs");
const { startNodeRed } = require("../helpers/node-red.js");

const SUITE = "https://github.com/protocolbuffers/protobuf/blob/v37.0/";
const DATA = path.join(__dirname, "..", "assets", "protobuf-conformance");
const PROTOS = path.join(__dirname, "..", "..", "examples", "protos");
const samples = JSON.parse(fs.readFileSync(path.join(DATA, "cases.json"), "utf8"));
const GOLDEN_MESSAGE = fs.readFileSync(path.join(DATA, "golden_message.binpb")).toString("hex");
// Exact copies of these official schemas, all from https://github.com/protocolbuffers/protobuf/blob/v37.0/
// - src/google/protobuf/test_messages_proto3.proto and test_messages_proto2.proto
// - conformance/test_protos/test_messages_edition2023.proto and test_messages_edition2026.proto
// - src/google/protobuf/unittest.proto, unittest_import.proto, and unittest_import_public.proto
const SCHEMAS = {
  "protobuf_test_messages.proto3.TestAllTypesProto3": "test_messages_proto3.proto",
  "protobuf_test_messages.proto2.TestAllTypesProto2": "test_messages_proto2.proto",
  "protobuf_test_messages.editions.TestAllTypesEdition2023": "test_messages_edition2023.proto",
  "protobuf_test_messages.editions.TestAllTypesEdition2026": "test_messages_edition2026.proto",
  "proto2_unittest.TestAllTypes": "unittest.proto",
};
const short = (sample) => `${sample.type.split(".").at(-1)} ${sample.name}`;
const valid = [...samples.json, ...samples.text];

// protobuf.js 8.8.1 gives something else for these samples. Each list must stay exact: if an update
// of protobuf.js corrects one, the test fails and the entry goes.
// - It drops a negative zero of a proto3 field, in ProtoJSON input and output.
const NEGATIVE_ZERO = [
  "TestAllTypesProto3 NegDoubleFieldLargeNegativeExponentParsesAsNegZero",
  "TestAllTypesProto3 NegFloatFieldLargeNegativeExponentParsesAsNegZero",
];
// - The ProtoJSON name of a proto2 group is in lower case. It writes camel case, and refuses lower case.
const GROUP_NAMES = [
  "TestAllTypesProto2 GroupFieldMultiWord",
  "TestAllTypesProto2 GroupFieldLowercasedMultiWord",
  "TestAllTypesProto2 GroupFieldExtension",
];
// - It changes a field name to camel case and back, so a name that is not in snake case changes.
const FIELD_NAMES = ["TestAllTypesProto3", "TestAllTypesProto2"].flatMap((type) =>
  ["FieldNameWithMixedCases", "FieldNameWithDoubleUnderscores", "OriginalProtoFieldName"].map((name) => `${type} ${name}`));
// - It writes a float that rounds to zero, although proto3 does not send a zero.
const ZERO = ["TestAllTypesProto3 FloatFieldLargeNegativeExponentParsesAsZero"];

// - It writes a float with the digits of a double, for example 1.1754939304327482e-38 and not
//   1.175494e-38. The number has the same 32 bits, and the test checks this.
const FLOAT_DIGITS = ["TestAllTypesProto3", "TestAllTypesProto2"].flatMap((type) =>
  ["FloatFieldMinPositiveValue", "FloatFieldMaxNegativeValue", "FloatFieldMaxPositiveValue", "FloatFieldMinNegativeValue", "FloatFieldQuotedExponentialValue"].map((name) => `${type} ${name}`));
const float32 = (value) => JSON.stringify(value).replace(/-?\d+(\.\d+)?e[+-]\d+/g, (number) => Math.fround(Number(number)));
// - It writes the entries of a map in the order of the input. A map has no order in protobuf, but protoc
//   sorts the entries. The bytes have the same entries in another order, and the test checks this.
const MAP_ORDER = ["TestAllTypesProto3 BoolMapField", "TestAllTypesProto3 Struct", "TestAllTypesProto2 BoolMapField"];

const types = new Map();
function sameMessage(sample, hex) {
  if (typeof hex !== "string" || hex.length !== sample.hex.length) return false;
  if (!types.has(sample.type)) {
    types.set(sample.type, new protobuf.Root().loadSync(path.join(PROTOS, SCHEMAS[sample.type])).lookupType(sample.type));
  }
  const type = types.get(sample.type);
  const [actual, wanted] = [hex, sample.hex].map((bytes) => type.toObject(type.decode(Buffer.from(bytes, "hex")), { longs: String, bytes: String }));
  return isDeepStrictEqual(actual, wanted);
}

// Bit for bit.
const sameBytes = (sample, result) => result.payload === sample.hex;
// name: the samples to send, how to make the payload, the settings, and the exact check of the result.
// known: the samples that differ. close: what must still be true for the samples in MAP_ORDER and FLOAT_DIGITS.
const trim = (value) => (typeof value === "string" ? value.trim() : value);
const sameFloat = (sample, { payload }) => !FLOAT_DIGITS.includes(short(sample)) ||
  float32(trim(payload)) === float32(typeof payload === "string" ? sample.text.trim() : sample.json);
const sameMap = (sample, result) => !MAP_ORDER.includes(short(sample)) || sameMessage(sample, result.payload);
const hexInput = (sample) => ({ hex: sample.hex });
const textInput = (sample) => ({ text: sample.input });
// The error says what is wrong with the input. It is not an internal error of JavaScript.
const REASON = /^(Error: )?(Message is not valid under selected message type\. |Wire format is invalid: )(?!.*(Cannot read|undefined|is not a function)).+/;
const refused = (_sample, result) => REASON.test(result.error);
const routes = {
  "ProtoJSON text to bytes": { samples: samples.json, input: textInput, chain: [["encode", { inputConversion: "protojson" }]], ok: sameBytes, known: MAP_ORDER, close: sameMap },
  "ProtoJSON value to bytes": { samples: samples.json, input: (sample) => ({ text: JSON.parse(sample.input) }), chain: [["encode", { inputConversion: "protojson" }]], ok: sameBytes, known: MAP_ORDER, close: sameMap },
  // The JSON that Google's library gives for the bytes must give the same bytes again.
  // JSON.stringify() loses a negative zero, so send it as the string "-0", which ProtoJSON allows.
  "official ProtoJSON of the bytes to bytes": { samples: valid, input: (sample) => ({ text: JSON.stringify(sample.json, (_, value) => (Object.is(value, -0) ? "-0" : value)) }), chain: [["encode", { inputConversion: "protojson" }]], ok: sameBytes, known: [...GROUP_NAMES, ...NEGATIVE_ZERO] },
  "Text Format to bytes": { samples: samples.text, input: textInput, chain: [["encode", { inputConversion: "textformat" }]], ok: sameBytes, known: ZERO },
  "bytes to ProtoJSON": {
    samples: valid,
    input: hexInput,
    chain: [["decode", { outputFormat: "protojson" }]],
    ok: (s, r) => isDeepStrictEqual(r.payload, s.json),
    known: [...GROUP_NAMES, ...NEGATIVE_ZERO, ...FLOAT_DIGITS],
    close: sameFloat,
  },
  "bytes to Text Format": {
    samples: valid,
    input: hexInput,
    chain: [["decode", { outputFormat: "textformat" }]],
    ok: (s, r) => typeof r.payload === "string" && r.payload.trim() === s.text.trim(),
    known: [...FIELD_NAMES, ...FLOAT_DIGITS],
    close: sameFloat,
  },
  "bytes to a JavaScript object and back": { samples: valid, input: hexInput, chain: [["decode", {}], ["encode", { inputConversion: "fromObject" }]], ok: sameBytes, known: [] },
  "bytes to ProtoJSON and back": { samples: valid, input: hexInput, chain: [["decode", { outputFormat: "protojson" }], ["encode", { inputConversion: "protojson" }]], ok: sameBytes, known: NEGATIVE_ZERO },
  "invalid ProtoJSON is refused": { samples: samples.invalidJson, input: textInput, chain: [["encode", { inputConversion: "protojson" }]], ok: refused, known: [] },
  "invalid Text Format is refused": { samples: samples.invalidText, input: textInput, chain: [["encode", { inputConversion: "textformat" }]], ok: refused, known: [] },
  "invalid bytes are refused": { samples: samples.invalidBytes, input: hexInput, chain: [["decode", {}]], ok: refused, known: [] },
  // The golden file of the protobuf project: each field of TestAllTypes, in a schema of three files.
  // https://github.com/protocolbuffers/protobuf/blob/v37.0/objectivec/Tests/golden_message
  "golden_message to an object and back": {
    samples: [{ name: "golden_message", source: "objectivec/Tests/golden_message", type: "proto2_unittest.TestAllTypes", hex: GOLDEN_MESSAGE }],
    input: hexInput,
    chain: [["decode", {}], ["encode", { inputConversion: "fromObject" }]],
    ok: (s, r) => r.payload === s.hex,
    known: [],
  },
};

// One flow for each route and schema: inject > function (one message for each sample) > nodes > debug.
// A Catch node sends the errors to the same debug node.
const SEND = "return [msg.payload.map((sample) => ({ index: sample.index, payload: sample.hex === undefined ? sample.text : Buffer.from(sample.hex, 'hex') }))];";
function flowsFor(id, { samples: list, input, chain }) {
  return Object.keys(SCHEMAS).filter((type) => list.some((s) => s.type === type)).flatMap((type) => {
    const name = `${id}-${SCHEMAS[type]}`;
    const payload = list.map((s, index) => ({ index, ...input(s), type: s.type })).filter((s) => s.type === type);
    const ids = chain.map((_, index) => `${name}-node${index}`);
    return [
      { id: `${name}-in`, type: "inject", z: "tab", props: [{ p: "payload", v: JSON.stringify(payload), vt: "json" }], wires: [[`${name}-send`]] },
      { id: `${name}-send`, type: "function", z: "tab", func: SEND, outputs: 1, wires: [[ids[0]]] },
      ...chain.map(([node, config], index) => ({ id: ids[index], type: node, z: "tab", protofile: SCHEMAS[type], protoType: type, validationFailure: "error", ...config, wires: [[ids[index + 1] ?? `${id}-out`]] })),
      { id: `${name}-catch`, type: "catch", z: "tab", scope: ids, wires: [[`${id}-out`]] },
    ];
  });
}

describe("official protobuf samples", () => {
  let nr;
  let flows;
  before(async () => {
    flows = Object.entries(routes).flatMap(([, route], index) => [
      ...flowsFor(`r${index}`, route),
      { id: `r${index}-out`, type: "debug", z: "tab", complete: "true", targetType: "full", tosidebar: true, wires: [] },
    ]);
    nr = await startNodeRed();
    await nr.deploy([
      { id: "tab", type: "tab", label: "conformance" },
      ...Object.values(SCHEMAS).map((file) => ({ id: file, type: "protobuf-file", protopath: path.join(PROTOS, file), watchFile: false })),
      ...flows,
    ]);
  });
  after(async () => {
    await nr?.stop();
  });

  Object.entries(routes).forEach(([title, { samples: list, ok, known, close = () => true }], index) => {
    it(`${title}: ${list.length} samples`, async () => {
      const start = nr.mark();
      const results = new Map();
      for (const { id } of flows.filter((node) => node.type === "inject" && node.id.startsWith(`r${index}-`))) await nr.inject(id);
      await nr.waitFor("debug", (d) => {
        if (d.id !== `r${index}-out`) return false;
        const { index: number, payload, error } = d.msg;
        assert.ok(!results.has(number), `${short(list[number])}: one result only`);
        results.set(number, error ? { error: error.message } : { payload: payload?.type === "Buffer" ? Buffer.from(payload.data).toString("hex") : payload });
        return results.size === list.length;
      }, { after: start });
      const different = list.filter((sample, number) => !ok(sample, results.get(number)));
      const unexpected = different.filter((sample) => !known.includes(short(sample)) || !close(sample, results.get(list.indexOf(sample))));
      assert.deepEqual(unexpected.map((s) => ({ url: SUITE + s.source, sample: s, result: results.get(list.indexOf(s)) })), []);
      assert.deepEqual(different.map(short).sort(), [...known].sort(), "a known difference is gone: remove it from the list");
    });
  });
});
