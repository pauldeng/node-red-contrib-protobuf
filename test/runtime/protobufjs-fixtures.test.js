"use strict";

// The .proto files of the protobuf.js test data (see test/assets/protobufjs-tests-data/README.md)
// load in real Node-RED, each as the file of one protobuf-file node. Some files are invalid on
// purpose: each one must fail in the way that the table says.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startNodeRed } = require("../helpers/node-red.js");

const root = path.join(__dirname, "..", "assets", "protobufjs-tests-data");
const expectedProtoFiles = [
  'badimport.proto',
  'cli/default-path/proto/a.proto',
  'cli/default-path/proto/b.proto',
  'cli/null-defaults-edition2023.proto',
  'cli/null-defaults-proto3.proto',
  'cli/null-defaults.proto',
  'cli/test-filter-import.proto',
  'cli/test-filter.proto',
  'cli/test.proto',
  'comment_serialization.proto',
  'comments-alternate-parse.proto',
  'comments.proto',
  'common-custom.proto',
  'common.proto',
  'convert.proto',
  'enum-semantics.proto',
  'feature-resolution.proto',
  'google/protobuf/descriptor.proto',
  'import-option-bad.proto',
  'invalid-lookup.proto',
  'invalid.proto',
  'issue936.proto',
  'mapbox/vector_tile.proto',
  'options_test.proto',
  'package.proto',
  'rpc-reserved.proto',
  'rpc.proto',
  'test.proto',
  'type_url.proto',
  'uncommon.proto',
  'weak-other.proto',
  'weak.proto',
  'whitespace-in-type.proto',
];

const expectedLoadFailures = new Map([
  ['badimport.proto', /nonexistent\.proto|no such file/i],
  ['cli/default-path/proto/b.proto', /proto\/a\.proto|no such file/i], // upstream resolves it with an include path
  ['common-custom.proto', /custom\/common\.proto|no such file/i],
  ['invalid-lookup.proto', /illegal token 'required'/i],
  ['invalid.proto', /illegal token 'null'/i],
]);


// A valid file must also load its types: one type that it defines (more for the small files).
// weak-other.proto defines no message, so only a successful load is checked.
const expectedTypes = {
  'cli/default-path/proto/a.proto': ['proto.A'],
  'cli/null-defaults-edition2023.proto': ['OptionalFields', 'OptionalFields.SubMessage'],
  'cli/null-defaults-proto3.proto': ['OptionalFields', 'OptionalFields.SubMessage'],
  'cli/null-defaults.proto': ['OptionalFields', 'OptionalFields.SubMessage'],
  'cli/test-filter-import.proto': ['DependentMessageFromImport', 'NotNeedMessageInImportFile'],
  'cli/test-filter.proto': ['filtertest.DependentMessage1', 'filtertest.NeedMessage1', 'filtertest.NeedMessage2', 'filtertest.NotNeedMessageInRootFile'],
  'cli/test.proto': ['Message', 'OneofContainer'],
  'comment_serialization.proto': ['TestMessage'],
  'comments-alternate-parse.proto': ['MyRequest', 'MyResponse', 'Test1', 'Test2', 'Test4', 'Test5', 'Test6'],
  'comments.proto': ['Test1', 'Test2'],
  'common.proto': ['Something'],
  'convert.proto': ['Message'],
  'enum-semantics.proto': ['ClosedImplicitMessage', 'ClosedMessage', 'OpenMessage'],
  'feature-resolution.proto': ['Message', 'Message.Nested', 'MyService.MyRequest', 'MyService.MyResponse'],
  'google/protobuf/descriptor.proto': ['google.protobuf.DescriptorProto', 'google.protobuf.FileDescriptorSet'],
  'import-option-bad.proto': ['Foo'],
  'issue936.proto': ['Meta'],
  'mapbox/vector_tile.proto': ['vector_tile.Tile', 'vector_tile.Tile.Feature', 'vector_tile.Tile.Layer', 'vector_tile.Tile.Value'],
  'options_test.proto': ['test.Msg', 'test.SubMsg', 'test.TestFieldOptionsInt', 'test.TestMessageOptionsNested'],
  'package.proto': ['Package', 'Package.Repository'],
  'rpc-reserved.proto': ['MyRequest', 'MyResponse'],
  'rpc.proto': ['MyRequest', 'MyResponse'],
  'test.proto': ['jspb.test.Complex', 'jspb.test.Simple1', 'jspb.test.TestMessageWithOneof'],
  'type_url.proto': ['TypeUrlTest', 'TypeUrlTest.Nested'],
  'uncommon.proto': ['uncommon.Test', 'uncommon.Test2', 'uncommon.Test7'],
  'weak-other.proto': [],
  'weak.proto': ['google.protobuf.Any'],
  'whitespace-in-type.proto': [/\.Test$/, /\.WouldYouParseThisForMePlease$/],
};

const protoFiles = (directory) =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return protoFiles(entryPath);
    return entry.name.endsWith(".proto") ? [path.relative(root, entryPath).replaceAll(path.sep, "/")] : [];
  });

test("the folder has every .proto file of the protobuf.js tests/data folder", () => {
  assert.deepEqual(protoFiles(root).sort(), expectedProtoFiles);
});

test("every valid file loads in a protobuf-file node, and every invalid file logs its error", async () => {
  const nr = await startNodeRed();
  try {
    const start = nr.mark();
    await nr.deploy(expectedProtoFiles.map((file) => ({ id: file, type: "protobuf-file", protopath: path.join(root, file), watchFile: false })));
    const failed = new Map();
    for (const { data } of nr.history(start).filter((r) => r.kind === "log")) {
      const match = data.match(/\[error\] \[protobuf-file:([^\]]+)\] (.*)/);
      if (match) failed.set(match[1], match[2]);
    }
    assert.deepEqual([...failed.keys()].sort(), [...expectedLoadFailures.keys()].sort());
    for (const [file, error] of expectedLoadFailures) {
      assert.match(failed.get(file), error, `${file} failed with an unexpected error`);
    }
    const valid = expectedProtoFiles.filter((file) => !expectedLoadFailures.has(file));
    assert.deepEqual(Object.keys(expectedTypes).sort(), valid.sort());
    for (const file of valid) {
      const res = await nr.api("POST", "/protobuf-file/types", { protopath: path.join(root, file) });
      assert.equal(res.ok, true, `${file}: ${res.error}`);
      for (const want of expectedTypes[file]) {
        assert.ok(res.types.some((t) => (want instanceof RegExp ? want.test(t) : t === want)), `${file} has no type ${want}: ${res.types}`);
      }
    }
  } finally {
    await nr.stop();
  }
});
