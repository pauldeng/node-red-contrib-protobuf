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
    else if (config.bytesType === 'Base64Url') {
        options.bytes = String;
    }
    else if (config.bytesType !== 'Buffer') {
        options.bytes = String;
    }
    options.defaults = config.decodeDefaults === true;
    if (config.decodeArrays === true) {
        options.arrays = true;
    }
    if (config.decodeObjects === true) {
        options.objects = true;
    }
    if (config.decodeOneofs === true) {
        options.oneofs = true;
    }
    if (config.decodeJson === true) {
        options.json = true;
    }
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
        const value = object[field.name];
        if (value === undefined || value === null) {
            continue;
        }
        if (field.type === 'bytes') {
            if (field.map) {
                for (const key of Object.keys(value)) {
                    value[key] = toBase64Url(value[key]);
                }
            }
            else if (field.repeated) {
                object[field.name] = value.map(toBase64Url);
            }
            else {
                object[field.name] = toBase64Url(value);
            }
        }
        else if (field.resolvedType && field.resolvedType.fieldsArray) {
            if (field.map) {
                for (const key of Object.keys(value)) {
                    convertBytesToBase64Url(field.resolvedType, value[key]);
                }
            }
            else if (field.repeated) {
                for (const item of value) {
                    convertBytesToBase64Url(field.resolvedType, item);
                }
            }
            else {
                convertBytesToBase64Url(field.resolvedType, value);
            }
        }
    }
    return object;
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

        const { setStatus, completeWithError, completeWithoutError, resolveMessageType } = createNodeHelpers(node);

        // decode() errors have no cause. An error with a cause comes from the output format.
        function completeWithDecodeError (msg, done, exception) {
            if (exception.cause) {
                completeWithError(msg, done, exception, 'Output format failed');
                return;
            }
            completeWithError(msg, done, new Error(`Wire format is invalid: ${exception.message}`), 'Wire format invalid');
        }

        node.on('input', function (msg, send, done) {
            const messageType = resolveMessageType(msg, done);
            if (!messageType) return;

            if (node.delimited) {
                let reader;
                try {
                    reader = protobufjs.Reader.create(msg.payload);
                }
                catch (exception) {
                    completeWithError(msg, done, new Error(`Wire format is invalid: ${exception.message}`), 'Wire format invalid');
                    return;
                }
                const decodedMessages = [];
                let incomplete = false;
                while (reader.pos < reader.len) {
                    try {
                        // Skip the whole frame first: a ProtocolError must not leave the reader
                        // inside a frame, and skip() throws if the frame is cut short.
                        const length = reader.size();
                        const start = reader.pos;
                        reader.skip(length);
                        const message = messageType.decode(reader.buf.subarray(start, reader.pos));
                        decodedMessages.push(decodeToObject(messageType, message, node));
                    }
                    catch (exception) {
                        if (exception instanceof protobufjs.util.ProtocolError) {
                            if (!forwardsIncomplete(exception, messageType)) {
                                completeWithError(msg, done, missingError(exception), 'Required field missing');
                                return;
                            }
                            node.warn('Received message contains empty fields. Incomplete message will be forwarded.');
                            setStatus({fill: 'yellow', shape: 'dot', text: 'Message incomplete'});
                            incomplete = true;
                            decodedMessages.push(decodeToObject(messageType, exception.instance, node));
                            continue;
                        }
                        completeWithDecodeError(msg, done, exception);
                        return;
                    }
                }
                if (decodedMessages.length === 0) {
                    node.warn('Delimited payload is empty. Nothing to decode.');
                    setStatus({fill: 'yellow', shape: 'dot', text: 'Payload empty'});
                    completeWithoutError(done);
                    return;
                }
                if (!incomplete) {
                    setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
                }
                if (node.delimitedOutput === 'array') {
                    msg.payload = decodedMessages;
                    send(msg);
                }
                else {
                    for (const decodedMessage of decodedMessages) {
                        const outMsg = RED.util.cloneMessage(msg);
                        outMsg.payload = decodedMessage;
                        send(outMsg);
                    }
                }
                completeWithoutError(done);
                return;
            }

            try {
                const message = messageType.decode(msg.payload);
                msg.payload = decodeToObject(messageType, message, node);
            }
            catch (exception) {
                if (exception instanceof protobufjs.util.ProtocolError) {
                    if (!forwardsIncomplete(exception, messageType)) {
                        completeWithError(msg, done, missingError(exception), 'Required field missing');
                        return;
                    }
                    node.warn('Received message contains empty fields. Incomplete message will be forwarded.');
                    setStatus({fill: 'yellow', shape: 'dot', text: 'Message incomplete'});
                    msg.payload = decodeToObject(messageType, exception.instance, node);
                    send(msg);
                    completeWithoutError(done);
                    return;
                }
                completeWithDecodeError(msg, done, exception);
                return;
            }

            setStatus({fill: 'green', shape: 'dot', text: 'Processed'});
            send(msg);
            completeWithoutError(done);
        });
    }
    RED.nodes.registerType('decode', ProtobufDecodeNode);
};
