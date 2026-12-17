"use strict";

// These checks stay in this process, because a real Node-RED cannot cause or observe them:
// - the package root ("main" in package.json) is the entry of the package. Node-RED does not use
//   it: it loads the files of the "node-red.nodes" map of package.json;
// - the message type cache only changes how often protobuf.js is called, never a result;
// - the test Node-RED has no users, so it cannot refuse a Validate request;
// - the stricter base64 check must not stay in protobuf.js, which other packages can share;
// - the debounce timer of the watcher: a real Node-RED shows no sign when a reload finds the file
//   absent, so no real event can say that it has run, and only a controlled clock is exact;
// - a change in the short time between two steps of a reload needs an exact moment;
// - an fs.watch error after a successful watch needs an OS fault, for example a full inotify limit.
const { EventEmitter, once } = require("node:events");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const protobuf = require("protobufjs");
const registerAll = require("../..");
const registerEncode = require("../../src/nodes/encode");
const registerProtofile = require("../../src/nodes/protofile");
const { createNodeHelpers } = require("../../src/lib/message-type");

test("the message type is looked up once for a stable type, and again for a new schema root", () => {
  const node = { protoType: "A", status() {}, warn() {} };
  const { resolveMessageType } = createNodeHelpers(node);
  let lookups = 0;
  const root = () => {
    const known = new protobuf.Root().addJSON({ A: { fields: {} }, B: { fields: {} } });
    return { lookupType: (name) => (lookups++, known.lookupType(name)), nested: { A: {}, B: {} }, };
  };
  node.protofile = { protoTypes: root() };
  const first = resolveMessageType({}, () => {});
  for (let i = 0; i < 3; i++) assert.equal(resolveMessageType({}, () => {}), first);
  assert.equal(lookups, 1);
  node.protofile = { protoTypes: root() }; // a reload replaces the root
  const reloaded = resolveMessageType({}, () => {});
  assert.equal(lookups, 2);
  assert.equal(reloaded.name, "A");
  assert.notEqual(reloaded, first);
  assert.equal(resolveMessageType({ protobufType: "B" }, () => {}).name, "B");
  assert.equal(lookups, 3);
});

