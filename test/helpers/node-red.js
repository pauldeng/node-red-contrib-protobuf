"use strict";
/* global AbortController, AbortSignal, URL, WebSocket, fetch */

// Real Node-RED child process observed only through the admin API and the editor /comms
// websocket. Rules: async/await only and no sleeps or polls; timers exist only as AbortSignal
// deadlines. Every /comms message and log line is recorded with a sequence number, so waitFor()
// checks history after a cursor first and live events second.
// The package is found at <userDir>/node_modules/@pauldeng/node-red-contrib-protobuf and the
// child runs with the userDir as its cwd, so the relative paths in the shipped examples resolve.
// By default userDir is a temporary folder with a symlink to this checkout. Pass `consumerDir`
// (a folder where the package is already installed, for example from a tarball) to use that
// folder instead; it is never deleted.
// /comms batches records for about 50 ms, so a record can arrive after mark() although
// Node-RED emitted it before. Give every node a unique id in each test.
const { spawn } = require("node:child_process");
const { EventEmitter, on, once } = require("node:events");
const { createInterface } = require("node:readline");
const { mkdir, mkdtemp, rm, symlink, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { stripVTControlCharacters } = require("node:util");

const PACKAGE_DIR = path.resolve(__dirname, "..", "..");
const PACKAGE_NAME = "@pauldeng/node-red-contrib-protobuf";

// The Debug node sends objects as JSON text. Decode only the exact formats that are JSON; keep
// the rest as they are. A parse failure never throws here: the raw string stays in `msg` and
// `decodeError` is set, and waitFor() throws it when it reaches the record.
function decodeDebug(data) {
  const format = String(data.format ?? "");
  try {
    const json =
      format === "Object" ||
      format === "error" ||
      /^array\[\d+\]$/.test(format) ||
      /Error$/.test(format);
    return json && typeof data.msg === "string"
      ? { ...data, msg: JSON.parse(data.msg) }
      : data;
  } catch (err) {
    return { ...data, decodeError: `cannot decode ${format}: ${err.message}` };
  }
}

async function startNodeRed({
  settings = {},
  timeoutMs = 30_000,
  log = false,
  consumerDir,
  redJs = require.resolve("node-red/red.js"), // the red.js to run, for example the consumer's own
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "nr-protobuf-test-"));
  const userDir = consumerDir ?? path.join(root, "user");
  const bus = new EventEmitter();
  const records = [];
  let child;
  let ws;
  let exited = false;
  let state = "running"; // "running" -> "stopping" -> "stopped"; the bus emits "stopped"
  let forced = false; // stop() needed SIGKILL
  let sentSignal; // the signal stop() sent
  let exitInfo; // { code, signal } of the child
  let earlyExit = false; // the child exited before stop() was called
  let deploying = false;
  const stopping = new AbortController(); // aborts every active waitFor() when stop() begins
  // The cursor that deploy() took before its POST. waitFor() starts there by default, so a
  // record from an earlier test in the same Node-RED process never matches.
  let deployCursor = 0;

  const record = (kind, id, data) => {
    const rec = { seq: records.length + 1, kind, id, data };
    records.push(rec);
    bus.emit("record", rec);
  };
  const mark = () => records.length;
  // The records between two cursors (`until` defaults to now): for "nothing arrived" checks.
  const history = (after = 0, until = records.length) =>
    records.slice(after, until);
  const tail = () =>
    records
      .filter((r) => r.kind === "log")
      .slice(-10)
      .map((r) => r.data)
      .join("\n");

  // kind: "debug" | "status" | "deploy" | "log". predicate(data, rec) gets the decoded payload
  // (the line for logs); rec.id is the node id for debug and status records. Resolves to the
  // matching record. Options: `after` (cursor, default the last successful deploy), `ms`
  // (deadline).
  const waitFor = async (
    kind,
    predicate = () => true,
    { after = deployCursor, ms = timeoutMs } = {},
  ) => {
    const signal = AbortSignal.any([AbortSignal.timeout(ms), stopping.signal]);
    const accept = (rec) => {
      const hit = rec.kind === kind && predicate(rec.data, rec);
      // Surface a decode failure only for the record the predicate selected.
      if (hit && rec.kind === "debug" && rec.data.decodeError) {
        throw new Error(rec.data.decodeError);
      }
      return hit;
    };
    const live = on(bus, "record", { signal }); // created first: nothing is missed
    try {
      if (exited) {
        throw new Error("Node-RED exited\n" + tail());
      }
      const seen = records.length;
      const hit = records.slice(after, seen).find(accept);
      if (hit) {
        return hit;
      }
      for await (const [rec] of live) {
        if (rec.seq > seen && accept(rec)) {
          return rec;
        }
      }
    } catch (err) {
      if (err.name === "AbortError" && stopping.signal.aborted) {
        throw new Error(`Node-RED stopped while waiting for ${kind}`, { cause: err });
      }
      if (err.name === "AbortError") {
        throw new Error(
          `timed out after ${ms} ms waiting for ${kind}\nlast logs:\n${tail()}`,
          { cause: err },
        );
      }
      throw err;
    } finally {
      await live.return(); // detach the listener on every path
    }
  };

  // Sends `signalName` to the child and waits up to `ms` for its exit. The iterator exists
  // before the kill, so the event cannot be missed. Returns false on the deadline.
  const exitWithin = async (signalName, ms) => {
    const exits = on(child, "exit", { signal: AbortSignal.timeout(ms) });
    try {
      sentSignal = signalName;
      child.kill(signalName);
      for await (const _ of exits) {
        return true;
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        throw err;
      }
    } finally {
      await exits.return();
    }
    return false;
  };

  // Idempotent. A second caller waits for the first with the "stopped" event. Active waitFor()
  // calls end at once. Throws after the cleanup if the child needed SIGKILL or crashed.
  const stop = async () => {
    if (state === "stopping") {
      await once(bus, "stopped", { signal: AbortSignal.timeout(40_000) });
    } else if (state === "running") {
      state = "stopping";
      earlyExit = exited && exitInfo !== undefined;
      stopping.abort();
      try {
        ws?.close();
        if (child && !exited) {
          // Node-RED waits up to 15 s for nodes to close; allow 20 s before SIGKILL.
          if (!(await exitWithin("SIGTERM", 20_000))) {
            forced = true;
            await exitWithin("SIGKILL", 5_000);
          }
        }
      } finally {
        await rm(root, { recursive: true, force: true });
        state = "stopped";
        bus.emit("stopped");
      }
    }
    if (forced) {
      throw new Error("Node-RED ignored SIGTERM and was killed");
    }
    // A clean stop exits with 0, or by the signal stop() sent. Anything else is a crash.
    const badSignal = exitInfo?.signal && exitInfo.signal !== sentSignal;
    if (
      earlyExit ||
      badSignal ||
      (exitInfo && exitInfo.code !== null && exitInfo.code !== 0)
    ) {
      throw new Error(
        `Node-RED exited unexpectedly (${exitInfo.code ?? exitInfo.signal})\n${tail()}`,
      );
    }
  };

  try {
    if (!consumerDir) {
      await mkdir(path.join(userDir, "node_modules", "@pauldeng"), {
        recursive: true,
      });
      await symlink(
        PACKAGE_DIR,
        path.join(userDir, "node_modules", PACKAGE_NAME),
        "dir",
      );
    }
    const settingsFile = path.join(root, "settings.js");
    await writeFile(
      settingsFile,
      `module.exports = ${JSON.stringify({
        uiPort: 0,
        uiHost: "127.0.0.1",
        userDir,
        flowFile: "flows.json",
        credentialSecret: "test-secret",
        editorTheme: { tours: false, projects: { enabled: false } },
        telemetry: { enabled: false },
        debugMaxLength: 1_000_000,
        logging: { console: { level: "debug", metrics: false, audit: false } },
        ...settings,
      })};\n`,
    );
    child = spawn(
      process.execPath,
      [redJs, "-u", userDir, "-s", settingsFile],
      { cwd: userDir, stdio: ["ignore", "pipe", "pipe"], env: childEnv() },
    );
    child.on("error", (err) => {
      exited = true; // spawn failed: no "exit" event follows
      if (bus.listenerCount("error") > 0) {
        bus.emit("error", err);
      }
    });
    child.on("exit", (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      if (state === "running" && bus.listenerCount("error") > 0) {
        bus.emit(
          "error",
          new Error(`Node-RED exited (${code ?? signal})\n${tail()}`),
        );
      }
    });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        if (log) {
          console.log(`[node-red] ${line}`);
        }
        // Plain text, so a FORCE_COLOR escape cannot hide a level or a stack frame.
        record("log", undefined, stripVTControlCharacters(line));
      });
    }

    const listening = await waitFor("log", (l) =>
      /Server now running at http/.test(l),
    );
    const base = new URL(listening.data.match(/https?:\/\/\S+/)[0]).origin;
    await waitFor("log", (l) => /Started flows/.test(l));

    ws = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/comms`);
    ws.addEventListener("message", (ev) => {
      const items = JSON.parse(ev.data);
      for (const { topic, data } of Array.isArray(items) ? items : [items]) {
        if (topic === "debug") {
          record("debug", data.id, decodeDebug(data));
        } else if (topic === "notification/runtime-deploy") {
          record("deploy", undefined, data);
        } else if (topic?.startsWith("status/")) {
          record("status", topic.slice(7), data);
        }
      }
    });
    await once(ws, "open", { signal: AbortSignal.timeout(timeoutMs) });
    for (const topic of ["debug", "status/#", "notification/runtime-deploy"]) {
      ws.send(JSON.stringify({ subscribe: topic }));
    }
    // Node-RED replays the retained startup revision on subscribe. Take it now, so a later
    // deploy() cannot mistake it for its own.
    await waitFor("deploy");

    const api = async (method, route, body, headers = {}, ms = timeoutMs) => {
      const res = await fetch(base + route, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(ms),
      });
      if (!res.ok) {
        throw new Error(
          `${method} ${route} -> ${res.status} ${await res.text()}`,
        );
      }
      return res.headers.get("content-type")?.includes("json")
        ? res.json()
        : res.text();
    };
    // One deploy at a time: overlapping calls reject. Done when, after the POST, Node-RED logs
    // that the flows started AND announces the revision that POST /flows returned. Missing node
    // types fail fast.
    const STARTED = /Started (flows|modified flows|modified nodes)/;
    const MISSING =
      /Waiting for missing types to be registered|Missing node modules:/;
    const deploy = async (flows, type = "full") => {
      if (deploying) {
        throw new Error(
          "deploy() is already running; await it before the next call",
        );
      }
      deploying = true;
      try {
        const after = mark();
        const { rev } = await api(
          "POST",
          "/flows",
          { flows },
          {
            "Node-RED-Deployment-Type": type,
            "Node-RED-API-Version": "v2", // v2 returns { rev }
          },
        );
        const line = await waitFor(
          "log",
          (l) => STARTED.test(l) || MISSING.test(l),
          { after },
        );
        if (MISSING.test(line.data)) {
          throw new Error(`deploy failed: ${line.data}`);
        }
        await waitFor("deploy", (d) => d.revision === rev, { after });
        deployCursor = after;
      } finally {
        deploying = false;
      }
    };
    const inject = (nodeId) => api("POST", `/inject/${nodeId}`);

    return {
      base,
      userDir,
      api,
      deploy,
      inject,
      mark,
      history,
      waitFor,
      stop,
    };
  } catch (err) {
    try {
      await stop();
    } catch {
      // the startup error is the one to report
    }
    throw err;
  }
}

// The child's environment: only the names a Node-RED child needs. An allowlist, because a secret
// can hide under any name.
const CHILD_ENV =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|CI|FORCE_COLOR|NO_COLOR|SystemRoot|NODE_V8_COVERAGE|NODE_OPTIONS|NODE_EXTRA_CA_CERTS)$/;
function childEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => CHILD_ENV.test(name)),
  );
}

module.exports = { childEnv, startNodeRed };
