# Testing

Tests run in a real Node-RED process. The helper `test/helpers/node-red.js` starts Node-RED, deploys flows, injects messages, and reads the debug and status events from the admin API. A test never uses a fake of the own code.

## Two tiers

| Tier | Command | Content |
| --- | --- | --- |
| CI | `npm run test:ci` | Lint and the documentation check. All runtime tests with the coverage gate. One editor test (example 09). The editor coverage report. The smoke test of the packed file. |
| Local | `npm run test:full` | The CI tier, all editor tests with the editor gate, the Docker suite, and the profile. |

CI runs `test:ci` on Node.js 24 and 26. A second CI job runs `npm run test:ui` and `npm run test:docker`. A release runs `test:ci` and `test:pack`.

## Commands

| Command | Task |
| --- | --- |
| `npm test` | The runtime tests in `test/runtime/` with `node:test`. |
| `npm run coverage` | `npm test` under `c8`. It fails below the gates in `.c8rc.json`. |
| `npm run lint` | ESLint, and `scripts/check-docs.js`. |
| `npm run test:ui` | All Playwright editor tests in `test/ui/`. |
| `npm run test:smoke` | Packs the package, installs it with Node-RED into an empty folder, and runs example 09. |
| `npm run test:pack` | Checks the list of packed files. No protoc, no test, no file above 512 KB. |
| `npm run test:docker` | The packed package in a Docker container with no network. |
| `npm run profile` | CPU, memory, and a leak check of the own code. It takes about 35 seconds. |
| `npm run update:protobufjs-fixtures` | Copies the `.proto` test data of the installed protobuf.js version. |

Focused runs:

```bash
node --test --test-name-pattern "ProtoJSON" test/runtime/conformance.test.js
npx playwright test test/ui/formats.spec.js
```

## Coverage gates

- Runtime: `c8` measures `src/` in every child process. The values are in `.c8rc.json`. `test:ci` and `test:full` fail below them.
- Editor: Chromium measures the three scripts in `src/nodes/*.html`. `scripts/check-editor-coverage.js 80` in `test:full` fails below 80 percent of the lines in a file. `test:ci` only prints the values. A missing report always fails.
- A gate can only rise. If a change lowers a value, add a test. Do not add an ignore comment.

## What stays in process, and why

`test/runtime/in-process.test.js` calls the code directly. Each case has a reason at the top of the file. These reasons hold:

- A real Node-RED cannot cause or observe the condition: the package `main` entry, the debounce timer, a change between two steps of a reload, an `fs.watch` error from the operating system.
- The test checks only the speed of a cache.
- The test needs an exact clock or an exact moment.

Everything else runs in a real Node-RED. The Docker suite uses the same helper. Before you delete a test, name the test that covers it. Break the code, and see that this test fails.

## Test data

- `test/assets/protobuf-conformance/`: the official samples of the protobuf project, with the results of `protoc` and of Google's Python library. `test/runtime/conformance.test.js` sends all of them through real nodes: the valid samples in both directions, and the invalid samples that the nodes must refuse. See `test/assets/protobuf-conformance/README.md`.
- Use an official sample, with its URL in a comment, for each new example, document, or conversion test. Write your own schema only for a condition that the official schemas do not have, such as a required field in edition 2026 or a broken file.
- `test/assets/`: other schemas. `edition2026.binpb` is the descriptor that protoc 37 made from `edition2026.proto`. Its golden bytes, also from protoc, are in `test/helpers/edition2026-golden.js`.
- `test/assets/protobufjs-tests-data/`: the `.proto` files of the installed protobuf.js tag. Some files are invalid on purpose. The tests assert their errors.
- `test/assets/upgrade/`: the output of the published 2.0.2 for 84 cases, in `expected.json`. `test/runtime/upgrade.test.js` deploys the saved flows again and compares each case with `expected.json` plus `changes.json`. The match is exact. Each intended change needs an entry in `changes.json` with a reason. An entry that equals 2.0.2 fails. See `test/assets/upgrade/README.md`.

## Editor tests

The tests in `test/ui/` control the real editor: import, edit a dialog, Deploy, Inject, and read the debug sidebar. Use real `.proto` files. For a change in layout, look at the dialog or a screenshot. Check that the labels fit, that controls keep their values, and that the help matches the code.

## Docker suite

`npm run test:docker` runs `scripts/run-docker-tests.js`. It first runs `scripts/ensure-docker-ubuntu.sh`, which checks Docker. On Ubuntu 22.04, 24.04, and 26.04 it installs Docker CE with apt if Docker is absent. On other systems you install Docker yourself.

The runner uses `docker`, or `sudo -n docker` if needed. The image is `node:<your Node.js version>-alpine`. Set `NODE_DOCKER_IMAGE` to change it. The checkout is mounted read-only, and the container has no network. The suite packs the package and installs it in a clean folder. It starts Node-RED, runs an encode and decode flow with a packaged schema, and calls the Validate route.

## Async style

ESLint rejects `new Promise`, `.then()`, `.catch()`, timers, `waitForTimeout`, and a name `done` in `test/` and `scripts/`. Wait for an event with `node:events`, or set a deadline with `AbortSignal.timeout()`.
