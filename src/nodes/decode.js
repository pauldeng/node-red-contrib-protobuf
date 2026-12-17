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

// A few bytes can make a large object: an empty sub-message has 2 bytes, but protobuf.js makes a list or
// a map for each of its repeated and map fields. This is the number of items that one payload can make:
// messages, lists, maps, strings, bytes values, and 64-bit values. A large payload can make one for each
// 16 bytes.
const MAX_ITEMS = 1000000;
const MIN_BYTES_PER_ITEM = 16;
class HostileBufferError extends Error {}

// The payload that a node decodes now: { byteLength, limit, items, reads }. Undefined: do not count.
let budget;
function count (items) {
    if (budget && (budget.items += items) > budget.limit) {
        throw new HostileBufferError(`Buffer dropped: ${budget.byteLength} bytes make more than ${budget.limit} items. To decode it, clear "Drop hostile buffers".`);
    }
}
const createBudget = (byteLength = 0, outputFormat) => ({
    byteLength,
    limit: Math.floor(Math.max(MAX_ITEMS, byteLength / MIN_BYTES_PER_ITEM)),
    items: 0,
    reads: outputFormat === 'textformat' ? countedTextReads : countedReads
});

// Make the messages of a schema count themselves. protobuf.js makes a constructor when it needs it.
const countedRoots = new WeakSet();
function countMessages (root) {
    if (countedRoots.has(root)) {
        return;
    }
    countedRoots.add(root);
    (function visit (namespace) {
        for (const type of namespace.nestedArray || []) {
            if (type instanceof protobufjs.Type) {
                // Code that exists already has the old constructor. protobuf.js makes it again.
                for (const name of ['encode', 'decode', 'verify', 'fromObject', 'toObject']) {
                    delete type[name];
                }
                Object.defineProperty(type, 'ctor', {
                    configurable: true,
                    get () {
                        const Message = protobufjs.Type.generateConstructor(this)();
                        const items = 1 + this.fieldsArray.filter((field) => field.map || field.repeated).length;
                        delete this.ctor;
                        this.ctor = function (properties) {
                            count(items);
                            Message.call(this, properties);
                        };
                        return this.ctor;
                    }
                });
            }
            visit(type);
        }
    })(root);
}

const countReads = (names) => Object.fromEntries(names.map((name) => [name, function () {
    count(1);
    return Object.getPrototypeOf(this)[name].call(this);
}]));
const countedReads = countReads(['string', 'stringVerify', 'bytes', 'int64', 'uint64', 'sint64', 'fixed64', 'sfixed64']);
// Text Format writes a line for each number, also for a number of 1 byte in a list. protobuf.js reads
// int32, sint32, and enum values with uint32(), and a packed list of numbers with one call.
const countedTextReads = {
    ...countedReads,
    ...countReads(['uint32', 'bool', 'fixed32', 'sfixed32', 'float', 'double']),
    ...Object.fromEntries(['uint32s', 'int32s', 'sint32s', 'bools', 'fixed32s', 'sfixed32s', 'floats', 'doubles'].map((name) => [name, function (list = []) {
        const { items } = budget;
        const { length } = list;
        Object.getPrototypeOf(this)[name].call(this, list);
        // The call can also count some of its numbers. Count each number once.
        budget.items = items;
        count(list.length - length);
        return list;
    }]))
};
// protobuf.js makes the spaces before each line of Text Format one by one. In a deep message, they use
// much more memory than the value. Above 6 levels, 4 levels use about as much memory as one item.
function countIndentation (type, message, depth = 0) {
    for (const field of type.fieldsArray) {
        const value = message[field.name];
        if (!Object.hasOwn(message, field.name) || value === null || value === undefined) {
            continue;
        }
        const values = field.map || field.repeated ? Object.values(value) : [value];
        // A map entry has a line for the key and a line for the value, one level lower.
        count(values.length * (field.map ? 2 : 1) * Math.max(0, depth - 6) / 4);
        if (field.resolvedType instanceof protobufjs.Type) {
            values.forEach((one) => countIndentation(field.resolvedType, one, depth + (field.map ? 2 : 1)));
        }
    }
}
// The first call replaces Reader.create, so make it before convertPayload() keeps the function.
protobufjs.Reader.create(Buffer.alloc(0));

// Two changes to protobuf.js, only while this node converts one message. No other code runs in that time.
// - protobuf.js stores a 64-bit map key as 8 raw characters. If these are 8 digits, it later takes them
//   for the number itself, so that two keys can become one. Store the number.
// - Count what each reader makes. The value of an Any has its own reader.
function convertPayload (payloadBudget, convert) {
    const { Reader, util } = protobufjs;
    const { create } = Reader;
    const { longToHash } = util;
    util.longToHash = String;
    budget = payloadBudget;
    if (budget) {
        Reader.create = (buffer) => Object.assign(create(buffer), payloadBudget.reads);
    }
    try {
        return convert();
    }
    finally {
        Reader.create = create;
        util.longToHash = longToHash;
        budget = undefined;
    }
}

function decodeToObject (messageType, message, node) {
    if (node.outputFormat !== 'object') {
        try {
            if (node.outputFormat === 'protojson') {
                return protojson.toJson(messageType, message);
            }
            if (budget) {
                countIndentation(messageType, message);
            }
            return textformat.toText(messageType, message);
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
            const payloadBudget = node.dropHostile ? createBudget(msg.payload?.length, node.outputFormat) : undefined;
            if (payloadBudget) {
                countMessages(messageType.root);
            }
            try {
                for (const bytes of node.delimited ? readFrames(msg.payload) : [msg.payload]) {
                    try {
                        decoded.push(convertPayload(payloadBudget, () => decodeToObject(messageType, messageType.decode(bytes), node)));
                    }
                    catch (exception) {
                        if (!(exception instanceof protobufjs.util.ProtocolError) || !forwardsIncomplete(exception, messageType)) {
                            throw exception;
                        }
                        // Warn once for each payload: a small delimited payload can have very many frames.
                        if (!incomplete) {
                            node.warn('Received message contains empty fields. Incomplete message will be forwarded.');
                            setStatus({fill: 'yellow', shape: 'dot', text: 'Message incomplete'});
                        }
                        incomplete = true;
                        decoded.push(convertPayload(payloadBudget, () => decodeToObject(messageType, exception.instance, node)));
                    }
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
