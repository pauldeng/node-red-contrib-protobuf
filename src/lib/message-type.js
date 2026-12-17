const protobufjs = require('protobufjs');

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
                        found = found || test(field, type);
                        if (next instanceof protobufjs.Type && !visited.has(next)) {
                            visited.add(next);
                            pending.push(next);
                        }
                    }
                    catch {
                        found = true;
                    }
                }
            }
            cache.set(type, found);
        }
        return cache.get(type);
    };
}
const canContainRequired = createReachCheck((field) => field.required);
const canContainBytes = createReachCheck((field) => field.type === 'bytes');
const canContainLongKeys = createReachCheck((field) => field.map && protobufjs.types.long[field.keyType] !== undefined);
// protobuf.js does not say which level of a message lacks a required field. The partial message
// is the requested type only if that type cannot appear below itself.
const canContainItself = createReachCheck((field, type) => field.resolvedType === type);

// The status, completion, and message type lookup that the encode and decode nodes share.
function createNodeHelpers (node) {
    // Only push a status update when it actually changes. node.status()
    // emits a runtime event per call, so skipping no-op updates keeps the
    // per-message hot path cheap on busy flows.
    let last = {};
    function setStatus (status) {
        if (status.text === last.text && status.fill === last.fill && status.shape === last.shape) {
            return;
        }
        last = status;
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

    function completeWithError (done, error, statusText) {
        setStatus({fill: 'red', shape: 'dot', text: statusText});
        done(error);
    }

    function resolveMessageType (msg, done) {
        msg.protobufType = msg.protobufType || node.protoType;
        if (!msg.protobufType) {
            completeWithError(done, new Error('No protobuf type supplied!'), 'Protobuf type missing');
            return undefined;
        }
        if (!node.protofile) {
            completeWithError(done, new Error('No .proto file configured!'), 'Protofile missing');
            return undefined;
        }
        if (node.protofile.protoTypes === undefined) {
            completeWithError(done, new Error('No .proto types loaded! Check that the file exists and that node-red has permission to access it.'), 'Protofile not ready');
            return undefined;
        }
        try {
            return lookupMessageType(node.protofile.protoTypes, msg.protobufType);
        }
        catch (error) {
            const available = Object.keys((node.protofile.protoTypes && node.protofile.protoTypes.nested) || {});
            node.warn(`Problem while looking up the message type "${msg.protobufType}" in ${node.protofile.protopath}. Available types: ${available.join(', ') || '(none)'}. ${error}`);
            setStatus({fill: 'yellow', shape: 'dot', text: 'Message type not found'});
            done();
            return undefined;
        }
    }

    return { setStatus, completeWithError, resolveMessageType };
}

module.exports = { canContainBytes, canContainItself, canContainLongKeys, canContainRequired, createNodeHelpers };
