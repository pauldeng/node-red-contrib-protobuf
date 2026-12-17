const protobufjs = require('protobufjs');
const protojson = require('protobufjs/ext/protojson');
const textformat = require('protobufjs/ext/textformat');
const { canContainAny, canContainBytes, canContainRequired, createNodeHelpers } = require('../lib/message-type');

// Strict encode accepts a bytes string without padding, in both alphabets, with ASCII whitespace
// (protobuf.js ignores all of these). Anything else is not base64 and would encode as wrong bytes.
function isBase64 (text) {
    const clean = text.replace(/[\t\n\f\r ]/g, '');
    return /^([A-Za-z0-9+/_-]+={0,2})?$/.test(clean) && clean.replace(/=+$/, '').length % 4 !== 1;
}

// protobuf.js stops at the base64 padding. If more text follows, the rest of the output buffer is
// uninitialized memory. Reject such text, only while this node converts a payload.
function withStrictBase64 (convert) {
    const { base64 } = protobufjs.util;
    const { decode } = base64;
    base64.decode = (text, buffer, offset) => {
        if (/=[^=]/.test(text)) {
            throw new Error('invalid encoding');
        }
        return decode(text, buffer, offset);
    };
    try {
        return convert();
    }
    finally {
        base64.decode = decode;
    }
}

// ProtoJSON writes each of these Google types as a string, so a string payload is the value itself.
// For every other type, a string payload is JSON text.
const STRING_VALUE_TYPES = new Set([
    'BytesValue', 'DoubleValue', 'Duration', 'FieldMask', 'FloatValue', 'Int64Value', 'StringValue', 'Timestamp', 'UInt64Value', 'Value'
].map((name) => `.google.protobuf.${name}`));

// The fields of a type that are or can contain an Any, by each name that ProtoJSON input can use.
const anyFields = new WeakMap();
function fieldsWithAny (type) {
    if (!anyFields.has(type)) {
        const fields = new Map();
        for (const field of type.fieldsArray) {
            const { resolvedType, declaringField } = field;
            if (!(resolvedType instanceof protobufjs.Type) || !(resolvedType.fullName === '.google.protobuf.Any' || canContainAny(resolvedType))) {
                continue;
            }
            const names = declaringField
                // ProtoJSON writes the name of an extension as "[package.name]".
                ? [`[${declaringField.fullName.slice(1).replace(/[^.]+$/, (last) => declaringField.protoName || last)}]`]
                : [field.name, field.jsonName, field.protoName];
            names.forEach((name) => fields.set(name, field));
        }
        anyFields.set(type, fields);
    }
    return anyFields.get(type);
}

// Whether a ProtoJSON value has an Any with content but without the name of its type. protobuf.js gives
// an empty Any for a missing "@type", and an internal error for an empty name.
function hasUntypedAny (type, value) {
    if (!value || typeof value !== 'object') {
        return false;
    }
    if (type.fullName === '.google.protobuf.Any') {
        const name = String(value['@type'] ?? '').split('/').pop();
        if (!name) {
            return Object.keys(value).length > 0;
        }
        const inner = type.root.lookupType(name);
        return hasUntypedAny(inner, inner === type ? value.value : value);
    }
    return canContainAny(type) && Object.entries(value).some(([key, item]) => {
        const field = fieldsWithAny(type).get(key);
        if (!item || !field) {
            return false;
        }
        const items = field.map || field.repeated ? Object.values(item) : [item];
        return items.some((one) => hasUntypedAny(field.resolvedType, one));
    });
}

// The path of the first bytes string in the payload that is not base64, or undefined.
function findInvalidBytes (type, object) {
    if (!object || typeof object !== 'object') {
        return undefined;
    }
    for (const field of type.fieldsArray) {
        // protobuf.js ignores inherited properties.
        const value = Object.hasOwn(object, field.name) ? object[field.name] : undefined;
        if (value === undefined || value === null || (field.type !== 'bytes' && !(field.resolvedType instanceof protobufjs.Type))) {
            continue;
        }
        let items = [[field.name, value]];
        if (field.map && typeof value === 'object') {
            items = Object.entries(value).map(([key, item]) => [`${field.name}[${key}]`, item]);
        }
        else if (field.repeated && Array.isArray(value)) {
            items = value.map((item, index) => [`${field.name}[${index}]`, item]);
        }
        for (const [path, item] of items) {
            if (field.type === 'bytes') {
                if (typeof item === 'string' && !isBase64(item)) {
                    return path;
                }
            }
            else {
                const inner = findInvalidBytes(field.resolvedType, item);
                if (inner) {
                    return `${path}.${inner}`;
                }
            }
        }
    }
    return undefined;
}

