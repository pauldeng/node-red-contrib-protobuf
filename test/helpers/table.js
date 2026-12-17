"use strict";

// Table-driven cases for the encode and decode nodes, in one real Node-RED process. Each case
// has its own nodes, a Catch node and two Complete nodes (one for the last node, one for the
// earlier nodes of a chain). Complete fires when a node calls done() without an error, and Catch
// when it calls done(error). A case is over when every output is shown and every node has
// completed once per input, or when Catch fired: then everything that the nodes did for the
// input (sends, warnings, status) has been recorded. /comms can split these records into
// several messages, so the table waits for all of them before it compares anything.
// Case fields:
//   id        unique
//   node      "encode", "decode", or a chain such as "encode>decode" (the config applies to every
//             node of the chain, and each node ignores the keys that are not its own)
//   config    node settings
//   type      protoType (default: the case has none, so msg.protobufType must give it)
//   payload   { vt, v } for the inject node; none for an undefined payload
//   func      code of a function node before the first node (optional)
//   inputs    how many messages reach the first node (default 1, more when func sends several)
//   protobufType  msg.protobufType (optional)
//   out       output payloads: hex of a Buffer, a string, else the object as JSON text. The type
//             of the Debug record must fit the last node: Buffer for encode, string for decode with
//             Text Format output (else object, or array with delimitedOutput).
//   caught, warned  texts (string or RegExp)
//   status    the last status of the last node ({ fill, text })
//   statuses  all status texts of the last node, in order (optional)
// Lists default to empty. `pf(c)` is the id of the protobuf-file node of a case.
const { after, before, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { startNodeRed } = require("./node-red.js");

// What the Debug node reports as the format of the payload that the last node sends.
function outputFormat({ node, config }) {
  if (node.split(">").at(-1) === "encode") return /^buffer\[\d+\]$/;
  return config?.outputFormat === "textformat" && config.delimitedOutput !== "array" ? /^string\[\d+\]$/ : /^(Object|array\[\d+\])$/;
}

function matches(actual, wanted = []) {
  assert.equal(actual.length, wanted.length, `expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`);
  wanted.forEach((w, i) => (w instanceof RegExp ? assert.match(actual[i], w) : assert.equal(actual[i], w)));
}

function defineTable(title, { configs, cases, pf }) {
  const chain = (c) => c.node.split(">").map((type, i) => ({ type, id: i ? `${c.id}-${i}` : c.id }));
  describe(title, () => {
    let nr;
    before(async () => {
      const flows = [...configs];
      for (const c of cases) {
        const props = [];
        if (c.payload) props.push({ p: "payload", v: c.payload.v, vt: c.payload.vt });
        if (c.protobufType !== undefined) props.push({ p: "protobufType", v: c.protobufType, vt: "str" });
        const nodes = chain(c);
        flows.push(
          { id: `${c.id}-in`, type: "inject", z: "tab", props, wires: [[c.func ? `${c.id}-func` : c.id]] },
          ...(c.func ? [{ id: `${c.id}-func`, type: "function", z: "tab", func: c.func, outputs: 1, wires: [[c.id]] }] : []),
          ...nodes.map(({ type, id }, i) => ({
            id,
            type,
            z: "tab",
            protofile: pf(c),
            protoType: c.type,
            ...c.config,
            wires: [[nodes[i + 1]?.id ?? `${c.id}-out`]],
          })),
          { id: `${c.id}-catch`, type: "catch", z: "tab", scope: nodes.map((n) => n.id), wires: [[`${c.id}-err`]] },
          { id: `${c.id}-complete`, type: "complete", z: "tab", scope: [nodes.at(-1).id], wires: [[`${c.id}-done`]] },
          ...(nodes.length > 1 ? [{ id: `${c.id}-complete-early`, type: "complete", z: "tab", scope: nodes.slice(0, -1).map((n) => n.id), wires: [[`${c.id}-early`]] }] : []),
          { id: `${c.id}-out`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
          { id: `${c.id}-err`, type: "debug", z: "tab", complete: "error.message", targetType: "msg", tosidebar: true, wires: [] },
          { id: `${c.id}-done`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
          { id: `${c.id}-early`, type: "debug", z: "tab", complete: "payload", targetType: "msg", tosidebar: true, wires: [] },
        );
      }
      nr = await startNodeRed();
      await nr.deploy([{ id: "tab", type: "tab", label: title }, ...flows]);
    });
    after(async () => {
      await nr.stop();
    });

    for (const c of cases) {
      it(c.id, async () => {
        const start = nr.mark();
        await nr.inject(`${c.id}-in`);
        const ids = chain(c).map((n) => n.id);
        const inputs = c.inputs ?? 1;
        const count = Object.fromEntries(["out", "err", "finished", "early"].map((k) => [k, 0]));
        const over = (d) => {
          const key = { [`${c.id}-out`]: "out", [`${c.id}-err`]: "err", [`${c.id}-done`]: "finished", [`${c.id}-early`]: "early" }[d.id];
          if (key) count[key]++;
          const completed = count.finished >= inputs && count.early >= (ids.length > 1 ? inputs : 0);
          return count.out >= (c.out?.length ?? 0) && (count.err > 0 || completed);
        };
        await nr.waitFor("debug", over, { after: start });
        const seen = nr.history(start);
        const debugs = (id) => seen.filter((r) => r.kind === "debug" && r.data.id === id).map((r) => r.data);
        const format = outputFormat(c);
        for (const d of debugs(`${c.id}-out`)) assert.match(d.format, format, `${c.id}: wrong payload type`);
        matches(debugs(`${c.id}-out`).map((d) => (typeof d.msg === "string" ? d.msg : JSON.stringify(d.msg))), c.out);
        matches(debugs(`${c.id}-err`).map((d) => d.msg), c.caught);
        matches(ids.flatMap(debugs).filter((d) => d.level === 30).map((d) => d.msg), c.warned);
        // Since the deploy, so that a status set when the node starts is seen too.
        const statuses = nr.history(0).filter((r) => r.kind === "status" && r.id === ids.at(-1)).map((r) => r.data);
        const last = statuses.at(-1);
        assert.deepEqual(last && { fill: last.fill, text: last.text }, c.status);
        if (c.statuses) assert.deepEqual(statuses.map((s) => s.text), c.statuses);
      });
    }
  });
}

module.exports = { defineTable };
