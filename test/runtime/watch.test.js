"use strict";
// The schema node watches the real files that its load tried, in real Node-RED.
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { startNodeRed } = require("../helpers/node-red");

const TAB = { id: "tab:w", type: "tab", label: "watch" };
const RELOADED = /Protobuf file changed on disk\. Reloaded\./;
const NOT_LOADED = /Proto file could not be loaded/;
// name = "x" (field 1), age = 5 (field 2); the first schema has no age field
const BYTES = JSON.stringify([0x0a, 0x01, 0x78, 0x10, 0x05]);

// A schema node with a decode node behind it. Each inject gives a decoded object or an error text.
function flow(protopath, watchFile = true, suffix = "", bytes = BYTES) {
  return [
    TAB,
    { id: `pf:${suffix}`, type: "protobuf-file", name: `schema${suffix}`, sourceType: "file", protopath, watchFile },
    { id: `inj:${suffix}`, type: "inject", z: TAB.id, name: "", props: [{ p: "payload" }], payload: bytes, payloadType: "bin", once: false, x: 0, y: 0, wires: [[`dec:${suffix}`]] },
    { id: `dec:${suffix}`, type: "decode", z: TAB.id, name: "", protofile: `pf:${suffix}`, protoType: "Msg", x: 0, y: 0, wires: [[`out:${suffix}`]] },
    { id: `out:${suffix}`, type: "debug", z: TAB.id, name: "", active: true, tosidebar: true, complete: "payload", targetType: "msg", x: 0, y: 0, wires: [] },
    { id: `catch:${suffix}`, type: "catch", z: TAB.id, name: "", scope: [`dec:${suffix}`], uncaught: false, x: 0, y: 0, wires: [[`err:${suffix}`]] },
    { id: `err:${suffix}`, type: "debug", z: TAB.id, name: "", active: true, tosidebar: true, complete: "error.message", targetType: "msg", x: 0, y: 0, wires: [] },
  ];
}

