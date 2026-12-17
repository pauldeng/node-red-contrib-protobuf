# Changelog

All notable changes to this package will be documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-18

Version 3.0.0 needs Node.js 24 and Node-RED 5. It adds ProtoJSON, Text Format, binary descriptor files, and Edition 2026. It updates protobuf.js to 8.8.1 and fixes several cases where a node sent wrong data without an error. Saved flows load without a change. Most flows give the same output. Read the first list below. Read the second list if your flows use proto2, Editions, or one of the listed options.

### Breaking changes

For all users:

- The package needs Node.js 24 or newer and Node-RED 5.0.0 or newer. Version 2.0.2 needed Node.js 20.19 and Node-RED 4.1. Update both first, or stay on 2.0.2.

For flows that match one of these cases. Each case gave wrong data or a different message in 2.0.2.

- **Convert plain object and a required field.** A payload without a required field (proto2 or Editions) encoded a default value, such as `0` or an empty string. It is now an invalid payload. This includes a `null` value. Send the field, or set **Invalid payload** to handle the case.
- **Strict encode and a bytes string.** A string that is not base64 encoded empty or wrong bytes. It is now an invalid payload that names the field. Send valid base64 or base64url.
- **Text after base64 padding.** Convert plain object accepted `"AQ==xyz"`. The bytes after the padding were uninitialized memory. It is now an invalid payload. Remove the text after the padding.
- **Decode and a missing required field in a nested message.** The node sent the nested message as if it had the requested type. It is now an error that a Catch node can handle, and the node sends nothing. Make sure that the sender sets the field, or add a Catch node. The same applies to a type that contains itself. A missing top-level field in the object format is still sent as a partial message with a warning.
- **Decode and malformed data.** protobuf.js 8.8.0 checks declared lengths. Some malformed buffers that decoded before now give "Wire format is invalid". The error text is different. Change any flow that compares error text. The cases are in `test/assets/upgrade/changes.json`.
- **Output with Defaults.** With **Defaults** on, a bytes default is now base64 text (`"moo"` before, `"bW9v"` now). A default of `inf` or `nan` was `null`. It is now `Infinity` or `NaN`, or the strings `"Infinity"` and `"NaN"` with **JSON floats** on. A string default with an escape such as `"\x41"` gives `A`, not `41`. Change any flow that reads these defaults.
- **Enum alias in a `.json` schema.** The first alias now wins (`FIRST`, not `SECOND`). `.proto` files do not change. Put the name that you want first.
- **Schema defaults.** A schema with an invalid integer default now fails when it loads. Correct the default.
- **Empty Type field.** An empty **Type** gave `messageType.verify is not a function` in encode and `messageType.decode is not a function` in decode. Both nodes now give the error "No protobuf type supplied!". Encode gives this error also with **Warn and drop**, where 2.0.2 wrote a warning. Set **Type** or `msg.protobufType`.
- **Status after a partial frame.** After a partial frame in delimited mode, the status stays **Message incomplete**. It was **Processed**. Change any Status node that waits for **Processed**.
- **Delimited decode and a payload that is not a `Buffer`.** The error is now "Wire format is invalid: illegal buffer", with a red status. It was `illegal buffer`, with no status. Send a `Buffer`.
- **Decode and hostile buffers.** The new option **Drop hostile buffers** is on, also for the nodes of a saved flow. A payload that makes more than 1,000,000 items (messages, lists, maps, strings, bytes values, 64-bit values, and in Text Format each number) is now an error, and the node sends nothing. A payload larger than 16 MB can make one item for each 16 bytes. If you have real messages of this kind from a trusted sender, clear the option.
- **Example schemas.** The examples now use the official test schemas of the protobuf project. The old files in `examples/protos/`, such as `proto3.proto` and `sensor.proto`, are gone. If your flow uses one of them, copy the file from version 2.0.2 to your own folder and change **Proto path**.
- **Error text.** A decode error for a buffer that is cut short now says "truncated message". A strict encode warning or error now includes the reason, for example `color: enum value expected`. Change any flow that compares this text.

### Added

