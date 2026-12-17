const protobufjs = require('protobufjs');
const protojson = require('protobufjs/ext/protojson');
const textformat = require('protobufjs/ext/textformat');
const { canContainItself, canContainLongKeys, createNodeHelpers } = require('../lib/message-type');

// Map the node config to a protobuf.js toObject() options object. Absent keys
// fall back to the historical defaults (string enums/longs/bytes, no defaults),
// so existing nodes decode exactly as before. 'Number' enums, 'Long' longs, and
// 'Buffer' bytes are expressed by omitting those options, which keeps
// protobuf.js' default representation for that type.
function buildDecodeOptions (config) {
    const options = {};
    if (config.enumsType !== 'Number') {
        options.enums = String;
    }
    if (config.longsType === 'Number') {
        options.longs = Number;
    }
    else if (config.longsType === 'BigInt') {
        options.longs = BigInt;
    }
    else if (config.longsType !== 'Long') {
        options.longs = String;
    }
    if (config.bytesType === 'Array') {
        options.bytes = Array;
    }
    else if (config.bytesType !== 'Buffer') {
        options.bytes = String;
    }
    options.defaults = config.decodeDefaults === true;
    options.arrays = config.decodeArrays === true;
    options.objects = config.decodeObjects === true;
    options.oneofs = config.decodeOneofs === true;
    options.json = config.decodeJson === true;
    return options;
}

