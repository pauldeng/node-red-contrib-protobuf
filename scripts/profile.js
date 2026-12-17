#!/usr/bin/env node
"use strict";

// Local profile of the own code in src/ (not part of CI): `npm run profile`.
// One real Node-RED child (test/helpers/node-red.js, --expose-gc) runs every workload as
// inject -> generator -> node under test -> sink. Each workload runs twice: plain (elapsed time,
// peak RSS from /proc) and with a CPU and a sampling heap profile (inspector session in a
// "probe" Function node). Then 200 redeploys check for leaked watchers and heap.
// Exit code 1 if a limit fails. Environment: PROFILE_SCALE (default 1) scales the message counts.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const protobufjs = require("protobufjs");
const { startNodeRed } = require("../test/helpers/node-red");

const ROOT = path.resolve(__dirname, "..");
const SCALE = Number(process.env.PROFILE_SCALE ?? 1);
const ONLY = new RegExp(process.env.PROFILE_ONLY ?? ""); // run only the workloads that match; no leak check
const [REDEPLOYS, MAX_HEAP_GROWTH_MB, MAX_WATCHER_GROWTH] = [200, 10, 0]; // limits: heap after forced GC; open watchers (FSEventWrap)
const MB = 1024 * 1024;
const GENERATED = new Set(["encode", "decode", "verify", "fromObject", "toObject"]);
const SCHEMA = `syntax = "proto3";
enum Color { RED = 0; GREEN = 1; }
message Item { int64 id = 1; string name = 2; double score = 3; bytes blob = 4; repeated int32 tags = 5;
  map<string, string> attrs = 6; Color color = 7; }
message Big { repeated Item items = 1; }
${Array.from({ length: 40 }, (_, i) => `message Pad${i} { string a = 1; Item b = 2; repeated Pad${i} c = 3; }`).join("\n")}
`;

const item = (i, convert) => ({
  id: convert ? String(i) : i, name: `item-${i}`, score: i * 1.5, blob: "AAECAwQFBgcICQoLDA0ODw==",
  tags: [1, 2, 3], attrs: { a: "x", b: "y" }, color: convert ? "GREEN" : 1,
});
const big = (convert) => ({ items: Array.from({ length: 15000 }, (_, i) => item(i, convert)) });

// [name, node config, input file, messages sent, messages that reach the sink for each input]
const delimited = (output) => ({ type: "decode", protoType: "Item", delimited: true, delimitedOutput: output });
const WORKLOADS = [
  ["encode strict", { type: "encode", protoType: "Item" }, "strict.json", 20000, 1],
  ["encode convert", { type: "encode", protoType: "Item", inputConversion: "fromObject" }, "convert.json", 20000, 1],
  ["decode object", { type: "decode", protoType: "Item" }, "item.bin", 20000, 1],
  ["decode Base64Url", { type: "decode", protoType: "Item", bytesType: "Base64Url" }, "item.bin", 20000, 1],
  ["delimited messages", delimited("messages"), "frames.bin", 1, 8000],
  ["delimited array", delimited("array"), "frames.bin", 5, 1],
  ["ProtoJSON encode", { type: "encode", protoType: "Item", inputConversion: "protojson" }, "convert.json", 10000, 1],
  ["ProtoJSON decode", { type: "decode", protoType: "Item", outputFormat: "protojson" }, "item.bin", 10000, 1],
  ["encode 1 MB", { type: "encode", protoType: "Big", inputConversion: "fromObject" }, "big.json", 3, 1],
  ["decode 1 MB", { type: "decode", protoType: "Big" }, "big.bin", 10, 1],
];

