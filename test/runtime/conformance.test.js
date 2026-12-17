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
// - It drops a negative zero of a proto3 field from ProtoJSON.
const NEGATIVE_ZERO = [
  "TestAllTypesProto3 NegDoubleFieldLargeNegativeExponentParsesAsNegZero",
  "TestAllTypesProto3 NegFloatFieldLargeNegativeExponentParsesAsNegZero",
];
// - It does not keep the name of a proto2 group in lower case in ProtoJSON.
const GROUP_NAMES = [
  "TestAllTypesProto2 GroupFieldMultiWord",
  "TestAllTypesProto2 GroupFieldLowercasedMultiWord",
];
// - It changes a field name to camel case and back, so a name that is not in snake case changes.
const FIELD_NAMES = ["TestAllTypesProto3", "TestAllTypesProto2"].flatMap((type) =>
  ["FieldNameWithMixedCases", "FieldNameWithDoubleUnderscores", "OriginalProtoFieldName"].map((name) => `${type} ${name}`));
// - It writes a float that rounds to zero, although proto3 does not send a zero.
const ZERO = ["TestAllTypesProto3 FloatFieldLargeNegativeExponentParsesAsZero"];

// A float has many decimal texts. Two texts are the same if they give the same 32 bits.
const float32 = (text) => text.replace(/-?\d+(\.\d+)?e[+-]\d+/g, (number) => Math.fround(Number(number)));
const shownAs = (sample, value) => (sample.name.startsWith("Float") ? float32(JSON.stringify(value)) : value);

// The entries of a map have no order, so compare the messages if the bytes are different.
const types = new Map();
function sameBytes(sample, hex) {
  if (hex === sample.hex) return true;
  if (typeof hex !== "string" || hex.length !== sample.hex.length) return false;
  if (!types.has(sample.type)) {
    types.set(sample.type, new protobuf.Root().loadSync(path.join(PROTOS, SCHEMAS[sample.type])).lookupType(sample.type));
  }
  const type = types.get(sample.type);
  const [actual, wanted] = [hex, sample.hex].map((bytes) => type.toObject(type.decode(Buffer.from(bytes, "hex")), { longs: String, bytes: String }));
  return isDeepStrictEqual(actual, wanted);
}

// name: the samples to send, how to make the payload, the settings, and the check of the result.
const hexInput = (sample) => ({ hex: sample.hex });
const textInput = (sample) => ({ text: sample.input });
// The error says what is wrong with the input. It is not an internal error of JavaScript.
const REASON = /^(Error: )?(Message is not valid under selected message type\. |Wire format is invalid: )(?!.*(Cannot read|undefined|is not a function)).+/;
const refused = (_sample, result) => REASON.test(result.error);
const routes = {
  "ProtoJSON text to bytes": { samples: samples.json, input: textInput, chain: [["encode", { inputConversion: "protojson" }]], ok: (s, r) => sameBytes(s, r.payload), known: [] },
  "ProtoJSON value to bytes": { samples: samples.json, input: (sample) => ({ text: JSON.parse(sample.input) }), chain: [["encode", { inputConversion: "protojson" }]], ok: (s, r) => sameBytes(s, r.payload), known: [] },
  "Text Format to bytes": { samples: samples.text, input: textInput, chain: [["encode", { inputConversion: "textformat" }]], ok: (s, r) => sameBytes(s, r.payload), known: ZERO },
  "bytes to ProtoJSON": {
    samples: valid,
    input: hexInput,
    chain: [["decode", { outputFormat: "protojson" }]],
    ok: (s, r) => isDeepStrictEqual(shownAs(s, r.payload), shownAs(s, s.json)),
    known: [...GROUP_NAMES, ...NEGATIVE_ZERO],
  },
  "bytes to Text Format": {
    samples: valid,
    input: hexInput,
    chain: [["decode", { outputFormat: "textformat" }]],
    ok: (s, r) => typeof r.payload === "string" && shownAs(s, r.payload.trim()) === shownAs(s, s.text.trim()),
    known: FIELD_NAMES,
  },
  "bytes to a JavaScript object and back": { samples: valid, input: hexInput, chain: [["decode", {}], ["encode", { inputConversion: "fromObject" }]], ok: (s, r) => sameBytes(s, r.payload), known: [] },
  "bytes to ProtoJSON and back": { samples: valid, input: hexInput, chain: [["decode", { outputFormat: "protojson" }], ["encode", { inputConversion: "protojson" }]], ok: (s, r) => sameBytes(s, r.payload), known: NEGATIVE_ZERO },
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

  Object.entries(routes).forEach(([title, { samples: list, ok, known }], index) => {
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
      const unexpected = different.filter((sample) => !known.includes(short(sample)));
      assert.deepEqual(unexpected.map((s) => ({ url: SUITE + s.source, sample: s, result: results.get(list.indexOf(s)) })), []);
      assert.deepEqual(different.map(short).sort(), [...known].sort(), "a known difference is gone: remove it from the list");
    });
  });
});