function toBase64Url (value) {
    return value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function convertBytesToBase64Url (messageType, object) {
    if (!object || typeof object !== 'object') {
        return object;
    }
    for (const field of messageType.fieldsArray) {
        const value = Object.hasOwn(object, field.name) ? object[field.name] : undefined;
        if (value === undefined || value === null) {
            continue;
        }
        let convert;
        if (field.type === 'bytes') {
            convert = toBase64Url;
        }
        else if (field.resolvedType && field.resolvedType.fieldsArray) {
            convert = (item) => convertBytesToBase64Url(field.resolvedType, item);
        }
        else {
            continue;
        }
        if (field.map) {
            for (const key of Object.keys(value)) {
                value[key] = convert(value[key]);
            }
        }
        else {
            object[field.name] = field.repeated ? value.map(convert) : convert(value);
        }
    }
    return object;
}

// protobuf.js keeps a 64-bit map key as 8 raw characters, and toText() of 8.8.1 prints those. Change
// each key to its number. The message is new from decode(), so that this can change it in place.
// Remove this function when the conformance cases for 64-bit map keys pass without it.
function useDecimalKeys (messageType, message) {
    for (const field of messageType.fieldsArray) {
        const value = message[field.name];
        if (!Object.hasOwn(message, field.name) || !value) {
            continue;
        }
        if (field.map && protobufjs.types.long[field.keyType] !== undefined) {
            const isUnsigned = field.keyType === 'uint64' || field.keyType === 'fixed64';
            message[field.name] = Object.fromEntries(Object.entries(value)
                .map(([key, item]) => [String(protobufjs.util.longFromKey(key, isUnsigned)), item]));
        }
        if (field.resolvedType instanceof protobufjs.Type && canContainLongKeys(field.resolvedType)) {
            const items = field.map ? Object.values(message[field.name]) : [].concat(value);
            items.forEach((item) => useDecimalKeys(field.resolvedType, item));
        }
    }
    return message;
}

function toText (messageType, message) {
    return textformat.toText(messageType, canContainLongKeys(messageType) ? useDecimalKeys(messageType, message) : message);
}

function decodeToObject (messageType, message, node) {
    if (node.outputFormat !== 'object') {
        try {
            return node.outputFormat === 'protojson' ? protojson.toJson(messageType, message) : toText(messageType, message);
        }
        catch (error) {
            // For example, an Any message whose type is not in the schema.
            throw new Error(`${node.outputFormat === 'protojson' ? 'ProtoJSON' : 'Text Format'} output failed: ${error.message}`, { cause: error });
        }
    }
    const object = messageType.toObject(message, node.decodeOptions);
    return node.bytesType === 'Base64Url' ? convertBytesToBase64Url(messageType, object) : object;
}

// The frames of a delimited buffer. Each frame is skipped before it is decoded: a ProtocolError must
// not leave the reader inside a frame, and skip() throws if the frame is cut short.
function* readFrames (payload) {
    const reader = protobufjs.Reader.create(payload);
    while (reader.pos < reader.len) {
        const length = reader.size();
        const start = reader.pos;
        reader.skip(length);
        yield reader.buf.subarray(start, reader.pos);
    }
}

function isTopLevelMiss (messageType, exception) {
    return exception.instance !== undefined && exception.instance.$type === messageType && !canContainItself(messageType);
}

function nestedMissError (exception) {
    return new Error(`Required field is missing in a nested or recursive message: ${exception.message}`);
}

module.exports = function (RED) {
    function ProtobufDecodeNode (config) {
        RED.nodes.createNode(this, config);
        // Retrieve the config node
        this.protofile = RED.nodes.getNode(config.protofile);
        this.protoType = config.protoType;
        this.delimited = config.delimited === true;
        this.delimitedOutput = config.delimitedOutput || 'messages';
        this.decodeOptions = buildDecodeOptions(config);
        this.bytesType = config.bytesType;
        this.outputFormat = config.outputFormat === 'protojson' || config.outputFormat === 'textformat' ? config.outputFormat : 'object';
        const node = this;

        // Only the object format forwards a message with a missing required field at the top level.
        const forwardsIncomplete = (exception, messageType) => node.outputFormat === 'object' && isTopLevelMiss(messageType, exception);
        const missingError = (exception) => node.outputFormat === 'object' ? nestedMissError(exception) : new Error(`Required field is missing: ${exception.message}`);

        const { setStatus, completeWithError, resolveMessageType } = createNodeHelpers(node);

        node.on('input', function (msg, send, done) {
            const messageType = resolveMessageType(msg, done);
            if (!messageType) return;

            const decoded = [];
            let incomplete = false;
            try {
                for (const bytes of node.delimited ? readFrames(msg.payload) : [msg.payload]) {
                    try {
                        decoded.push(decodeToObject(messageType, messageType.decode(bytes), node));
                    }
                    catch (exception) {
                        if (!(exception instanceof protobufjs.util.ProtocolError) || !forwardsIncomplete(exception, messageType)) {
                            throw exception;
                        }
                        node.warn('Received message contains empty fields. Incomplete message will be forwarded.');
                        setStatus({fill: 'yellow', shape: 'dot', text: 'Message incomplete'});
                        incomplete = true;
                        decoded.push(decodeToObject(messageType, exception.instance, node));
                    }
                }
            }
            catch (exception) {
                if (exception instanceof protobufjs.util.ProtocolError) {
                    completeWithError(done, missingError(exception), 'Required field missing');
                }
                else if (exception.cause) {
                    // decode() errors have no cause. An error with a cause comes from the output format.
                    completeWithError(done, exception, 'Output format failed');
                }
                else {
                    // The usual cause: the sender or the transport did not give all bytes.
                    const truncated = exception.message.startsWith('index out of range') ? 'truncated message: ' : '';
                    completeWithError(done, new Error(`Wire format is invalid: ${truncated}${exception.message}`), 'Wire format invalid');
                }
                return;
            }

            if (decoded.length === 0) {
                node.warn('Delimited payload is empty. Nothing to decode.');
                setStatus({fill: 'yellow', shape: 'dot', text: 'Payload empty'});
                done();
                return;
            }
            if (!incomplete) {
                setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
            }
            if (node.delimited && node.delimitedOutput !== 'array') {
                // The output replaces the payload, so do not clone it for each frame.
                const envelope = { ...msg, payload: undefined };
                for (const object of decoded) {
                    const outMsg = RED.util.cloneMessage(envelope);
                    outMsg.payload = object;
                    send(outMsg);
                }
            }
            else {
                msg.payload = node.delimited ? decoded : decoded[0];
                send(msg);
            }
            done();
        });
    }
    RED.nodes.registerType('decode', ProtobufDecodeNode);
};
