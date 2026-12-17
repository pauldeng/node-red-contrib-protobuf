# Architecture

The package has three Node-RED node types and one shared module.

| File | Task |
| --- | --- |
| `src/index.js` | Registers `protobuf-file`, `encode`, and `decode`, in this order. |
| `src/nodes/protofile.js` | The `protobuf-file` config node. It loads and reloads schemas. |
| `src/nodes/encode.js` | The `encode` node. |
| `src/nodes/decode.js` | The `decode` node. |
| `src/lib/message-type.js` | Code that encode and decode share: status, type lookup, type checks. |
| `src/nodes/*.html` | The editor dialog and the help of each node. |

## Runtime flow

1. A `protobuf-file` node loads a protobuf.js `Root`.
2. A message arrives at `encode` or `decode`.
3. The node takes the type name from `msg.protobufType`, or from its **Type** field. If both are empty, it reports "No protobuf type supplied!".
4. The node looks up the type in the `Root` of its `protobuf-file` node.
5. The node converts `msg.payload` and sends the message. It reports each error with `done(error)`.

`createNodeHelpers` in `src/lib/message-type.js` keeps two items for each node:

- The last status. The node calls `node.status()` only when the status changes, because each call sends an event.
- The last resolved type, with the `Root` that it came from. A reload creates a new `Root`, so the cache misses and the node looks the type up again.

## Schema loading

- **File path**: `Root.loadSync` loads one or more paths, and the files that they import. protobuf.js looks for an import next to the file that imports it. `addImportFolders` then also looks in the folder of each configured file, as `protoc --proto_path` does, and in the folder of Google files inside protobuf.js.
- **Inline definition**: `protobufjs.parse` reads the text. An inline schema cannot use `import`.
- **Descriptor file**: A path that ends in `.binpb`, `.desc`, or `.protoset` is one `FileDescriptorSet`. `loadDescriptor` renames fields so that they match the names that the `.proto` parser gives. It generates the code of each type at load, so that a bad field name fails at load (CVE-2026-144580). A descriptor must be the only path.
- The admin route `POST /protobuf-file/types` runs the same loader. It needs the `flows.write` permission. It loads only the path or text that it receives. It does not list directories.

### Reload

Watch file is on by default. The node watches the directory of each real file that a load used or tried. Bundled Google types, such as `google/protobuf/timestamp.proto`, are not files and are not watched.

At deploy, the node also watches the configured files before it reads them. A change during the deploy then starts a reload.

1. A watch event starts a timer of 50 ms, so that many events make one reload.
2. The reload first watches the files that it knows. A change during the load then starts another reload.
3. The reload waits if a configured file is absent. It tries an absent import, because the load can work if the import is no longer used.
4. If the load finds other imports, the reload watches them and loads again.
5. If the load fails, the node reports the error and keeps the last good `Root`. The files that the failed load tried stay watched.

## Encode

`preparePayload` checks or converts each payload object. Then the node writes all messages to one buffer. If one payload is invalid, the node writes nothing.

| **Input** | Method |
| --- | --- |
| Strict | `verify`, then a check for base64 in bytes strings, then `create`. |
| Convert plain object | `fromObject`, then `verify` of the message. |
| ProtoJSON | `protojson.fromJson`, or `fromJsonString` for a string. `STRING_VALUE_TYPES` lists the Google types for which a string is the value and not JSON text. `hasUntypedAny` refuses an `Any` that has content but no type name, because protobuf.js drops that content. |
| Text Format | `textformat.fromText`. The payload must be a string. |

- `verify` reads default values. A message with a missing required field passes. If the type can contain a required field, the node verifies `toObject(message)` instead.
- protobuf.js stops reading base64 at the padding. Text after the padding leaves uninitialized memory in the buffer. During a conversion, the node replaces `base64.decode` with a version that rejects this text. The replacement is safe only because the conversion is synchronous.
- **Delimited**: each payload object becomes one length-prefixed message. An array payload gives many.
- **Invalid payload**: **Warn and drop** writes a warning and sends nothing. **Raise error** calls `done(error)`.

## Decode

- A plain message uses `messageType.decode`. A delimited buffer goes through `readFrames`. It reads the length with `reader.size()`, calls `reader.skip(length)`, and decodes the bytes of the frame alone. A frame that protobuf.js rejects then cannot move the reader. `skip` throws if the buffer ends inside a frame.
- The output format is one of three. The object format uses `toObject` with the object options. ProtoJSON and Text Format use the `protojson` and `textformat` extensions of protobuf.js. protobuf.js stores a 64-bit map key as 8 raw characters, which it can mistake for a number and which `toText` of 8.8.1 writes as they are. `convertPayload` in `src/nodes/decode.js` makes it store the number while the node decodes.
- A missing required field raises a `ProtocolError`. protobuf.js does not say at which level the field is missing. The node sends the partial message only if these three conditions are true: the output format is the object, and the instance is of the requested type, and that type cannot contain itself. In all other cases the node reports an error and sends nothing. For a delimited buffer, one error stops the whole buffer.
- The checks "can contain a required field", "can contain bytes", and "can contain itself" walk the type once. They keep the answer for each type (`createReachCheck`). A field that cannot be resolved counts as a match, so the node takes the careful path. Do not call `resolveAll()` at load: an inline schema with an unused unresolvable type must still load.
- **Delimited output**: one message for each item, or one message with an array. The node removes the payload from a shallow copy of the message. It clones this copy for each item and sets the payload. Thus it never clones the input buffer.

## Editor

Each node has an `.html` file beside its `.js` file. The file has the defaults, the dialog, and the help. A help block uses `<script type="text/markdown" data-help-name="...">`, so Node-RED 5 shows GitHub-style alerts and tables.

- The help of a node is the single source for its options. Do not copy it into other documents.
- A saved flow must keep its field names, values, and defaults. The default in the `.html` file is for a new node. The default in the `.js` file is for a flow that does not have the field. They are different for `inputConversion` and `outputFormat`. A value that no list entry has shows the first entry.
- **Type** has a `<datalist>` with the types of the selected schema. It uses the Validate route. A failed request is silent, because free text works.
- **Validate** clears its result on each edit. A reply that arrives after an edit is ignored.

When you add an option, change the `.js` file, the defaults, the control, the help, the tests, and `CHANGELOG.md`. Update the README only if the option is a user task.

## Examples

Node-RED lists `examples/*.json` under **Import > Examples > @pauldeng/node-red-contrib-protobuf**. The file name is the menu text, so a rename changes the menu. The flows read schemas from `examples/protos/` through the path `node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/...`. This path works when Node-RED runs in the user directory that holds `node_modules`.

## Cost model

The profile (`npm run profile`) shows that the own code is 0 to 21 percent of the CPU time in a flow. Node-RED routing is about half. Do not optimize own code without a profile that shows a gain.

- Decode memory grows much faster than the input for hostile data. `src/nodes/decode.js` counts what protobuf.js makes and stops at a limit: `countMessages` gives each message type a constructor that counts, and `countedReads` counts strings, bytes, and 64-bit values. `countedTextReads` also counts the other numbers, because Text Format writes a line for each. `countIndentation` counts the spaces before the lines of deep messages. See "Untrusted input" in the README.
- A schema load and `POST /protobuf-file/types` block the event loop for the time of the load. A schema with 40 types took about 50 ms.
