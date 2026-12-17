const protobufjs = require('protobufjs');
const protojson = require('protobufjs/ext/protojson');
const textformat = require('protobufjs/ext/textformat');
const { canContainBytes, canContainRequired, createNodeHelpers } = require('../lib/message-type');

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

// The path of the first bytes string in the payload that is not base64, or undefined.
function findInvalidBytes (type, object) {
    if (!object || typeof object !== 'object') {
        return undefined;
    }
    for (const field of type.fieldsArray) {
        // protobuf.js ignores inherited properties.
        const value = Object.hasOwn(object, field.name) ? object[field.name] : undefined;
        if (value === undefined || value === null) {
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
            else if (field.resolvedType instanceof protobufjs.Type) {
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
        this.inputBytesType = config.inputBytesType === 'Base64Url' ? 'Base64Url' : 'String';
        this.validationFailure = config.validationFailure === 'error' ? 'error' : 'warn';
        const node = this;

        const { setStatus, completeWithError, completeWithoutError, resolveMessageType } = createNodeHelpers(node);

        function invalidPayloadMessage (index) {
            if (index === undefined) {
                return 'Message is not valid under selected message type.';
            }
            return `Message at index ${index} is not valid under selected message type.`;
        }

        function completeInvalidPayload (msg, done, error) {
            if (node.validationFailure === 'error') {
                completeWithError(msg, done, error, 'Message invalid');
                return;
            }
            node.warn(error.message);
            setStatus({fill: 'yellow', shape: 'dot', text: 'Message invalid'});
            completeWithoutError(done);
        }

        function convertPayload (messageType, payload) {
            if (node.inputConversion === 'textformat') {
                if (typeof payload !== 'string') {
                    throw new TypeError('string expected');
                }
                return textformat.fromText(messageType, payload);
            }
            if (node.inputConversion === 'protojson') {
                return typeof payload === 'string' ? protojson.fromJsonString(messageType, payload) : protojson.fromJson(messageType, payload);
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

            if (node.delimited) {
                // Each payload object becomes one length-prefixed message in a single buffer.
                const payloads = Array.isArray(msg.payload) ? msg.payload : [msg.payload];
                const messages = [];
                for (const [index, payload] of payloads.entries()) {
                    const prepared = preparePayload(messageType, payload, index);
                    if (prepared.error) {
                        completeInvalidPayload(msg, done, prepared.error);
                        return;
                    }
                    messages.push(prepared.message);
                }
                const writer = protobufjs.Writer.create();
                for (const message of messages) {
                    messageType.encodeDelimited(message, writer);
                }
                msg.payload = writer.finish();
                setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
                send(msg);
                completeWithoutError(done);
                return;
            }

            const prepared = preparePayload(messageType, msg.payload);
            if (prepared.error) {
                completeInvalidPayload(msg, done, prepared.error);
                return;
            }
            // create a protobuf message and convert it into a buffer
            msg.payload = messageType.encode(prepared.message).finish();
            setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
            send(msg);
            completeWithoutError(done);
        });
    }
    RED.nodes.registerType('encode', ProtobufEncodeNode);
};