describe("schema file watching", () => {
  let nr;
  let dir;
  before(async () => {
    nr = await startNodeRed();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pb-watch-"));
  });
  after(async () => {
    try {
      await nr?.stop();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  const write = (name, text) => fs.writeFile(path.join(dir, name), text);
  const logs = (since) => nr.history(since).filter((r) => r.kind === "log").map((r) => r.data);
  const reloaded = (since) => nr.waitFor("log", (l) => RELOADED.test(l), { after: since });
  // The decode result (an object) or the error text of the Catch node.
  const decode = async (suffix = "") => {
    const m = nr.mark();
    await nr.inject(`inj:${suffix}`);
    const rec = await nr.waitFor("debug", (d) => d.id === `out:${suffix}` || d.id === `err:${suffix}`, { after: m });
    return rec.data.msg;
  };

  test("a schema that imports a bundled Google type reloads after an edit, with no ENOENT", async () => {
    const schema = (extra) => `syntax = "proto3";\nimport "google/protobuf/timestamp.proto";\nmessage Msg { string name = 1; google.protobuf.Timestamp t = 3; ${extra} }\n`;
    await write("bundled.proto", schema(""));
    await nr.deploy(flow(path.join(dir, "bundled.proto"), true, "b"));
    assert.deepEqual(await decode("b"), { name: "x" });
    const m = nr.mark();
    await write("bundled.proto", schema("int32 age = 2;"));
    await reloaded(m);
    assert.deepEqual(await decode("b"), { name: "x", age: 5 });
    assert.deepEqual(logs(0).filter((l) => /ENOENT/.test(l)), []);
  });

  test("a real import file next to a bundled import is still watched", async () => {
    await write("dep.proto", 'syntax = "proto3";\nmessage Dep { string d = 1; }\n');
    const main = (extra) => `syntax = "proto3";\nimport "google/protobuf/any.proto";\nimport "dep.proto";\nmessage Msg { string name = 1; Dep d = 3; ${extra} }\n`;
    await write("main.proto", main(""));
    // name = "x", and d = { d: "y", age: 5 }: only the changed import has the field age
    await nr.deploy(flow(path.join(dir, "main.proto"), true, "m", JSON.stringify([0x0a, 0x01, 0x78, 0x1a, 0x05, 0x0a, 0x01, 0x79, 0x10, 0x05])));
    assert.deepEqual(await decode("m"), { name: "x", d: { d: "y" } });
    const m = nr.mark();
    await write("dep.proto", 'syntax = "proto3";\nmessage Dep { string d = 1; int32 age = 2; }\n');
    await reloaded(m);
    assert.deepEqual(logs(m).filter((l) => /ENOENT/.test(l)), []);
    assert.deepEqual(await decode("m"), { name: "x", d: { d: "y", age: 5 } });
  });

  test("a schema file that is created after the deploy loads", async () => {
    const file = path.join(dir, "late.proto");
    const m = nr.mark();
    await nr.deploy(flow(file, true, "l"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    assert.match(await decode("l"), /No \.proto types loaded/);
    const m2 = nr.mark();
    await write("late.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("l"), { name: "x", age: 5 });
  });

  test("an import that is created after the deploy loads", async () => {
    await write("top.proto", 'syntax = "proto3";\nimport "later.proto";\nmessage Msg { string name = 1; Later l = 3; }\n');
    const m = nr.mark();
    await nr.deploy(flow(path.join(dir, "top.proto"), true, "i"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    const m2 = nr.mark();
    await write("later.proto", 'syntax = "proto3";\nmessage Later { int32 v = 1; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("i"), { name: "x" });
  });

  test("a broken file keeps the last good schema, and a repaired file loads", async () => {
    const file = path.join(dir, "fix.proto");
    await write("fix.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; }\n');
    await nr.deploy(flow(file, true, "f"));
    assert.deepEqual(await decode("f"), { name: "x" });
    const m = nr.mark();
    await write("fix.proto", "syntax = \"proto3\";\nmessage Msg { string name = 1; int32 age = ");
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    assert.deepEqual(await decode("f"), { name: "x" });
    assert.equal(logs(m).filter((l) => RELOADED.test(l)).length, 0, "a failed reload is not logged as a success");
    const m2 = nr.mark();
    await write("fix.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("f"), { name: "x", age: 5 });
  });

  test("removing an import line repairs a schema whose import is absent at deploy", async () => {
    await write("r1.proto", 'syntax = "proto3";\nimport "gone1.proto";\nmessage Msg { string name = 1; }\n');
    const m = nr.mark();
    await nr.deploy(flow(path.join(dir, "r1.proto"), true, "r1"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    const m2 = nr.mark();
    await write("r1.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("r1"), { name: "x", age: 5 });
  });

  test("an import that appears in the folder of the first file repairs the schema", async () => {
    await fs.mkdir(path.join(dir, "late", "sub"), { recursive: true });
    await write("late/sub/a1.proto", 'syntax = "proto3";\nimport "late.proto";\nmessage A { Late late = 1; }\n');
    await write("late/r3.proto", 'syntax = "proto3";\nimport "sub/a1.proto";\nmessage Msg { string name = 1; int32 age = 2; A a = 3; }\n');
    const m = nr.mark();
    await nr.deploy(flow(path.join(dir, "late", "r3.proto"), true, "r3"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    const m2 = nr.mark();
    await write("late/late.proto", 'syntax = "proto3";\nmessage Late { int32 v = 1; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("r3"), { name: "x", age: 5 });
  });

  test("an import that is deleted after a good load: one error per event, last good schema kept, removing the import line repairs", async () => {
    await write("gone2.proto", 'syntax = "proto3";\nmessage Gone { int32 v = 1; }\n');
    await write("r2.proto", 'syntax = "proto3";\nimport "gone2.proto";\nmessage Msg { string name = 1; Gone g = 3; }\n');
    await nr.deploy(flow(path.join(dir, "r2.proto"), true, "r2"));
    assert.deepEqual(await decode("r2"), { name: "x" });
    const m = nr.mark();
    await fs.rm(path.join(dir, "gone2.proto"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    assert.deepEqual(await decode("r2"), { name: "x" });
    const m2 = nr.mark();
    await write("r2.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("r2"), { name: "x", age: 5 });
    // One event for the delete gave one error, and the repair gave no error: no loop.
    assert.equal(logs(m).filter((l) => NOT_LOADED.test(l)).length, 1);
  });

  test("replacing a file by rename (as editors do) reloads once without an error", async () => {
    await write("ren.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; }\n');
    await nr.deploy(flow(path.join(dir, "ren.proto"), true, "rn"));
    const m = nr.mark();
    await write("ren.proto.tmp", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await fs.rename(path.join(dir, "ren.proto.tmp"), path.join(dir, "ren.proto"));
    await reloaded(m);
    assert.deepEqual(await decode("rn"), { name: "x", age: 5 });
    const seen = logs(m);
    assert.equal(seen.filter((l) => RELOADED.test(l)).length, 1);
    assert.deepEqual(seen.filter((l) => /\[error\]/.test(l)), []);
  });

  test("two configured files: a change to either one reloads", async () => {
    await write("one.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; }\n');
    await write("two.proto", 'syntax = "proto3";\nmessage Aux { int32 v = 1; }\n');
    await nr.deploy(flow(`${path.join(dir, "one.proto")},${path.join(dir, "two.proto")}`, true, "mf"));
    assert.deepEqual(await decode("mf"), { name: "x" });
    const m = nr.mark();
    await write("two.proto", 'syntax = "proto3";\nmessage Aux { int32 v = 1; int32 w = 2; }\n');
    await reloaded(m);
    const m2 = nr.mark();
    await write("one.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; int32 age = 2; }\n');
    await reloaded(m2);
    assert.deepEqual(await decode("mf"), { name: "x", age: 5 });
  });

  test("Watch file off registers no watcher", { skip: process.platform !== "linux" }, async () => {
    // Method: see the redeploy test below. A file that is not watched adds no inotify watch.
    const pid = await findPid(nr.userDir);
    await write("off.proto", 'syntax = "proto3";\nmessage Msg { string name = 1; }\n');
    await nr.deploy([TAB]);
    const empty = await inotifyWatches(pid);
    await nr.deploy(flow(path.join(dir, "off.proto"), false, "o"));
    assert.deepEqual(await decode("o"), { name: "x" });
    assert.equal(await inotifyWatches(pid), empty);
    await nr.deploy(flow(path.join(dir, "off.proto"), true, "o"));
    assert.ok((await inotifyWatches(pid)) > empty, "the method sees a watcher");
  });

  test("a missing folder logs the load error, one watch error, and the node stays usable", async () => {
    const m = nr.mark();
    await nr.deploy(flow(path.join(dir, "no-such-folder", "x.proto"), true, "d"));
    await nr.waitFor("log", (l) => NOT_LOADED.test(l), { after: m });
    assert.match(await decode("d"), /No \.proto types loaded/);
    const errors = logs(m).filter((l) => /Error when trying to watch/.test(l));
    assert.equal(errors.length, 1, errors.join("\n"));
  });

  test("20 redeploys leave no extra watchers", { skip: process.platform !== "linux" }, async () => {
    // Method: Node-RED watches folders with inotify. Each watched folder is one watch
    // ("inotify wd:" line) in /proc/<pid>/fdinfo of the Node-RED process. A leaked watcher keeps
    // its watch, so the count after an empty deploy must return to the start value.
    const pid = await findPid(nr.userDir);
    const dirs = [path.join(dir, "w1"), path.join(dir, "w2")];
    for (const d of dirs) {
      await fs.mkdir(d, { recursive: true });
      await fs.writeFile(path.join(d, "a.proto"), 'syntax = "proto3";\nimport "google/protobuf/any.proto";\nmessage Msg { string name = 1; }\n');
    }
    const flows = [...flow(path.join(dirs[0], "a.proto"), true, "1"), ...flow(path.join(dirs[1], "a.proto"), true, "2").filter((n) => n.id !== TAB.id)];
    await nr.deploy([TAB]);
    const empty = await inotifyWatches(pid);
    await nr.deploy(flows);
    const first = await inotifyWatches(pid);
    assert.ok(first > empty, "the method sees the watchers");
    for (let i = 0; i < 20; i++) {
      await nr.deploy(flows);
    }
    assert.equal(await inotifyWatches(pid), first);
    await nr.deploy([TAB]);
    assert.equal(await inotifyWatches(pid), empty);
  });
});

// The target of a link, or "" if the process or file descriptor is gone or not ours.
async function link(file) {
  try {
    return await fs.readlink(file);
  } catch {
    return "";
  }
}

// Node-RED renames its process, so the command line is no help. The harness starts it with the user folder as its cwd.
async function findPid(userDir) {
  for (const name of await fs.readdir("/proc")) {
    if (/^\d+$/.test(name) && (await link(`/proc/${name}/cwd`)) === userDir) return name;
  }
  throw new Error("Node-RED process not found");
}

async function inotifyWatches(pid) {
  let count = 0;
  for (const fd of await fs.readdir(`/proc/${pid}/fd`)) {
    if ((await link(`/proc/${pid}/fd/${fd}`)) !== "anon_inode:inotify") continue;
    const info = await fs.readFile(`/proc/${pid}/fdinfo/${fd}`, "utf8");
    count += info.split("\n").filter((line) => line.startsWith("inotify wd:")).length;
  }
  return count;
}
