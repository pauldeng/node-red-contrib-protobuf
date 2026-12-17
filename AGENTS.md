# Repository Guide for Agents and Engineers

This is the main guide for this repository. Keep it short. Change it when a command, a file, or a rule changes.

## Project

- Package: `@pauldeng/node-red-contrib-protobuf`. It is a fork of `node-red-contrib-protobuf` by w4tsn.
- Code: CommonJS Node.js package for Node-RED. The entry point is `src/index.js`.
- Versions: Node.js 24 and Node-RED 5 (see `engines` and `node-red.version` in `package.json`).
- Runtime dependency: `protobufjs`.
- User documentation: `README.md`. Release history: `CHANGELOG.md`.

## Start here

- Design: [docs/architecture.md](docs/architecture.md)
- Tests: [docs/testing.md](docs/testing.md)
- How to change the code: [docs/change-workflow.md](docs/change-workflow.md)
- Release: [docs/publishing.md](docs/publishing.md)
- Problems: [docs/troubleshooting.md](docs/troubleshooting.md)
- Where each file is: [docs/reference-map.md](docs/reference-map.md)

Each fact has one home. Option help is in the editor help of `src/nodes/*.html`. Other documents link to it.

## Commands

Run them from the repository root.

```bash
npm ci
npm run test:ci     # the tier that CI runs
npm run test:full   # the local tier: all tests, Docker, and the profile
npm run lint        # ESLint and the documentation check
```

[docs/testing.md](docs/testing.md) lists every command and focused runs.

## Rules for a change

- Write the failing test first. Put it in the right file (see [docs/change-workflow.md](docs/change-workflow.md)).
- Run `npm run test:ci` before you say that a change works. Run `npm run test:full` for a change to the editor, a package file, or a schema loader.
- A change to a dialog needs a look at the real dialog. A screenshot is enough.
- A change to the output of a node needs an entry in `test/assets/upgrade/changes.json` and in `CHANGELOG.md`.
- Never lower a coverage gate. Never add an ignore comment to pass a gate.
- Report each check that you skipped or that fails.

## Code style

- Use CommonJS (`require`, `module.exports`).
- Keep changes small and like the code near them.
- Use Node.js APIs and protobuf.js functions. Do not parse protobuf data by hand.
- Call `done(error)` to report an error. Node-RED 5 always gives `done`.
- Tests and scripts use `async` and `await`. ESLint rejects `new Promise`, `.then()`, timers, and fixed waits in `test/` and `scripts/`.
- Use ASCII text, unless a file needs more.
- Write a comment only for a reason that the code does not show.

## Protobuf rules that cause mistakes

- `msg.protobufType` replaces the **Type** field.
- Proto3 does not send a scalar that has its default value, unless the field is `optional`, or the schema is proto2 or an edition.
- Decode `longsType: "BigInt"` is exact, but `JSON.stringify` fails on it.
- Both base64 alphabets work for bytes strings. The saved field `inputBytesType` stays in flows for compatibility, and the code ignores it.
- An inline schema cannot use `import`.
- Decode and schema loading are synchronous. Do not add work that grows with the input without a reason.

## Files that stay local

Do not commit these files, unless the user asks:

- `node_modules/`, `coverage/`, `test-results/`, `playwright-report/`, `blob-report/`, `*.tgz`
- `.codegraph/`
- local planning files

## Git

- Commit only when the user asks.
- Stage only files that belong to the change. Leave other changes as they are.
- Write a short subject. In the body, write the effect on the runtime, the editor, and the documents, and the tests that you ran.
- Never push, tag, or publish without the explicit request of the owner.
- In a review, list bugs, risks, and missing tests first.

## Code search

If `.codegraph/` exists and is current, use CodeGraph for definitions, callers, and impact. Use `rg` for literal text.