// Writes the input files. The bytes come from protobuf.js itself, so they are valid input.
async function writeInputs(dir) {
  const root = protobufjs.parse(SCHEMA).root;
  const [Item, Big] = [root.lookupType("Item"), root.lookupType("Big")];
  const bin = (type, object) => type.encode(type.fromObject(object)).finish();
  const frames = new protobufjs.Writer();
  for (let i = 0; i < 8000; i++) Item.encodeDelimited(Item.fromObject(item(i, true)), frames);
  const files = {
    "schema.proto": SCHEMA, "strict.json": JSON.stringify(item(7, false)), "convert.json": JSON.stringify(item(7, true)),
    "big.json": JSON.stringify(big(true)), "frames.bin": frames.finish(), "item.bin": bin(Item, item(7, true)), "big.bin": bin(Big, big(true)),
  };
  for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(dir, name), data);
}

// The probe commands: start and stop the profilers, gc, and stat (pid, heap, open file watchers).
const PROBE = `const c = msg.payload;
if (c === "start") {
  const s = new insp.Session(); s.connect();
  await s.post("Profiler.enable"); await s.post("Profiler.setSamplingInterval", { interval: 200 });
  await s.post("Profiler.start");
  await s.post("HeapProfiler.startSampling", { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  context.set("s", s);
} else if (c === "stop") {
  const s = context.get("s");
  const cpu = (await s.post("Profiler.stop")).profile;
  const heap = (await s.post("HeapProfiler.stopSampling")).profile;
  await s.post("Profiler.disable"); await s.post("HeapProfiler.disable"); // a left-over profiler stops fs.watch events
  s.disconnect();
  await fsp.writeFile(DIR + "/cpu.json", JSON.stringify(cpu)); await fsp.writeFile(DIR + "/heap.json", JSON.stringify(heap));
} else if (c === "gc") { vm.runInThisContext("gc")(); }
const watchers = proc.getActiveResourcesInfo().filter((r) => r === "FSEventWrap").length;
return { payload: { name: "probe", pid: proc.pid, heapUsed: proc.memoryUsage().heapUsed, watchers } };`;

function flows(dir, workloads) {
  const base = { z: "tab", x: 0, y: 0 };
  const libs = (list) => list.map(([v, m]) => ({ var: v, module: `node:${m}` }));
  const fn = (id, func, next, list) => ({ id, ...base, type: "function", outputs: 1, wires: [[next]], func, libs: libs(list) });
  const out = [
    { id: "tab", type: "tab", label: "profile" },
    { id: "pf", type: "protobuf-file", sourceType: "file", protopath: path.join(dir, "schema.proto"), watchFile: true },
    { id: "dbg", ...base, type: "debug", active: true, tosidebar: true, complete: "payload", targetType: "msg", wires: [] },
    fn("probe", `const DIR = ${JSON.stringify(dir)};\n${PROBE}`, "dbg", [["fsp", "fs/promises"], ["proc", "process"], ["vm", "vm"], ["insp", "inspector/promises"]]),
  ];
  for (const cmd of ["start", "stop", "gc", "stat"]) out.push({ id: `p-${cmd}`, ...base, type: "inject", payload: cmd, payloadType: "str", props: [{ p: "payload" }], wires: [["probe"]] });
  workloads.forEach(([name, node, file, count, perInput], i) => {
    const json = file.endsWith(".json");
    out.push(
      { id: `w${i}`, ...base, type: "inject", props: [], wires: [[`g${i}`]] },
      fn(`g${i}`, `let p = await fsp.readFile(${JSON.stringify(path.join(dir, file))});${json ? " p = JSON.parse(p);" : ""}
const t0 = perf.performance.now();
for (let i = 0; i < ${count}; i++) node.send({ payload: p, t0 });
return null;`, `t${i}`, [["fsp", "fs/promises"], ["perf", "perf_hooks"]]),
      { id: `t${i}`, ...base, protofile: "pf", ...node, wires: [[`s${i}`]] },
      fn(`s${i}`, `const n = (context.get("n") || 0) + 1;
if (n < ${count * perInput}) { context.set("n", n); return null; }
context.set("n", 0);
return { payload: { name: ${JSON.stringify(name)}, ms: perf.performance.now() - msg.t0 } };`, "dbg", [["perf", "perf_hooks"]]),
    );
  });
  return out;
}

