"use strict";
// A schema node that loads one binary FileDescriptorSet gives the same bytes, objects, and field
// names as the .proto file, in real Node-RED. Run with: npm run test:runtime
//
// Assets (no test needs protoc; the exact commands are in the .proto files):
//   test/assets/edition2026.binpb          protoc -I examples/protos --include_imports --descriptor_set_out=test/assets/edition2026.binpb edition2026.proto
//   test/assets/descriptor/rich.binpb      see rich.proto
//   test/assets/descriptor/missing-import.binpb   see missing-import.proto
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const descriptor = require("protobufjs/ext/descriptor");
const { startNodeRed } = require("../helpers/node-red");
const { GOLDEN } = require("../helpers/edition2026-golden");

const ASSETS = path.resolve(__dirname, "..", "assets");
const RICH = path.join(ASSETS, "descriptor", "rich.binpb");
const RICH_PROTO = path.join(ASSETS, "descriptor", "rich.proto");
const MISSING_IMPORT = path.join(ASSETS, "descriptor", "missing-import.binpb");
const ED = path.join(ASSETS, "edition2026.binpb");
const ED_PROTO = path.resolve(ASSETS, "..", "..", "examples", "protos", "edition2026.proto");
const ED_TYPE = "examples.edition2026.Edition2026Type";
const NOT_LOADED = /Proto file could not be loaded/;
const RELOADED = /Protobuf file changed on disk\. Reloaded\./;

const TAB = { id: "tab:d", type: "tab", label: "descriptor" };
const node = (id, type, props, wires = []) => ({ id, type, z: TAB.id, x: 0, y: 0, wires: [wires], ...props });
const debug = (id) => node(id, "debug", { active: true, tosidebar: true, complete: "payload", targetType: "msg" });
const inject = (id, payload, payloadType, to) => node(id, "inject", { props: [{ p: "payload" }], payload, payloadType, once: false }, to);

// One schema node, and for it: encode (plain and delimited), each followed by a decode with Oneofs on.
// Ids: <p>-enc, <p>-encd (debug <p>-enc-out, <p>-encd-out), <p>-dec-out, <p>-decd-out.
// Inject <p>-in sends the object, and <p>-ind sends it in an array.
function pair(p, protopath, type, keepCase, object) {
  return [
    { id: `${p}-pf`, type: "protobuf-file", protopath, watchFile: false, keepCase },
    inject(`${p}-in`, JSON.stringify(object), "json", [`${p}-enc`]),
    inject(`${p}-ind`, JSON.stringify([object]), "json", [`${p}-encd`]),
    node(`${p}-enc`, "encode", { protofile: `${p}-pf`, protoType: type }, [`${p}-enc-out`, `${p}-dec`]),
    node(`${p}-encd`, "encode", { protofile: `${p}-pf`, protoType: type, delimited: true }, [`${p}-encd-out`, `${p}-decd`]),
    node(`${p}-dec`, "decode", { protofile: `${p}-pf`, protoType: type, decodeOneofs: true }, [`${p}-dec-out`]),
    node(`${p}-decd`, "decode", { protofile: `${p}-pf`, protoType: type, delimited: true, decodeOneofs: true }, [`${p}-decd-out`]),
    debug(`${p}-enc-out`), debug(`${p}-encd-out`), debug(`${p}-dec-out`), debug(`${p}-decd-out`),
  ];
}