module.exports = function (RED) {
    function ProtobufEncodeNode (config) {
        RED.nodes.createNode(this, config);
        // Retrieve the config node
        this.protofile = RED.nodes.getNode(config.protofile);
        this.protoType = config.protoType;
        this.delimited = config.delimited === true;
        this.inputConversion = ['fromObject', 'protojson', 'textformat'].includes(config.inputConversion) ? config.inputConversion : 'strict';
        this.validationFailure = config.validationFailure === 'error' ? 'error' : 'warn';
        const node = this;

        const { setStatus, completeWithError, resolveMessageType } = createNodeHelpers(node);

        function invalidPayloadMessage (index) {
            if (index === undefined) {
                return 'Message is not valid under selected message type.';
            }
            return `Message at index ${index} is not valid under selected message type.`;
        }

        function completeInvalidPayload (done, error) {
            if (node.validationFailure === 'error') {
                completeWithError(done, error, 'Message invalid');
                return;
            }
            node.warn(error.message);
            setStatus({fill: 'yellow', shape: 'dot', text: 'Message invalid'});
            done();
        }

        function convertPayload (messageType, payload) {
            if (node.inputConversion === 'textformat') {
                if (typeof payload !== 'string') {
                    throw new TypeError('string expected');
                }
                return textformat.fromText(messageType, payload);
            }
            if (node.inputConversion === 'protojson') {
                const isText = typeof payload === 'string' && !STRING_VALUE_TYPES.has(messageType.fullName);
                if (messageType.fullName === '.google.protobuf.Any' || canContainAny(messageType)) {
                    messageType.root.resolveAll();
                    if (hasUntypedAny(messageType, isText ? JSON.parse(payload) : payload)) {
                        throw new Error('google.protobuf.Any: "@type" with a message type name expected');
                    }
                }
                return isText ? protojson.fromJsonString(messageType, payload) : protojson.fromJson(messageType, payload);
            }
            return messageType.fromObject(payload);
        }

        function preparePayload (messageType, payload, index) {
            const messageText = invalidPayloadMessage(index);
            try {
                if (node.inputConversion !== 'strict') {
                    const message = withStrictBase64(() => convertPayload(messageType, payload));
                    // verify() reads default values, so a missing required field passes on the
                    // message itself, and protojson does not check it. toObject() copies only the
                    // fields that are set.
                    const reason = messageType.verify(canContainRequired(messageType) ? messageType.toObject(message) : message);
                    if (reason) {
                        return { error: new Error(`${messageText} ${reason}`) };
                    }
                    return { message };
                }

                const reason = messageType.verify(payload);
                if (reason) {
                    return { error: new Error(`${messageText} ${reason}`) };
                }
                const invalid = canContainBytes(messageType) && findInvalidBytes(messageType, payload);
                if (invalid) {
                    return { error: new Error(`${messageText} ${invalid}: invalid base64 string`) };
                }
                return { message: messageType.create(payload) };
            }
            catch (error) {
                return { error: new Error(`${messageText} ${error.message}`) };
            }
        }

        node.on('input', function (msg, send, done) {
            const messageType = resolveMessageType(msg, done);
            if (!messageType) return;

            // In delimited mode, each payload object becomes one length-prefixed message in one buffer.
            const payloads = node.delimited && Array.isArray(msg.payload) ? msg.payload : [msg.payload];
            const messages = [];
            for (const [index, payload] of payloads.entries()) {
                const prepared = preparePayload(messageType, payload, node.delimited ? index : undefined);
                if (prepared.error) {
                    completeInvalidPayload(done, prepared.error);
                    return;
                }
                messages.push(prepared.message);
            }
            const writer = protobufjs.Writer.create();
            for (const message of messages) {
                if (node.delimited) {
                    messageType.encodeDelimited(message, writer);
                }
                else {
                    messageType.encode(message, writer);
                }
            }
            msg.payload = writer.finish();
            setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
            send(msg);
            done();
        });
    }
    RED.nodes.registerType('encode', ProtobufEncodeNode);
};
