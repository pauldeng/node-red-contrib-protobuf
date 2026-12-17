# protobuf.js Tests/Data Fixtures

These fixtures mirror the `.proto` files from:

https://github.com/protobufjs/protobuf.js/tree/protobufjs-v8.8.1/tests/data

Imported upstream tag `protobufjs-v8.8.1`, revision:

`798b4c942cca81a7ae0a2694f28ecd2985d386c9`

Only `.proto` files and relevant license files are copied. Generated upstream
JavaScript, TypeScript declarations, JSON, binary, and text fixtures are not
copied because this project only uses the schema corpus.

Some upstream `.proto` files are intentionally invalid or reference missing
imports. Tests keep those files in the corpus and assert their expected parser
failures instead of omitting them.