test("a watcher error is logged and drops the watcher", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-watch-error-"));
  try {
    const file = path.join(dir, "schema.proto");
    fs.writeFileSync(file, 'syntax = "proto3"; message Stable {}');
    let Node;
    const errors = [];
    registerProtofile({
      nodes: {
        createNode(node) {
          node.error = (message) => errors.push(String(message));
          node.on = () => {};
        },
        registerType: (_type, constructor) => (Node = constructor),
      },
      httpAdmin: { post() {} },
      auth: { needsPermission: () => () => {} },
      library: { register() {} },
    });
    const node = new Node({ protopath: file });
    const [watcher] = node.protoFileWatchers;
    watcher.emit("error", new Error("watch failed"));
    assert.deepEqual(node.protoFileWatchers, []);
    assert.match(errors.join("\n"), /Error watching .* on disk: Error: watch failed/);
    node.closeWatchers();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that is absent during a save is waited for, with no error, and loads when it returns", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const callbacks = [];
  t.mock.method(fs, "watch", (_dir, callback) => (callbacks.push(callback), { on() {}, close() {} }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-watch-absent-"));
  try {
    const file = path.join(dir, "schema.proto");
    fs.writeFileSync(file, 'syntax = "proto3"; message Before {}');
    let Node;
    const errors = [];
    const logs = [];
    registerProtofile({
      nodes: {
        createNode(node) {
          node.error = (message) => errors.push(String(message));
          node.log = (message) => logs.push(message);
          node.on = () => {};
        },
        registerType: (_type, constructor) => (Node = constructor),
      },
      httpAdmin: { post() {} },
      auth: { needsPermission: () => () => {} },
      library: { register() {} },
    });
    const node = new Node({ protopath: file });
    const event = () => {
      callbacks.at(-1)("rename", "schema.proto");
      t.mock.timers.tick(50); // the reload runs now, not before
    };
    fs.renameSync(file, `${file}~`);
    event();
    assert.deepEqual([errors, logs], [[], []]);
    assert.equal(callbacks.length, 2, "it watches again");
    fs.writeFileSync(file, 'syntax = "proto3"; message After {}');
    event();
    assert.deepEqual([errors, logs], [[], ["Protobuf file changed on disk. Reloaded."]]);
    assert.equal(node.protoTypes.lookupType("After").name, "After");
    node.closeWatchers();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The second content is valid, or it imports a file that does not exist.
for (const second of ['message M { string second = 1; }', 'import "absent.proto";']) test(`a change at the end of a reload is not lost: ${second}`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-watch-race-"));
  const file = path.join(dir, "schema.proto");
  const write = (text) => fs.writeFileSync(file, `syntax = "proto3"; ${text}`);
  let Node;
  let close;
  let reloads = 0;
  const events = new EventEmitter();
  registerProtofile({
    nodes: {
      createNode(node) {
        node.on = (_event, listener) => (close = listener);
        // This message is the last step that a user sees. Change the file at exactly this time, once.
        node.log = node.error = () => {
          if (++reloads === 1) write("message M { string third = 1; }");
          else events.emit("second reload");
        };
      },
      registerType: (_type, constructor) => (Node = constructor),
    },
    httpAdmin: { post() {} },
    auth: { needsPermission: () => () => {} },
    library: { register() {} },
  });
  write("message M { string first = 1; }");
  const node = new Node({ protopath: file });
  try {
    const reloaded = once(events, "second reload", { signal: AbortSignal.timeout(5_000) });
    write(second);
    await reloaded;
    assert.ok(node.protoTypes.lookupType("M").fields.third);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The file changes once, after the first read and before anything else happens. The node would keep the
// old schema if it started to watch only after that read. The path has spaces, which the node ignores.
for (const changed of ["schema.proto", "import.proto"]) test(`a change of ${changed} during the first load is not lost`, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-watch-first-"));
  const file = path.join(dir, "schema.proto");
  fs.writeFileSync(file, 'syntax = "proto3"; import "import.proto"; message M { Old field = 1; }');
  fs.writeFileSync(path.join(dir, "import.proto"), 'syntax = "proto3"; message Old {} message Kept {}');
  const read = fs.readFileSync;
  let changedOnce = false;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    const text = read(name, ...args);
    if (!changedOnce && path.basename(String(name)) === changed) {
      changedOnce = true;
      fs.writeFileSync(name, String(text).replace("message M {", "message New {} message M {").replace("message Kept", "message New {} message Kept"));
    }
    return text;
  });
  let Node;
  let close;
  const events = new EventEmitter();
  const errors = [];
  registerProtofile({
    nodes: {
      createNode(node) {
        node.on = (_event, listener) => (close = listener);
        node.log = () => events.emit("reload");
        node.error = (text) => errors.push(text);
      },
      registerType: (_type, constructor) => (Node = constructor),
    },
    httpAdmin: { post() {} },
    auth: { needsPermission: () => () => {} },
    library: { register() {} },
  });
  const node = new Node({ protopath: ` ${file} ` });
  try {
    // A new import makes the first load run twice, so that the node can have the change already.
    if (!node.protoTypes.nested.New) await once(events, "reload", { signal: AbortSignal.timeout(5_000) });
    assert.ok(node.protoTypes.nested.New);
    assert.deepEqual(errors, []);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the main entry registers the three node types", () => {
  const types = [];
  registerAll({
    nodes: { createNode() {}, registerType: (type) => types.push(type) },
    httpAdmin: { post() {} },
    auth: { needsPermission: () => () => {} },
    library: { register() {} },
  });
  assert.deepEqual(types.sort(), ["decode", "encode", "protobuf-file"]);
});

test("Validate needs the permission flows.write", () => {
  const routes = [];
  registerProtofile({
    nodes: { registerType() {} },
    httpAdmin: { post: (...args) => routes.push(args) },
    auth: { needsPermission: (permission) => permission },
    library: { register() {} },
  });
  assert.deepEqual(routes.map(([, permission]) => permission), ["flows.write"]);
});

test("encode restores the base64 decoder of protobuf.js, also after an error", () => {
  const { decode } = protobuf.util.base64;
  const protoTypes = protobuf.parse('syntax = "proto3"; message Blob { bytes data = 1; }').root;
  let Node;
  registerEncode({ nodes: { createNode() {}, getNode: () => ({ protoTypes }), registerType: (_type, constructor) => (Node = constructor) } });
  for (const data of ["AQI=", "AA==junk"]) {
    let input;
    const warnings = [];
    Node.call({ on: (_event, handler) => (input = handler), status() {}, warn: (text) => warnings.push(text) }, { protofile: "x", protoType: "Blob", inputConversion: "fromObject" });
    input({ payload: { data } }, () => {}, () => {});
    assert.equal(warnings.length, data === "AQI=" ? 0 : 1);
    assert.equal(protobuf.util.base64.decode, decode);
  }
});
