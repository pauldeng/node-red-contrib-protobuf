# Upgrade capture: package 2.0.2 with protobufjs 8.7.0 in Node-RED 5

Versions: package 2.0.2, protobufjs 8.7.0 (the only copy), Node-RED 5.0.11, Node.js 26.8.1. Also in `expected.json` under `versions`.

- `flow-2.0.2.json`: encode, decode, and protobuf-file nodes with every saved field set (`e*` encode, `d*` decode). `flow-legacy.json`: nodes with only the old fields (`l*`). 84 cases in all.
- `alias.proto` and `alias.json`: schemas for the enum alias cases.
- `expected.json`: what 2.0.2 did for each case. It is a pure record. Two runs gave identical files.
- `changes.json`: the cases that differ now. Each entry has a `reason` (a protobufjs release or a fix in this package) and only the changed fields.
- `test/runtime/upgrade.test.js` deploys both flows and compares each case with expected.json plus changes.json. The match is exact.

`__ASSETS__` in the flows means the absolute path of `test/assets`. The test replaces it before the deploy.
To run a case, POST `{"payload": ..., "protobufType": ...}` to `/case/<case id>`. A Buffer in the input is `{"$hex": "..."}`.
Output encoding: Buffer is `{"$hex"}`, BigInt is `{"$bigint"}`, NaN and Infinity are `{"$number"}`, undefined is `{"$undefined": true}`.
Each case has `outputs`, `logged` (warn and error text), `caught` (Catch text), `catchFired`, `status`, and `completed`. `knownDefect` names a defect of 2.0.2 that the case showed:

- B2: the node sends a nested message as the outer type.
- B3: a delimited payload that is not a Buffer gives a raw error.
- B4: an empty type gives a misleading error.
- B6: invalid base64 encodes as empty bytes.
- B7: the error does not give the reason.
- B8: the last status hides an incomplete message.
- B9: a missing required field encodes as a default value.
When a defect is fixed, add its cases to `changes.json` in the same commit. A listed change that equals 2.0.2 fails the test.
