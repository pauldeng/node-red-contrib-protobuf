# Reference Map

Use this map to find the smallest file for a change.

## Package

- `package.json`: metadata, packed file list (`files`), scripts, Node-RED node map, version limits.
- `src/index.js`: registers the node constructors.
- `README.md`: user guide. `CHANGELOG.md`: release history and upgrade actions. Both ship in the package.
- `LICENSE`: BSD 3-Clause.

## Runtime

- `src/nodes/protofile.js`: schema loading, descriptor files, reload, the Validate route.
- `src/nodes/encode.js`: encode.
- `src/nodes/decode.js`: decode.
- `src/lib/message-type.js`: status, type lookup, and type checks that encode and decode share.

## Editor

- `src/nodes/protofile.html`, `encode.html`, `decode.html`: dialog, defaults, and help of each node. The help is the home of the option text.

## Examples

- `examples/*.json`: flows for the import menu. The file name is the menu text.
- `examples/protos/`: the schemas of the flows. They are exact copies of the official test schemas of protobuf v37.0, with their license. Do not edit them.
- Change an example, `test/runtime/examples.test.js`, and the example list in `test/ui/node-red-protobuf.spec.js` together.

## Tests

- `test/runtime/`: tests in a real Node-RED. `in-process.test.js` is the only file that calls the code directly.
- `test/ui/`: Playwright editor tests. `coverage.js` collects the editor coverage.
- `test/docker/protofile-real-server.test.js`: the packed package in Docker.
- `test/helpers/`: `node-red.js` (the Node-RED process), `table.js` (case tables), `edition2026-golden.js`.
- `test/assets/`: schemas, descriptors, the official samples (`protobuf-conformance/`), the 2.0.2 record (`upgrade/`), and protobuf.js test data.

## Scripts

- `scripts/check-docs.js`: checks links, anchors, file paths, and npm scripts in the documents. `npm run lint` runs it.
- `scripts/check-editor-coverage.js`: the editor coverage gate.
- `scripts/check-pack.js`: the list of packed files.
- `scripts/smoke.js`: install of the packed package in an empty folder.
- `scripts/run-docker-tests.js`, `scripts/ensure-docker-ubuntu.sh`: the Docker suite.
- `scripts/profile.js`: the profile.
- `scripts/update-protobufjs-fixtures.js`: refreshes the protobuf.js test data.

## Configuration

- `.c8rc.json`: runtime coverage gates. `eslint.config.js`: lint rules. `playwright.config.js`: editor tests.
- `.github/workflows/ci.yml`, `publish.yml`: CI and release. `.github/dependabot.yml`: dependency updates.
- `.github/ISSUE_TEMPLATE/`, `PULL_REQUEST_TEMPLATE.md`, `SECURITY.md`: GitHub forms and policy.

## Local output

These paths are local. Do not commit them: `coverage/`, `test-results/`, `playwright-report/`, `blob-report/`, `*.tgz`, `.codegraph/`.
