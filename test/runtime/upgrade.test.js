"use strict";
// A6: saved flows of 2.0.2 (captured with protobufjs 8.7.0 in test/assets/upgrade/expected.json)
// behave the same now, except for the cases in changes.json. Each change names its cause.
const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startNodeRed } = require("../helpers/node-red");

const ASSETS = path.resolve(__dirname, "..", "assets");
const DIR = path.join(ASSETS, "upgrade");
const read = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name), "utf8"));
const expected = read("expected.json").cases;
const changes = read("changes.json");
const FIELDS = ["outputs", "caught", "catchFired", "logged", "status"];

// The expectation of a case: the 2.0.2 record, with the listed changes applied.
function wanted(id) {
  const { reason, ...fields } = changes[id] ?? {};
  if (changes[id]) {
    assert.ok(reason && Object.keys(fields).length, `${id}: a change needs a reason and fields`);
    for (const key of Object.keys(fields)) {
      assert.ok(FIELDS.includes(key), `${id}: unknown field ${key}`);
      assert.notDeepEqual(fields[key], expected[id][key], `${id}.${key} is listed as changed but equals 2.0.2`);
    }
  }
  return Object.fromEntries(FIELDS.map((key) => [key, fields[key] ?? expected[id][key]]));
}

function suite(file) {
  const ids = Object.keys(expected).filter((id) => expected[id].file === file);
  describe(file, () => {
    let nr;
    before(async () => {
      nr = await startNodeRed();
      await nr.deploy(JSON.parse(fs.readFileSync(path.join(DIR, file), "utf8").replaceAll("__ASSETS__", ASSETS)));
    });
    after(async () => {
      await nr?.stop();
    });
    for (const id of ids) {
      test(id, async () => {
        const norm = (text) => String(text).replaceAll(ASSETS, "__ASSETS__").replaceAll(nr.userDir, "__USERDIR__");
        const { input } = expected[id];
        const m = nr.mark();
        await nr.api("POST", `/case/${id}`, { payload: input.payload, protobufType: input.protobufType });
        const mine = (d) => d.id === "dbg:all" && d.msg.case === id;
        await nr.waitFor("debug", (d) => mine(d) && ["complete", "catch"].includes(d.msg.kind), { after: m });
        // The fence request returns after the earlier asynchronous deliveries.
        const f = nr.mark();
        await nr.api("POST", "/case/fence", {});
        await nr.waitFor("debug", (d) => d.id === "dbg:all" && d.msg.kind === "fence", { after: f });
        const recs = nr.history(m);
        const caught = recs.filter((r) => r.kind === "debug" && mine(r.data) && r.data.msg.kind === "catch").map((r) => norm(r.data.msg.text));
        const actual = {
          outputs: recs.filter((r) => r.kind === "debug" && mine(r.data) && r.data.msg.kind === "out").map((r) => ({ payload: r.data.msg.payload, props: r.data.msg.props })),
          caught,
          catchFired: caught.length > 0,
          logged: recs.filter((r) => r.kind === "debug" && r.data.id === `${id}:node`).map((r) => ({ level: r.data.level === 30 ? "warn" : r.data.level === 20 ? "error" : r.data.level, text: norm(r.data.msg) })),
          status: recs.filter((r) => r.kind === "status" && r.id === `${id}:node`).map((r) => (r.data.text === undefined ? { cleared: true } : { fill: r.data.fill, shape: r.data.shape, text: r.data.text })),
        };
        assert.deepStrictEqual(actual, wanted(id));
      });
    }
  });
}

suite("flow-2.0.2.json");
suite("flow-legacy.json");

test("changes.json lists only known cases", () => {
  for (const id of Object.keys(changes)) {
    assert.ok(expected[id], `${id} is not in expected.json`);
  }
});
