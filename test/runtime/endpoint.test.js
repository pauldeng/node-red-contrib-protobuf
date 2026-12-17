"use strict";

// The Validate route of the schema node (POST /protobuf-file/types), called over HTTP in real Node-RED.
// Paths are absolute, because the Node-RED process runs in its own user folder.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { startNodeRed } = require("../helpers/node-red.js");

const root = path.resolve(__dirname, "..", "..");
const asset = (name) => path.join(root, "test", "assets", name);
const proto = (name) => path.join(root, "examples", "protos", name);
const cases = [
  ["a single file", { protopath: asset("test.proto") }, { ok: true, types: ["TestType"] }],
  ["a path with a space before and after it", { protopath: ` ${asset("test.proto")} ` }, { ok: true, types: ["TestType"] }],
  ["several files, with spaces around the comma", { protopath: `${asset("test.proto")} , ${asset("issue3.proto")}` }, { ok: true, types: ["TestType", "Viessmann"] }],
  ["the official Edition 2026 schema, which imports a Google file that protobuf.js has only on disk", { protopath: proto("test_messages_edition2026.proto") }, { ok: true, types: (types) => types.includes("protobuf_test_messages.editions.TestAllTypesEdition2026") }],
  ["official files that import from the folder of the first file", { protopath: proto("unittest.proto") }, { ok: true, types: (types) => types.includes("proto2_unittest.TestAllTypes") && types.includes("proto2_unittest_import.PublicImportMessage") }],
  ["an import that is nowhere: the error has the path next to the file", { protopath: asset("protobufjs-tests-data/badimport.proto") }, { ok: false, error: /protobufjs-tests-data\/nonexistent\.proto/ }],
  ["inline content", { sourceType: "inline", protocontent: 'syntax = "proto3"; message Bar { bool b = 1; }' }, { ok: true, types: ["Bar"] }],
  ["inline content with a field type that does not exist", { sourceType: "inline", protocontent: 'syntax = "proto3"; message Bar { Missing m = 1; }' }, { ok: false, error: /no such Type or Enum 'Missing'/ }],
  ["a missing file", { protopath: asset("does-not-exist.proto") }, { ok: false, error: /^Proto file could not be loaded\./ }],
  ["a directory: no listing, only a load error", { protopath: asset("") }, { ok: false, error: /^Proto file could not be loaded\.(?!.*options\.proto)/s }],
  ["empty inline content", { sourceType: "inline", protocontent: "" }, { ok: false, error: /^Proto file could not be loaded\. No inline/ }],
  ["an empty path", { protopath: "  " }, { ok: false, error: "No proto path supplied." }],
];

describe("protobuf-file Validate route", () => {
  let nr;
  before(async () => {
    nr = await startNodeRed();
  });
  after(async () => {
    await nr.stop();
  });
  for (const [name, body, expected] of cases) {
    it(name, async () => {
      const res = await nr.api("POST", "/protobuf-file/types", body);
      assert.deepEqual(Object.keys(res).sort(), Object.keys(expected).sort());
      for (const [key, want] of Object.entries(expected)) {
        if (want instanceof RegExp) assert.match(res[key], want);
        else if (typeof want === "function") assert.ok(want(res[key]), JSON.stringify(res[key]));
        else assert.deepEqual(res[key], want);
      }
    });
  }
});