- **Drop hostile buffers** in the decode node. A buffer of 20 MB with empty sub-messages stopped Node-RED (out of memory). The node now drops it in less than 1 second. The field `dropHostile` is not in older flows, and then the option is on.
- ProtoJSON and Text Format. **Encode** has two more values in **Input**. **Decode** has the new list **Output format** with the values JavaScript object, ProtoJSON, and Text Format. A new node starts with ProtoJSON in both lists, because it gives the same results as the official tools. The nodes of a saved flow keep Strict and JavaScript object. The field `outputFormat` is new. A flow saved without it keeps the object output.
- Binary descriptor files. **Proto path** accepts one `.binpb`, `.desc`, or `.protoset` file. **Validate**, **Watch file**, and **Keep case** work as for a `.proto` file.
- Protobuf Edition 2026. The examples `09 edition 2026 round trip` and `10 protojson and text format` show the new features.
- **Type** suggests the message types of the selected schema in encode and decode. Free text still works.
- Tests with 894 official samples of the protobuf conformance suite. The nodes must refuse the 575 samples that are invalid.
- Help text for each option, with an example and a link.
- The `npm run profile` and `npm run check:docs` commands for contributors.

### Fixed

- Decode lost an entry of a map with 64-bit keys if the 8 bytes of one key were the digits of another key, for example `4050765991979987505` and `12345678`.
- An import of `google/protobuf/descriptor.proto`, `json_enumvalue_options.proto`, `type.proto`, `api.proto`, or `source_context.proto` failed, although protobuf.js has these files. A schema with custom options needs the first one.
- An import failed if its path started in the folder of the main schema and the file that imports it was in a different folder. The node now finds it, as `protoc --proto_path` does.
- Delimited decode lost all frames after a frame with a missing nested field, and reported **Processed**. A new install of 2.0.2 gets protobuf.js 8.8.1, so it had this fault. Each frame is now decoded from its own bytes.
- **Watch file** did not work for a schema that imports a bundled Google type, such as `google/protobuf/timestamp.proto`.
- A schema file or an import that was absent at deploy never loaded. It now loads when it appears, if its folder was there at deploy, or when the import line is removed. A failed reload keeps the last good schema.
- A schema change that came during a deploy or a reload could be lost. This also happened in 2.0.2. The node now watches before it loads.
- **Validate** accepted a path with a space before or after it, but the deploy failed. Both now ignore the space.
- **Validate** accepted an inline schema with a field type that does not exist. It now shows the error.
- The **Validate** result now clears when you edit the schema. A late reply is ignored.

### Changed

- protobuf.js 8.8.1. It brings the security fixes of 8.8.0 and causes the changes above for Defaults, enum aliases, integer defaults, and malformed data.
- The dialogs are simpler. Encode has 6 rows. Decode has 6 rows and one closed section, **Object options**, that shows how many options are not the default. **Validate** is next to the schema.
- The list **Bytes** is removed from the encode dialog. Both of its values accept both base64 alphabets. The saved value `inputBytesType` stays in saved flows, and the node ignores it.
- **Proto file** is now **Schema** in encode and decode, because the schema can also be inline. The saved field `protofile` does not change.
- **Defaults** disables **Empty arrays** and **Empty objects** in the decode dialog, because it includes both.
- Decode warns once for a delimited payload with incomplete messages, not once for each message.
- ProtoJSON input with very many fields, and schemas with very many imports, are faster.
- The editor uses theme colors.
- Publishing starts from an approved GitHub Release. Dependabot replaces Renovate. The test tools are `node:test`, `c8`, and a real Node-RED process. These changes do not affect users.

## [2.0.2] - 2026-07-18

### Fixed

- File watching now watches the proto file directories, so rename-only saves and delete-then-recreate workflows reload once the schema path returns; asynchronous watcher errors are reported and the failed watcher dropped instead of crashing the runtime.
- Decode dialogs now backfill the delimited output mode for legacy flows that predate the option.
- Editor UI tests no longer use an ambiguous locator that can also match the rendered help panel.

## [2.0.1] - 2026-07-12

