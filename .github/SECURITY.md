# Security Policy

## Report a vulnerability

Do not open a public issue for a security problem.

Use GitHub private vulnerability reporting:

1. Open <https://github.com/pauldeng/node-red-contrib-protobuf/security/advisories/new>.
2. Give a description, the affected versions, and the steps to reproduce.

If the GitHub form is not available, send an email to <paul.deng@gallagher.com>.

You get an answer within seven days and a status update within thirty days.

## Supported versions

| Version | Status |
| --- | --- |
| 3.x | Supported. Fixes go to the latest release. |
| 2.x and older | Not supported. The unscoped `node-red-contrib-protobuf` has had no release since 2023-01-06. |

## Scope

This policy covers the `encode`, `decode`, and `protobuf-file` nodes and the admin route of the **Validate** button.

Report a fault in [protobuf.js](https://github.com/protobufjs/protobuf.js) to that project.

Decode uses much memory for a hostile buffer. The README describes this and the size limit that you set before decode. See [Untrusted input](../README.md#untrusted-input).
