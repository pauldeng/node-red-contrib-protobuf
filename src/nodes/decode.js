const protobufjs = require('protobufjs');
const protojson = require('protobufjs/ext/protojson');
const textformat = require('protobufjs/ext/textformat');
const { canContainItself, createNodeHelpers } = require('../lib/message-type');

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

// A few bytes can make a large object: an empty sub-message has 2 bytes. This is the number of objects
// and 64-bit values that one payload can make. A large payload can make one for each 16 bytes.
const MAX_OBJECTS = 1000000;
const MIN_BYTES_PER_OBJECT = 16;
class HostileBufferError extends Error {}

// protobuf.js makes a reader for the payload, for each frame, and for the value of each Any. Count in
// all of them, only while this node decodes one payload.
function withObjectLimit (byteLength, convert) {
    const { Reader } = protobufjs;
    const { create } = Reader;
    const limit = Math.max(MAX_OBJECTS, byteLength / MIN_BYTES_PER_OBJECT);
    let objects = 0;
    const count = () => {
        objects++;
        if (objects > limit) {
            throw new HostileBufferError(`Buffer dropped: ${byteLength} bytes make more than ${Math.floor(limit)} objects. To decode it, clear "Drop hostile buffers".`);
        }
    };
    const guard = {
        tag () {
            const tag = Reader.prototype.tag.call(this);
            // Wire types 2 and 3: a message, a map entry, a string, bytes, a packed list, or a group.
            if ((tag & 7) === 2 || (tag & 7) === 3) {
                count();
            }
            return tag;
        }
    };
    for (const name of ['int64', 'uint64', 'sint64', 'fixed64', 'sfixed64']) {
        guard[name] = function () {
            count();
            return Reader.prototype[name].call(this);
        };
    }
    Reader.create = (buffer) => {
        count();
        return Object.assign(create(buffer), guard);
    };
    try {
        return convert();
    }
    finally {
        Reader.create = create;
    }
}
// The first call replaces Reader.create, so make it before withObjectLimit() keeps the function.
protobufjs.Reader.create(Buffer.alloc(0));

// protobuf.js stores a 64-bit map key as 8 raw characters. If these are 8 digits, it later takes them
// for the number itself, so that two keys can become one. Store the number, only while this node decodes.
function withDecimalKeys (convert) {
    const { util } = protobufjs;
    const { longToHash } = util;
    util.longToHash = String;
    try {
        return convert();
    }
    finally {
        util.longToHash = longToHash;
    }
}

function decodeToObject (messageType, message, node) {
    if (node.outputFormat !== 'object') {
        try {
            return node.outputFormat === 'protojson' ? protojson.toJson(messageType, message) : textformat.toText(messageType, message);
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
        this.dropHostile = config.dropHostile !== false;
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
            const decodePayload = () => {
                for (const bytes of node.delimited ? readFrames(msg.payload) : [msg.payload]) {
                    try {
                        decoded.push(withDecimalKeys(() => decodeToObject(messageType, messageType.decode(bytes), node)));
                    }
                    catch (exception) {
                        if (!(exception instanceof protobufjs.util.ProtocolError) || !forwardsIncomplete(exception, messageType)) {
                            throw exception;
                        }
                        node.warn('Received message contains empty fields. Incomplete message will be forwarded.');
                        setStatus({fill: 'yellow', shape: 'dot', text: 'Message incomplete'});
                        incomplete = true;
                        decoded.push(withDecimalKeys(() => decodeToObject(messageType, exception.instance, node)));
                    }
                }
            };
            try {
                if (node.dropHostile) {
                    withObjectLimit(msg.payload?.length ?? 0, decodePayload);
                }
                else {
                    decodePayload();
                }
            }
            catch (exception) {
                const hostile = [exception, exception.cause].find((error) => error instanceof HostileBufferError);
                if (hostile) {
                    completeWithError(done, hostile, 'Buffer dropped');
                }
                else if (exception instanceof protobufjs.util.ProtocolError) {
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