### Changed

- Updated protobuf.js to 8.7.0 and refreshed the Playwright, ESLint, and Node-RED development toolchain.
- Updated GitHub Actions and expanded CI to Node.js 26; release tags now run editor UI and packaged Node-RED integration tests instead of release-time CLI validation.

### Fixed

- Delimited proto2 decoding now continues with trailing frames after forwarding a partial message that is missing required fields.
- Invalid repeated, map, or nested base64url byte values now follow the configured warn-or-error validation behavior instead of escaping as a `TypeError`.
- File watch mode now reloads changes to imported schemas and no longer claims a failed reload succeeded; the existing last-good schema remains active after failure.

## [2.0.0] - 2026-06-14

First release under the `@pauldeng/` npm scope. Continuation of [`node-red-contrib-protobuf`](https://www.npmjs.com/package/node-red-contrib-protobuf) `1.1.2` by Alexander Wellbrock, which has been unmaintained since 2023-01-06.

### Changed

- Published as `@pauldeng/node-red-contrib-protobuf`; the unscoped `node-red-contrib-protobuf` line is no longer maintained.
- `protobufjs` upgraded from `^6.11.2` to `^8.6.3`.
- Node.js floor raised to `>=20.19.0` (was effectively 18.x in `1.1.2`).
- Node-RED floor raised to `>=4.1.0`.
- Editor dialogs renovated; palette appearance and node help text rewritten.
- Bundled example flows reference `node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/...` for `protopath`.

### Added

- proto2, Editions 2023, and Editions 2024 round-trip coverage with bundled fixtures.
- Delimited (length-prefixed) encoding and decoding (`encodeDelimited` / `decodeDelimited`).
- Inline `.proto` definitions in the protobuf-file config dialog, with optional save-to-library.
- Validate-and-list-types admin endpoint backing the editor's **Validate** button.
- Decode output options: enum/long/bytes representation, include unset defaults, JSON-safe NaN/Infinity.
- Encode input options: base64 / base64url byte input; strict verification vs `fromObject` conversion.
- Eight bundled example flows: encode/decode basics, proto2 / proto3 / editions 2023 / editions 2024 round trips, delimited streams, and chained (multi-file) protos.

### Fixed

- Config-node state isolation: each protobuf-file config now keeps its own load state.
- `ProtocolError` raised during decode is reported via Node-RED's `done`/error path instead of crashing the runtime.
- Status updates dedupe identical messages to avoid editor churn.
- Type-lookup warnings surface available types instead of dumping the full schema.

### Migration

1. **Node types are unchanged.** Existing flows that reference `encode`, `decode`, and `protobuf-file` continue to load.
2. **Uninstall the old package before installing the scoped one.** Installing both side by side causes duplicate node-type registration at Node-RED startup.

   ```bash
   cd ~/.node-red
   npm uninstall node-red-contrib-protobuf
   npm install @pauldeng/node-red-contrib-protobuf
   ```

3. **Update hard-coded `protopath` strings in saved flows.** Any flow whose protobuf-file config node has a relative path like `node_modules/node-red-contrib-protobuf/examples/protos/...` will point at the now-uninstalled package after upgrade. Either rewrite the path to `node_modules/@pauldeng/node-red-contrib-protobuf/examples/protos/...`, switch to an absolute path on disk, or re-import the corresponding example flow from **Import → Examples** to pick up the new path automatically.

## Earlier history

For the `1.1.x` and earlier history, see the original [`node-red-contrib-protobuf`](https://www.npmjs.com/package/node-red-contrib-protobuf) on npm and its upstream repository.

[3.0.0]: https://github.com/pauldeng/node-red-contrib-protobuf/compare/v2.0.2...HEAD
[2.0.2]: https://github.com/pauldeng/node-red-contrib-protobuf/releases/tag/v2.0.2
[2.0.1]: https://github.com/pauldeng/node-red-contrib-protobuf/releases/tag/v2.0.1
[2.0.0]: https://github.com/pauldeng/node-red-contrib-protobuf/releases/tag/v2.0.0
