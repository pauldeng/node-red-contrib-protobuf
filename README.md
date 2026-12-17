# @pauldeng/node-red-contrib-protobuf

[![npm](https://img.shields.io/npm/v/@pauldeng/node-red-contrib-protobuf)](https://www.npmjs.com/package/@pauldeng/node-red-contrib-protobuf)
[![CI](https://github.com/pauldeng/node-red-contrib-protobuf/actions/workflows/ci.yml/badge.svg)](https://github.com/pauldeng/node-red-contrib-protobuf/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@pauldeng/node-red-contrib-protobuf)](https://nodejs.org/)
[![License](https://img.shields.io/npm/l/@pauldeng/node-red-contrib-protobuf)](LICENSE)

Node-RED nodes that encode and decode [Protocol Buffers](https://protobuf.dev/) messages. They use [protobuf.js](https://github.com/protobufjs/protobuf.js).

| Node | Task |
| --- | --- |
| `protobuf-file` | Loads a schema. The two other nodes use it. |
| `encode` | Changes a JavaScript object, ProtoJSON, or Text Format on `msg.payload` into a protobuf `Buffer`. |
| `decode` | Changes a protobuf `Buffer` on `msg.payload` into a JavaScript object, ProtoJSON, or Text Format. |

The nodes support proto2, proto3, and Protobuf Editions 2023, 2024, and 2026.

## Requirements

- Node-RED 5.0.0 or newer
- Node.js 24 or newer

## Install

In the Node-RED editor, open **Menu > Manage palette > Install**. Search for `@pauldeng/node-red-contrib-protobuf`.

Or run this command in your Node-RED user directory:

```bash
cd ~/.node-red
npm install @pauldeng/node-red-contrib-protobuf
```

## First flow

This flow encodes an object and decodes it again. The schema is a part of the [official test schema](https://github.com/protocolbuffers/protobuf/blob/v37.0/src/google/protobuf/test_messages_proto3.proto) of protobuf, and the payload is the official sample [`HelloWorld`](https://github.com/protocolbuffers/protobuf/blob/v37.0/conformance/binary_json_conformance_suite.cc#L2481).

1. Add an **inject**, an **encode**, a **decode**, and two **debug** nodes. Wire them: inject to encode, encode to decode, decode to debug. Wire encode also to the second debug node.
2. Set the inject payload to the JSON value `{"optionalString":"Hello, World!"}`.
3. Open **encode**. Next to **Schema**, select the **+** button.
4. In the new node, set **Source** to **Inline definition**. Replace the text in the editor with this schema:

   ```proto
   syntax = "proto3";

   package protobuf_test_messages.proto3;

   message TestAllTypesProto3 {
     string optional_string = 14;
   }
   ```

5. Select **Validate**. The result line shows `1 message type`. Select **Add**.
6. Set **Type** to `protobuf_test_messages.proto3.TestAllTypesProto3`. Select **Done**.
7. Open **decode**. Select the same **Schema**. Set **Type** to `protobuf_test_messages.proto3.TestAllTypesProto3`. Select **Done**.
8. Select **Deploy**. Select the button of the inject node.

The debug sidebar shows the encoded bytes, `[ 114, 13, 72, 101, 108, 108, … ]`, and the decoded object `{ optionalString: "Hello, World!" }`.

To start from a finished flow, use **Menu > Import > Examples > @pauldeng/node-red-contrib-protobuf**. Each example has a comment node that explains it. The examples use the official test schemas and samples of the protobuf project.

## Options by task

The help tab of each node in the editor describes every option. This table shows where to start.

| Task | Node | Setting |
| --- | --- | --- |
| Use a different message type for one message | encode, decode | Set `msg.protobufType`. It replaces **Type**. |
| Send many messages in one buffer | encode | Select **Delimited**. Send an array. |
| Read a buffer with many messages | decode | Select **Delimited**. Select **Delimited output**. |
| Read or write ProtoJSON | encode, decode | **Input** and **Output format**: **ProtoJSON**. This is the default of a new node. |
| Read or write JavaScript objects of protobuf.js, or Text Format | encode, decode | **Input**, or **Output format**. See [Formats](#formats). |
| Accept a `Buffer`, and enum names and 64-bit numbers as strings | encode | **Input**: **Convert plain object**. |
| Handle an invalid payload in a Catch node | encode | **Invalid payload**: **Raise error**. |
| Get 64-bit numbers as Number or BigInt | decode | **Output format**: **JavaScript object**. **Object options**: **Longs**. |
| Get default values and empty lists in the output | decode | **Output format**: **JavaScript object**. **Object options**: **Defaults**, **Empty arrays**, **Empty objects**. |
| Keep `optional_string` instead of `optionalString` | protobuf-file | Select **Keep case**. In decode, set **Output format** to **JavaScript object**. ProtoJSON output always has `optionalString`. |
| Accept a buffer that makes more than 1,000,000 items from a trusted sender | decode | Clear **Drop hostile buffers**. See [Untrusted input](#untrusted-input). |
| Load a changed schema file without a deploy | protobuf-file | Select **Watch file**. This is the default. |

## Schema sources

The **Source** setting of the `protobuf-file` node has two values.

- **File path**: **Proto path** names one or more `.proto` files, separated by commas. The node also loads the files that they import. It finds an import next to the file that imports it, or from the folder of a file in **Proto path**. A relative path starts in the directory where Node-RED runs.
- **Inline definition**: The schema is text in the editor. It must be complete, because the node cannot load an `import` from text. Use a file for a schema with imports.

**Proto path** can also name one binary descriptor file (`.binpb`, `.desc`, or `.protoset`). It must be the only path. Make it with `protoc`, or with `buf`:

```bash
protoc --include_imports --descriptor_set_out=schema.binpb schema.proto
buf build --as-file-descriptor-set -o schema.binpb
```

This package does not contain or run `protoc` or `buf`. These cases give an error when the node loads the descriptor: no message type, a missing import, or a field name that breaks the generated code.

**Validate** loads the schema on the server and shows the type names. Use a name in the **Type** field. If a schema file changes while **Watch file** is on, the node loads it again. If the new file is not valid, the node writes an error and keeps the last good schema.

## Editions

Edition 2026 has the same wire format as edition 2024. The node accepts `edition = "2026"`. The example `examples/09 edition 2026 round trip.json` shows it.

From version 36.0, `protoc` also enforces these rules for edition 2026. This package does not check them. A schema can load here and fail in `protoc`:

- Visibility is `STRICT`. A type that another file imports needs `export`.
- Naming is `STYLE2026`. Names that collide are an error, such as `has_x` next to `x`.
- A message has at most 1500 fields and 1000 oneofs. A oneof has at most 1200 fields. An enum has at most 1700 values.

Use `protoc` to check a schema for these rules. See [Feature settings for Editions](https://protobuf.dev/editions/features/).

The feature `(pb.enumvalue.json).string` changes the name of an enum value only in ProtoJSON. The JavaScript object keeps the declared name.

## Formats

| Format | Encode input | Decode output |
| --- | --- | --- |
| [ProtoJSON](https://protobuf.dev/programming-guides/json/) (default of a new node) | A JSON value or JSON text | A JSON value, in most cases an object. 64-bit numbers and bytes are strings. |
| JavaScript object | **Strict** or **Convert plain object** | The object of protobuf.js, with the object options |
| [Text Format](https://protobuf.dev/reference/protobuf/textformat-spec/) | A string | A string |

A flow from version 2 does not name a format. Its nodes keep **Strict** and **JavaScript object**.


- Write a 64-bit integer above 2^53 as a string in ProtoJSON. A number loses its low digits, also inside JSON text.
- If **Type** is a Google type that ProtoJSON writes as a string, such as `google.protobuf.Timestamp`, a string payload is the value and not JSON text.
- With ProtoJSON or Text Format, a missing required field is an error. The decode node then sends nothing.
- The object options of decode (**Longs**, **Bytes**, and the others) apply only to **JavaScript object**.
- Example `examples/10 protojson and text format.json` shows both formats.

Proto3 does not send a field that has its default value (`false`, `0`, `""`). After decode, the field is absent. To keep the value, declare the field `optional`, or use proto2 or an edition. See [Field presence](https://protobuf.dev/programming-guides/field_presence/).

## Known limits

- The nodes decode and load schemas on the main thread. A large input or schema blocks Node-RED for that time.
- Decode of a delimited buffer is all or nothing. One bad frame gives an error and no output.
- On decode, a missing required field in a nested message, or in a type that contains itself, is an error. A missing top-level field in the object format is sent as a partial message with a warning.
- On encode, the node does not find a missing required field inside `google.protobuf.Any` (ProtoJSON and Text Format). Text Format output shows the bytes of such a message.
- An inline schema cannot use `import`.
- A descriptor file cannot be mixed with other paths. The package does not write descriptors.
- protobuf.js writes a field name in Text Format in snake case. If the name in the schema is not in snake case, such as `fieldName7`, the output has `field_name7`.
- ProtoJSON input and output drop a negative zero of a proto3 field. The ProtoJSON name of a proto2 group is in camel case. `protoc` writes lower case, and ProtoJSON input here refuses that name if the group has many words.
- Encode writes the entries of a map in the order of the input. `protoc` can sort them. The bytes are then different, but the message is the same.
- These protobuf.js issues are open. Each one has a link:
  - [#2452](https://github.com/protobufjs/protobuf.js/issues/2452): With no `package`, an unqualified nested type name can resolve to a top-level type with the same name. Add a `package`, or write `Outer.Inner`.
  - [#2461](https://github.com/protobufjs/protobuf.js/issues/2461): A 64-bit default above 2^53 loses its low bits.
  - [#2458](https://github.com/protobufjs/protobuf.js/issues/2458), [#2459](https://github.com/protobufjs/protobuf.js/issues/2459), [#2460](https://github.com/protobufjs/protobuf.js/issues/2460): Some Unicode escapes, high bytes, and bytes defaults are wrong.
  - [#2441](https://github.com/protobufjs/protobuf.js/issues/2441), [#2463](https://github.com/protobufjs/protobuf.js/issues/2463), [#2468](https://github.com/protobufjs/protobuf.js/issues/2468): Integer strings with an exponent, a non-integer value in Text Format output, and invalid UTF-8 in Text Format strings.

## Untrusted input

Decode is synchronous. A small hostile buffer can make a very large object. An empty sub-message has only 2 bytes, but protobuf.js makes a list or a map for each of its repeated and map fields. The option **Drop hostile buffers** of the decode node stops this. It is on by default, also for the nodes of an older flow.

The node counts these items while it decodes: messages, lists, maps, strings, bytes values, and 64-bit values. In Text Format, each number is also an item, and lines in very deep messages count more. Above 1,000,000 items in one payload, it reports an error and sends nothing. A payload larger than 16 MB can make one item for each 16 bytes. Fields that are not in the schema do not count.

Measured on one machine with Node.js 26 and the default heap limit:

| Input | Size | Option off | Option on |
| --- | --- | --- | --- |
| Empty sub-messages | 10 MB | 2 s, 1.1 GB | Dropped in 0.2 s, 0.1 GB |
| Empty delimited frames, one message each | 10 MB | 18 s, 1.5 GB | Dropped in 0.2 s, 0.1 GB |
| List of small numbers, Text Format | 10 MB | 4 s, 1.7 GB | Dropped in 0.4 s, 0.3 GB |
| Empty sub-messages, or empty delimited frames with one message each | 20 MB | Node-RED stops (out of memory) | Dropped in 0.2 s, 0.1 GB |

Clear the option only if you trust the sender and have real messages above the limit. The limit does not count the values that **Defaults**, **Empty arrays**, and **Empty objects** add.

With **Delimited output** "One message per item", each output message has a copy of the other properties of the input message. 4,096 bytes can make 4,096 messages. The option does not count these copies. If the sender is not trusted, select "One message with an array", or remove large properties before **decode**.

The option does not limit the size of a payload. A normal buffer of 10 MB with small items adds about 200 MB. If a sender is not trusted, also limit the size before **decode**, in a Function node:

```js
if (!Buffer.isBuffer(msg.payload) || msg.payload.length > 1048576) {
    node.warn("Payload too large for decode");
    return null;
}
return msg;
```

Set the limit above your largest real message. With a limit of 1 MB, the worst case measured is about 2 s and 220 MB. A Function node that returns `null` ends the flow for that message, see [Writing Functions](https://nodered.org/docs/user-guide/writing-functions).

- **HTTP in**: Node-RED reads a raw body, such as `application/octet-stream`, without a size limit in version 5.0.11 (read in the source, not in the documentation). The setting `apiMaxLength` applies only to JSON and form bodies. Put the Function node after **HTTP in**. To refuse large requests earlier, use [`httpNodeMiddleware`](https://nodered.org/docs/user-guide/runtime/configuration).
- **MQTT in**: The node has no size limit. Put the Function node after it. A broker can also refuse large messages. Mosquitto has [`message_size_limit`](https://mosquitto.org/man/mosquitto-conf-5.html).

## Help and contributing

- Option help: the help tab of each node in the editor.
- Changes and upgrade steps: [CHANGELOG.md](CHANGELOG.md).
- Problems: [docs/troubleshooting.md](docs/troubleshooting.md). To report a bug, use the [issue form](https://github.com/pauldeng/node-red-contrib-protobuf/issues/new/choose). For a security problem, read [SECURITY.md](.github/SECURITY.md).
- Contributors and coding agents: [AGENTS.md](AGENTS.md).

## About this fork

This package continues the unscoped [`node-red-contrib-protobuf`](https://www.npmjs.com/package/node-red-contrib-protobuf) of Alexander Wellbrock. That package has had no release since 2023-01-06. The node types are the same, so saved flows load. The steps to change from the old package are in the [2.0.0 entry of the changelog](CHANGELOG.md#200---2026-06-14).

## License

[BSD 3-Clause](LICENSE). Original author: Alexander Wellbrock.