// The owner of a stack frame. The CPU profile writes file:// URLs, the heap profile writes paths.
// "harness" is this script (Function nodes, inspector, vm); the CPU split leaves it out.
const classify = ({ url, functionName }) => {
  const file = url.replace("file://", "");
  if (file.startsWith(`${ROOT}/src/`)) return "own";
  if (file.includes("/node_modules/protobufjs/") || (file === "" && GENERATED.has(functionName))) return "protobufjs";
  if (/\/node_modules\/(@node-red|node-red|lodash)\//.test(file)) return "node-red";
  return /^(Function node:|node:inspector|node:vm)/.test(file) ? "harness" : "other";
};
const where = ({ url, functionName, lineNumber }) => `${path.basename(url)}:${functionName || "(anonymous)"}:${lineNumber + 1}`;
const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);

// CPU: microseconds of self time, split by owner, and for the own functions. Heap: bytes.
function analyse(cpu, heap) {
  const nodes = new Map(cpu.nodes.map((n) => [n.id, n.callFrame]));
  const split = { own: 0, protobufjs: 0, "node-red": 0, other: 0 };
  const ownFns = new Map();
  cpu.samples.forEach((id, i) => {
    const frame = nodes.get(id);
    const kind = classify(frame);
    if (frame.functionName === "(idle)" || kind === "harness") return;
    split[kind] += cpu.timeDeltas[i];
    if (kind === "own") ownFns.set(where(frame), (ownFns.get(where(frame)) ?? 0) + cpu.timeDeltas[i]);
  });
  const alloc = { own: 0, total: 0 };
  const ownAlloc = new Map();
  for (const stack = [heap.head]; stack.length;) {
    const n = stack.pop();
    stack.push(...n.children);
    alloc.total += n.selfSize;
    if (classify(n.callFrame) === "own") {
      alloc.own += n.selfSize;
      ownAlloc.set(where(n.callFrame), (ownAlloc.get(where(n.callFrame)) ?? 0) + n.selfSize);
    }
  }
  return { split, ownFns, alloc, ownAlloc };
}

// NaN if this is not Linux.
const peakRss = async (pid) => {
  try {
    return Number((await fs.readFile(`/proc/${pid}/status`, "utf8")).match(/VmHWM:\s+(\d+)/)[1]) / 1024;
  } catch {
    return NaN;
  }
};

let nr; // the signal handler must stop it too

