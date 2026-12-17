# Troubleshooting

Find the likely cause before you change code. The first sections are for users. The last sections are for contributors.

## The type is not found

The node writes a warning, the status is **Message type not found**, and nothing is sent.

- `msg.protobufType` replaces the **Type** field.
- The name needs its package, for example `package.Message`.
- Select **Validate** in the `protobuf-file` dialog to see the exact names. The **Type** list shows them too.

## The error is "No protobuf type supplied!"

**Type** is empty, and `msg.protobufType` is not set. Set one of them.

## The schema does not load

- The path must be correct from the directory where Node-RED runs.
- Each path in a comma-separated list must exist and be readable.
- A schema file can import other files. They must exist.
- An inline schema cannot use `import`.
- A descriptor file must be the only path. It must have `--include_imports`, and at least one message type. The error text names the problem.
- **Keep case** must have the value that the flow expects. It applies to every node that uses the schema.
- Edition 2026: **Validate** accepts a schema that `protoc` rejects. See [Editions](../README.md#editions).

## Watch file does not reload

- It applies only to a file path or a descriptor file, and **Watch file** must be on.
- The node watches the directory of each file, and each imported file. A bundled Google type is not a file.
- If the new file is not valid, the node writes an error and keeps the last good schema. Fix the file. The next save loads it.
- `fs.watch` depends on the operating system. If no event arrives, deploy the flow again.

## Encode says that the payload is not valid

The text of the warning or error gives the reason, for example `optionalNestedEnum: enum value expected`.

- **Strict** needs numbers for enums and 64-bit values. Use **Convert plain object** to send names and strings.
- A missing required field is invalid. Also `null` in a required field.
- A bytes string must be base64 or base64url. Text after the `=` padding is invalid.
- ProtoJSON: write a 64-bit integer above 2^53 as a string.
- Text Format: the payload must be a string. A bytes value is a quoted byte string, not base64.

## Decode gives an error

- "Wire format is invalid": the buffer is not a message of this type, or it is cut short. The text "truncated message" means that bytes are missing at the end.
- "Required field is missing...": a required field is absent in a nested message, in a type that contains itself, in ProtoJSON, or in Text Format. In all other cases, a missing top-level field gives a partial message with a warning.
- A delimited buffer is all or nothing. One bad frame gives one error and no output.
- "ProtoJSON output failed" or "Text Format output failed": for example, an `Any` message whose type is not in the schema.

## A field is missing after decode

Plain proto3 does not send a field that has its default value (`false`, `0`, `""`). Use `optional`, proto2, or an edition. See [Formats](../README.md#formats).

## A 64-bit integer is wrong or fails in JSON

**Longs** `String` is exact and safe for JSON. `Number` loses precision above 2^53. `BigInt` is exact, but `JSON.stringify` fails on it.

## The error is "Buffer dropped: ... bytes make more than ... items"

The payload makes very many messages, lists, and values for its size, as a hostile buffer does. If you trust the sender, clear **Drop hostile buffers** in the decode node. Or send the data in more than one message.

## Node-RED stops or uses much memory on decode

Decode is synchronous, and a hostile buffer can use all memory. Keep **Drop hostile buffers** on in the decode node, and limit the size before **decode**. See [Untrusted input](../README.md#untrusted-input).

## The editor test or the example fails to find a schema

The examples use the path `node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/...`. It works when Node-RED runs in the user directory. Otherwise enter the absolute path in the `protobuf-file` node.

## Docker tests fail before they start

`npm run test:docker` first runs `scripts/ensure-docker-ubuntu.sh`. On other systems than Ubuntu 22.04, 24.04, and 26.04 it stops if Docker is absent.

- Docker must run, and `docker info` or `sudo -n docker info` must work.
- On Ubuntu the user needs `sudo`, so that the script can install Docker CE.
- The image must exist or be pullable. The container has no network. Set `NODE_DOCKER_IMAGE` to use another image.

## An editor test fails

- Run `npx playwright install --with-deps chromium` once.
- Each test starts its own Node-RED. To get a trace in `test-results/`, run the test with `npx playwright test --trace on`.
- A missing editor coverage report fails the run. Run the whole command, for example `npm run test:ci`, not only the check script.