describe("binary descriptor schema", () => {
  let nr;
  let dir;
  before(async () => {
    nr = await startNodeRed();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pb-desc-"));
  });
  after(async () => {
    try {
      await nr?.stop();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // Inject, and give the messages of each debug node that it reaches.
  async function run(injectId, outIds) {
    const m = nr.mark();
    await nr.inject(injectId);
    const out = {};
    for (const id of outIds) {
      out[id] = (await nr.waitFor("debug", (d) => d.id === id, { after: m })).data.msg;
    }
    return out;
  }
  const outs = (p) => [`${p}-enc-out`, `${p}-dec-out`];
  const outsd = (p) => [`${p}-encd-out`, `${p}-decd-out`];

  for (const keepCase of [false, true]) {
    test(`rich proto2 schema (imports, nested, map, oneof, group, extension) is the same as the .proto, keepCase ${keepCase}`, async () => {
      const n = keepCase
        ? { device_id: "d1", seen_at: { seconds: 5 }, by_key: { a: { in_val: 1, deep_one: { deep_val: 2 } } }, first_one: 4, result: [{ url_name: "u" }], user_id: "i", ".rich.ext_field_a": 9 }
        : { deviceId: "d1", seenAt: { seconds: 5 }, byKey: { a: { inVal: 1, deepOne: { deepVal: 2 } } }, firstOne: 4, result: [{ urlName: "u" }], userId: "i", ".rich.extFieldA": 9 };
      Object.assign(n, { myGroup: [{ x: "g" }], addr_1: "a", _tag: "t", digit: "d", val: { stringValue: "s" }, any: { type_url: "x/rich.Outer.Inner", value: "CAE=" } });
      await nr.deploy([TAB, ...pair("p", RICH_PROTO, "rich.Outer", keepCase, n), ...pair("d", RICH, "rich.Outer", keepCase, n)]);
      const proto = await run("p-in", outs("p"));
      const desc = await run("d-in", outs("d"));
      assert.equal(desc["d-enc-out"], proto["p-enc-out"]);
      assert.deepEqual(desc["d-dec-out"], proto["p-dec-out"]);
      assert.ok(Object.keys(desc["d-dec-out"]).includes(keepCase ? "the_choice" : "theChoice"), "oneof name");
      // Strict input ignores an unknown name, so check that no field was lost.
      for (const name of Object.keys(n)) assert.ok(name in desc["d-dec-out"], name);
      const protoD = await run("p-ind", outsd("p"));
      const descD = await run("d-ind", outsd("d"));
      assert.equal(descD["d-encd-out"], protoD["p-encd-out"]);
      assert.deepEqual(descD["d-decd-out"], protoD["p-decd-out"]);
    });
  }

  test("edition 2026: the descriptor gives the protoc bytes, delimited and plain, and decodes them", async () => {
    const delimited = GOLDEN.map((g) => (g.hex.length / 2).toString(16).padStart(2, "0") + g.hex).join("");
    const flowFor = (p, file) => pair(p, file, ED_TYPE, false, GOLDEN[0].input).map((n) =>
      n.id === `${p}-ind` ? inject(n.id, JSON.stringify(GOLDEN.map((g) => g.input)), "json", [`${p}-encd`]) : n);
    await nr.deploy([TAB, ...flowFor("d", ED), ...flowFor("p", ED_PROTO)]);
    const plain = await run("d-in", outs("d"));
    assert.equal(plain["d-enc-out"], GOLDEN[0].hex);
    assert.deepEqual(plain["d-dec-out"], GOLDEN[0].object);
    const m = nr.mark();
    await nr.inject("d-ind");
    const enc = await nr.waitFor("debug", (d) => d.id === "d-encd-out", { after: m });
    assert.equal(enc.data.msg, delimited);
    await nr.waitFor("debug", (d) => d.id === "d-decd-out" && d.msg.tags?.[0] === "only", { after: m });
    const decoded = nr.history(m).filter((r) => r.kind === "debug" && r.id === "d-decd-out").map((r) => r.data.msg);
    assert.deepEqual(decoded, GOLDEN.map((g) => g.object));
  });

  describe("errors at load, and Validate", () => {
    const types = (body) => nr.api("POST", "/protobuf-file/types", { sourceType: "file", ...body });
    const flow = (file) => [TAB, { id: "bad-pf", type: "protobuf-file", protopath: file, watchFile: false }];
    const bad = [
      ["a list that mixes a descriptor with a .proto", () => `${RICH},${RICH_PROTO}`, /must be the only path/],
      ["a list of two descriptors", () => `${RICH},${ED}`, /must be the only path/],
      ["an empty set", async () => { const f = path.join(dir, "empty.desc"); await fs.writeFile(f, ""); return f; }, /has no message type/],
      ["a corrupt file", async () => { const f = path.join(dir, "corrupt.protoset"); await fs.writeFile(f, "this is not a descriptor"); return f; }, /not a usable descriptor set/],
      ["a missing import", () => MISSING_IMPORT, /no such Type or Enum '\.Dep'/],
      ["a missing file", () => path.join(dir, "absent.binpb"), /ENOENT/],
    ];
    for (const [name, file, error] of bad) {
      test(`${name}: Validate and the deploy log both say so`, async () => {
        const f = await file();
        const result = await types({ protopath: f });
        assert.equal(result.ok, false);
        assert.match(result.error, error);
        const m = nr.mark();
        await nr.deploy(flow(f));
        const line = await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
        assert.match(line.data, error);
      });
    }

    for (const ext of [".binpb", ".desc", ".protoset", ".BINPB"]) {
      test(`Validate lists the message types of a ${ext} file`, async () => {
        const f = path.join(dir, `ok${ext}`);
        await fs.copyFile(RICH, f);
        const result = await types({ protopath: f });
        assert.deepEqual(result, { ok: true, types: ["google.protobuf.Any", "google.protobuf.ListValue", "google.protobuf.Struct", "google.protobuf.Timestamp", "google.protobuf.Value", "rich.Outer", "rich.Outer.Inner", "rich.Outer.Inner.Deep", "rich.Outer.MyGroup", "rich.Outer.Result"] });
      });
    }
  });

  for (const keepCase of [false, true]) {
    // protoc writes type 11 for these fields, and protobuf.js (toDescriptor) writes type 10.
    for (const type of [10, 11]) test(`two DELIMITED fields of one type keep their own names, keepCase ${keepCase}, type ${type}`, async () => {
      const n = keepCase ? { first_detail: { id: "a" }, second_detail: { id: "b" } } : { firstDetail: { id: "a" }, secondDetail: { id: "b" } };
      const set = descriptor.FileDescriptorSet.decode(await fs.readFile(path.join(ASSETS, "descriptor", "delimited.binpb")));
      set.file[0].messageType[0].field.forEach((field) => { field.type = type; });
      const file = path.join(dir, `delimited-${type}.binpb`);
      await fs.writeFile(file, descriptor.FileDescriptorSet.encode(set).finish());
      await nr.deploy([TAB, ...pair("g", file, "Outer", keepCase, n)]);
      const out = await run("g-in", outs("g"));
      assert.deepEqual(out["g-dec-out"], n);
    });

    test(`ProtoJSON uses the json_name of the descriptor, keepCase ${keepCase}`, async () => {
      const n = { deviceId: "d1", mygroup: [{ x: "g" }], addr1: "a", Tag: "t", uid: "i", "1digit": "d", val: "s" };
      await nr.deploy([
        TAB,
        { id: "j-pf", type: "protobuf-file", protopath: RICH, watchFile: false, keepCase },
        inject("j-in", JSON.stringify(n), "json", ["j-enc"]),
        node("j-enc", "encode", { protofile: "j-pf", protoType: "rich.Outer", inputConversion: "protojson" }, ["j-dec"]),
        node("j-dec", "decode", { protofile: "j-pf", protoType: "rich.Outer", outputFormat: "protojson" }, ["j-out"]),
        debug("j-out"),
      ]);
      assert.deepEqual((await run("j-in", ["j-out"]))["j-out"], n);
    });
  }

  test("a field name that starts with a digit gives an error at load", async () => {
    const f = path.join(dir, "digit.binpb");
    await fs.writeFile(f, descriptor.FileDescriptorSet.encode({ file: [{ name: "d.proto", messageType: [{ name: "M", field: [{ name: "1bad", number: 1, label: 1, type: 5 }] }] }] }).finish());
    const m = nr.mark();
    await nr.deploy([TAB, { id: "dg-pf", type: "protobuf-file", protopath: f, watchFile: false, keepCase: true }]);
    await nr.waitFor("log", (l) => l.includes("Proto file could not be loaded") && l.includes("digit.binpb is not a usable descriptor set"), { after: m });
  });

  describe("Watch file", () => {
    // Msg { name = 1; [int32 age = 2] } as a descriptor set
    const schema = (withAge) => descriptor.FileDescriptorSet.encode({
      file: [{ name: "root.proto", messageType: [{ name: "Msg", field: [{ name: "name", number: 1, label: 1, type: 9 }, ...(withAge ? [{ name: "age", number: 2, label: 1, type: 5 }] : [])] }] }],
    }).finish();
    const BYTES = JSON.stringify([0x0a, 0x01, 0x78, 0x10, 0x05]);
    const flow = (file) => [
      TAB,
      { id: "w-pf", type: "protobuf-file", protopath: file, watchFile: true },
      inject("w-in", BYTES, "bin", ["w-dec"]),
      node("w-dec", "decode", { protofile: "w-pf", protoType: "Msg" }, ["w-out"]),
      debug("w-out"),
      node("w-catch", "catch", { scope: ["w-dec"], uncaught: false }, ["w-err"]),
      node("w-err", "debug", { active: true, tosidebar: true, complete: "error.message", targetType: "msg" }),
    ];
    const decode = async () => (await run("w-in", ["w-out"]))["w-out"];
    const reloaded = (m) => nr.waitFor("log", (l) => RELOADED.test(l), { after: m });
    const logs = (m) => nr.history(m).filter((r) => r.kind === "log").map((r) => r.data);

    test("a changed descriptor reloads, a corrupt one keeps the last good schema, a repaired one loads", async () => {
      const f = path.join(dir, "w.binpb");
      await fs.writeFile(f, schema(false));
      await nr.deploy(flow(f));
      assert.deepEqual(await decode(), { name: "x" });
      let m = nr.mark();
      await fs.writeFile(f, schema(true));
      await reloaded(m);
      assert.deepEqual(await decode(), { name: "x", age: 5 });
      m = nr.mark();
      await fs.writeFile(f, "corrupt");
      await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
      assert.deepEqual(await decode(), { name: "x", age: 5 });
      m = nr.mark();
      await fs.writeFile(f, schema(false));
      await reloaded(m);
      assert.deepEqual(await decode(), { name: "x" });
    });

    test("replacing the file by rename reloads once without an error", async () => {
      const f = path.join(dir, "ren.binpb");
      await fs.writeFile(f, schema(false));
      await nr.deploy(flow(f));
      const m = nr.mark();
      await fs.writeFile(`${f}.tmp`, schema(true));
      await fs.rename(`${f}.tmp`, f);
      await reloaded(m);
      assert.deepEqual(await decode(), { name: "x", age: 5 });
      assert.equal(logs(m).filter((l) => RELOADED.test(l)).length, 1);
      assert.deepEqual(logs(m).filter((l) => /\[error\]/.test(l)), []);
    });

    test("a descriptor that is created after the deploy loads", async () => {
      const f = path.join(dir, "late.binpb");
      const m = nr.mark();
      await nr.deploy(flow(f));
      await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
      const m2 = nr.mark();
      await fs.writeFile(f, schema(true));
      await reloaded(m2);
      assert.deepEqual(await decode(), { name: "x", age: 5 });
    });
  });
});