async function main(dir) {
  await writeInputs(dir);
  const workloads = WORKLOADS.filter(([name]) => ONLY.test(name)).map(([n, node, f, count, k]) => [n, node, f, Math.max(1, Math.round(count * SCALE)), k]);
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --expose-gc`.trim();
  nr = await startNodeRed({ settings: { functionExternalModules: true } });
  const failures = [];
  try {
    const run = async (id, name) => {
      const after = nr.mark();
      await nr.inject(id);
      return (await nr.waitFor("debug", (d) => d.msg?.name === name, { after, ms: 120_000 })).data.msg;
    };
    const deployAll = () => nr.deploy(flows(dir, workloads));
    await deployAll();
    const pid = (await run("p-stat", "probe")).pid;
    console.log(`${os.cpus()[0].model}, ${os.cpus().length} threads, Node.js ${process.version}, scale ${SCALE}`);
    console.log("workload              ms  peakRSS MB  CPU%: own protobufjs node-red other | alloc own/total | own functions by self ms");
    const measure = async (name, trigger) => {
      await trigger();
      try {
        await fs.writeFile(`/proc/${pid}/clear_refs`, "5"); // reset the peak RSS
      } catch { /* not Linux: the peak then includes the warm-up */ }
      const ms = await trigger();
      const peak = await peakRss(pid);
      await run("p-start", "probe");
      await trigger();
      await run("p-stop", "probe");
      const { split, ownFns, alloc, ownAlloc } = analyse(...(await Promise.all(["cpu", "heap"].map(async (f) => JSON.parse(await fs.readFile(path.join(dir, `${f}.json`)))))));
      const sum = Object.values(split).reduce((a, b) => a + b, 0) || 1;
      const pct = (k) => String(Math.round((100 * split[k]) / sum)).padStart(5);
      console.log(`${name.padEnd(20)} ${ms.toFixed(0).padStart(5)} ${peak.toFixed(0).padStart(9)}  ${pct("own")}${pct("protobufjs")}${pct("node-red")}${pct("other")}  ${(alloc.own / 1024).toFixed(0)} KB/${(alloc.total / MB).toFixed(1)} MB  ${top(ownFns, 3).map(([k, v]) => `${k} ${(v / 1000).toFixed(0)}`).join("; ") || "-"}`);
      if (ownAlloc.size) console.log(`${"".padEnd(20)} own allocations: ${top(ownAlloc, 2).map(([k, v]) => `${k} ${(v / 1024).toFixed(0)} KB`).join("; ")}`);
    };
    for (const [i, [name]] of workloads.entries()) await measure(name, async () => (await run(`w${i}`, name)).ms);
    // Schema reload: rewrite the file, wait for the "Reloaded" log line of the schema node.
    // A lost reload is an error: waitFor rejects.
    let n = 0;
    const reload = async () => {
      const after = nr.mark();
      const t = performance.now();
      await fs.writeFile(path.join(dir, "schema.proto"), `${SCHEMA}// ${++n}\n`);
      await nr.waitFor("log", (l) => /Reloaded\./.test(l), { after, ms: 3000 });
      return performance.now() - t;
    };
    if (ONLY.test("schema reload")) {
      await measure("schema reload", async () => {
        const times = [];
        for (let i = 0; i < 20; i++) times.push(await reload());
        return times.sort((a, b) => a - b)[10]; // the median
      });
    }
    if (process.env.PROFILE_ONLY) return failures;
    // Leak check: redeploy, then compare watchers and heap after a forced GC with the start.
    const settle = async () => (await run("p-gc", "probe"), run("p-stat", "probe"));
    const started = performance.now();
    for (let i = 0; i < 10; i++) await deployAll();
    const before = await settle();
    for (let i = 0; i < REDEPLOYS; i++) await deployAll();
    const after = await settle();
    const growth = (after.heapUsed - before.heapUsed) / MB;
    console.log(`${REDEPLOYS} redeploys in ${((performance.now() - started) / 1000).toFixed(1)} s: watchers ${before.watchers} -> ${after.watchers}, heap after GC ${(before.heapUsed / MB).toFixed(1)} -> ${(after.heapUsed / MB).toFixed(1)} MB (${growth >= 0 ? "+" : ""}${growth.toFixed(1)})`);
    if (!before.watchers) failures.push("no open watcher found");
    if (after.watchers - before.watchers > MAX_WATCHER_GROWTH) failures.push(`open watchers grew by ${after.watchers - before.watchers}`);
    if (growth > MAX_HEAP_GROWTH_MB) failures.push(`heap grew by ${growth.toFixed(1)} MB (limit ${MAX_HEAP_GROWTH_MB})`);
  } finally {
    await nr.stop();
  }
  return failures;
}

(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pb-profile-"));
  const stop = async () => {
    await nr?.stop();
    await fs.rm(dir, { recursive: true, force: true });
    process.exit(1);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const started = performance.now();
  try {
    const failures = await main(dir);
    console.log(failures.length ? `FAIL: ${failures.join("; ")}` : "PASS", `(${((performance.now() - started) / 1000).toFixed(0)} s)`);
    process.exitCode = failures.length ? 1 : 0;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
})();
