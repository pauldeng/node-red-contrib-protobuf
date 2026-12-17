const protobufjs = require('protobufjs');

// protobuf.js does not say which level of a message lacks a required field. The partial message
// is the requested type only if that type cannot appear below itself. Calculated once per type,
// and only after the first ProtocolError.
const containsItself = new WeakMap();
function canContainItself (type) {
    if (!containsItself.has(type)) {
        const visited = new Set();
        const pending = [type];
        let found = false;
        while (!found && pending.length > 0) {
            for (const field of pending.pop().fieldsArray) {
                // Inline schemas are not resolved at load time. An unresolvable field cannot be
                // attributed, so treat it like a type that contains itself (never throw here).
                let next;
                try {
                    next = field.resolve().resolvedType;
                }
                catch {
                    found = true;
                    break;
                }
                if (next === type) {
                    found = true;
                }
                else if (next instanceof protobufjs.Type && !visited.has(next)) {
                    visited.add(next);
                    pending.push(next);
                }
            }
        }
        containsItself.set(type, found);
    }
    return containsItself.get(type);
}

// Whether a type, or a type below it, has a field that matches test. The answer is calculated once
// per type. A field that cannot be resolved counts as a match, so the caller takes the careful path.
function createReachCheck (test) {
    const cache = new WeakMap();
    return function (type) {
        if (!cache.has(type)) {
            const visited = new Set([type]);
            const pending = [type];
            let found = false;
            while (!found && pending.length > 0) {
                for (const field of pending.pop().fieldsArray) {
                    try {
                        const next = field.resolve().resolvedType;
                        if (next instanceof protobufjs.Type && !visited.has(next)) {
                            visited.add(next);
                            pending.push(next);
                        }
                    }
                    catch {
                        found = true;
                    }
                    found = found || test(field);
                }
            }
            cache.set(type, found);
        }
        return cache.get(type);
    };
}
const canContainRequired = createReachCheck((field) => field.required);
const canContainBytes = createReachCheck((field) => field.type === 'bytes');

// The status, completion, and message type lookup that the encode and decode nodes share.
function createNodeHelpers (node) {
    // Only push a status update when it actually changes. node.status()
    // emits a runtime event per call, so skipping no-op updates keeps the
    // per-message hot path cheap on busy flows.
    let lastStatusKey = null;
    function setStatus (status) {
        const key = status.fill + '|' + status.shape + '|' + status.text;
        if (key === lastStatusKey) {
            return;
        }
        lastStatusKey = key;
        node.status(status);
    }

    // Cache the resolved message type so a steady stream of the same type
    // does not re-walk the proto namespace on every message. Keyed on the
    // proto root identity so a protofile reload (which replaces the root)
    // invalidates the cache automatically.
    let cachedRoot = null;
    let cachedName = null;
    let cachedType = null;
    function lookupMessageType (root, name) {
        if (root === cachedRoot && name === cachedName) {
            return cachedType;
        }
        const type = root.lookupType(name);
        cachedRoot = root;
        cachedName = name;
        cachedType = type;
        return type;
    }

    function completeWithError (msg, done, error, statusText) {
        setStatus({fill: 'red', shape: 'dot', text: statusText});
        if (done) {
            done(error);
        }
        else {
            node.error(error, msg);
        }
    }

    function completeWithoutError (done) {
        if (done) {
            done();
        }
    }

    function resolveMessageType (msg, done) {
        msg.protobufType = msg.protobufType || node.protoType;
        if (!msg.protobufType) {
            completeWithError(msg, done, new Error('No protobuf type supplied!'), 'Protobuf type missing');
            return undefined;
        }
        if (!node.protofile) {
            completeWithError(msg, done, new Error('No .proto file configured!'), 'Protofile missing');
            return undefined;
        }
        if (node.protofile.protoTypes === undefined) {
            completeWithError(msg, done, new Error('No .proto types loaded! Check that the file exists and that node-red has permission to access it.'), 'Protofile not ready');
            return undefined;
        }
        try {
            return lookupMessageType(node.protofile.protoTypes, msg.protobufType);
        }
        catch (error) {
            const available = Object.keys((node.protofile.protoTypes && node.protofile.protoTypes.nested) || {});
            node.warn(`Problem while looking up the message type "${msg.protobufType}" in ${node.protofile.protopath}. Available types: ${available.join(', ') || '(none)'}. ${error}`);
            setStatus({fill: 'yellow', shape: 'dot', text: 'Message type not found'});
            completeWithoutError(done);
            return undefined;
        }
    }

    return { setStatus, completeWithError, completeWithoutError, resolveMessageType };
}

module.exports = { canContainBytes, canContainItself, canContainRequired, createNodeHelpers };
