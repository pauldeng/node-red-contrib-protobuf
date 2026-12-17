# Change Workflow

Use this workflow for a change to code, tests, examples, or documents.

## Before you edit

1. Read [AGENTS.md](../AGENTS.md) and the document in `docs/` for your area.
2. Read the smallest set of source and test files.
3. Use CodeGraph for structure and `rg` for text.

## Test first

For a change in behavior, write a failing test, and see why it fails. Then change the code.

| Area | Test file |
| --- | --- |
| Encode or decode behavior and options | `test/runtime/nodes.test.js`, `defects.test.js`, `formats.test.js` |
| Schema loading and reload | `test/runtime/descriptor.test.js`, `watch.test.js`, `endpoint.test.js` |
| Examples | `test/runtime/examples.test.js` |
| Output of 2.0.2 | `test/runtime/upgrade.test.js` and `test/assets/upgrade/changes.json` |
| Dialogs and help | `test/ui/` |
| Package layout and a real install | `scripts/smoke.js`, `test/docker/protofile-real-server.test.js` |

Use `test/runtime/in-process.test.js` only for a case that a real Node-RED cannot cause. See [testing](testing.md).

A change to documents needs no behavior test. Run `npm run lint`. It runs the documentation check.

## Change

- Keep the change narrow. Do not refactor other code.
- Use protobuf.js functions, not manual parsing.
- Keep saved flows working: no saved field changes its name, its value, or its default.
- If the output of a node changes, add the case to `test/assets/upgrade/changes.json` and write the change in `CHANGELOG.md`, with the action for the user.
- If you add an option, follow the list in [architecture](architecture.md#editor).

## Verify

1. The focused test.
2. `npm run test:ci`.
3. `npm run test:full` for a change to the editor, a package file, or a schema loader.
4. `git diff --check`.

For a change to a dialog, look at the real dialog.

## Documents

- Write short sentences in simple English. One topic in each sentence. Active voice. Present tense. Use one word for one meaning.
- Each fact has one home. Link to it from other places.
- The editor help is the home of the option text. The README is for a user. `docs/` is for contributors.
- Run `npm run lint` after you change a link, a path, or a command name.

## Commit

- Commit only when the owner asks.
- Run `git status --short` before you stage. Stage only files of the change.
- Write a short subject. In the body, write the effect on the runtime, the editor, and the documents, and the checks that you ran.
- Add a line `BREAKING CHANGE:` for a change that needs action from a user.
- Another model that is not the author reviews each commit before the owner approves it.

Example:

```text
fix: report a missing required field in Convert plain object

verify() reads default values, so the node encoded a default. It now
checks toObject(message). The upgrade test lists the changed cases.
```
