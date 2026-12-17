# Official protobuf samples

The samples come from the [protobuf repository](https://github.com/protocolbuffers/protobuf), tag `v37.0`, commit `0ff1aa5eaf4fca1b1c1c6c857182328d02c475b3`. `LICENSE` is the license of that repository.

| File | Source |
| --- | --- |
| `golden_message.binpb` | A copy of `objectivec/Tests/golden_message`. It holds each field of `proto2_unittest.TestAllTypes`. |
| `cases.json` | The samples of the conformance suite: `conformance/binary_json_conformance_suite.cc` and `conformance/text_format_conformance_suite.cc`. |

The schemas of the samples are in `examples/protos/`, because the example flows use them too. They are exact copies.

## Lists and fields of `cases.json`

- `json` and `text`: the valid samples. `invalidJson`, `invalidText`, and `invalidBytes`: the samples that a parser must refuse.
- `name`, `input`: the name and the input text in the suite.
- `type`: the message type. The suite uses the general JSON samples for proto3 and for proto2, and so does this file.
- `source`: the file and the line of the sample in the suite, below `https://github.com/protocolbuffers/protobuf/blob/v37.0/`.
- `hex`: the bytes of the message. The suite gives the expected message as Text Format, and `protoc` 37.0 (`--encode`, `--deterministic_output`) made the bytes from that text. No part of protobuf.js or of this package made them.
- `text`: the Text Format that `protoc --decode` gives for the bytes.
- `json`: the ProtoJSON that the Python library `protobuf` 7.37.0 gives for the bytes. That library does not know the enum option of Edition 2026, so for those samples the names come from the option `(pb.enumvalue.json).string` in the official schema.

The suite builds `invalidBytes` with small C++ functions, such as `tag()` and `len()`. The same calls made the `hex` here. All other samples are plain text in the suite.

These parts of the suite are not here: samples that C++ code checks or calculates in another way, extensions, and the performance tests.

`test/runtime/conformance.test.js` sends all samples through real nodes. It also lists the few samples for which protobuf.js gives something else.
