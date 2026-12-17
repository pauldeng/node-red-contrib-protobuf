const protobufjs = require('protobufjs');
const descriptor = require('protobufjs/ext/descriptor');
const { Root } = protobufjs;
const fs = require('fs');
const path = require('path');

// Split a comma-separated proto path into the array protobuf.js expects,
// or pass a single path (or already-split array) straight through.
function splitProtopath (protopath) {
    if (Array.isArray(protopath)) {
        return protopath;
    }
    const paths = protopath.split(',').map((part) => part.trim());
    return paths.length > 1 ? paths : paths[0];
}

// protobuf.js has more Google files than the ones that it uses from memory, such as descriptor.proto.
const GOOGLE_FILES = path.join(path.dirname(require.resolve('protobufjs')), 'google', 'protobuf') + path.sep;

// protobuf.js looks for an import next to the file that imports it. If it is not there, look in the
// folder of each configured file, as protoc does with --proto_path, and then in protobuf.js itself.
function addImportFolders (root, paths) {
    const resolvePath = root.resolvePath;
    const folders = [...new Set(paths.map((file) => path.dirname(file))), path.resolve(GOOGLE_FILES, '..', '..')];
    root.resolvePath = (origin, target) => {
        const first = resolvePath(origin, target);
        // A configured file has no origin. It is only where its path says.
        if (!origin || fs.existsSync(first)) {
            return first;
        }
        const candidates = folders.map((folder) => path.join(folder, target));
        const found = candidates.find((file) => fs.existsSync(file));
        if (!found) {
            // Watch each place where the import can appear.
            root.files.push(...candidates.filter((file) => file !== first && fs.existsSync(path.dirname(file))));
        }
        return found || first;
    };
}

// A binary FileDescriptorSet (made by protoc --descriptor_set_out) is chosen by its extension.
const DESCRIPTOR_FILE = /\.(binpb|desc|protoset)$/i;

// Give the fields and oneofs of a descriptor set the names that the .proto parser gives them.
// fromDescriptor() takes a field name from jsonName, and protoc makes jsonName in a different way.
// Returns [type, field id, jsonName] for each changed field, because ProtoJSON needs the original.
function useProtoFileNames (set, keepCase) {
    const { camelCase, lcFirst } = protobufjs.util;
    const GROUP = 10;
    const jsonNames = [];
    const setName = (field, isEdition) => {
        field.jsonName = keepCase ? field.name : camelCase(field.name);
        // In an edition, this type can only be a DELIMITED field, which keeps its own name.
        // protoc does not write it there, but protobuf.js does.
        if (field.type === GROUP && !isEdition) {
            field.jsonName = lcFirst(field.typeName.split('.').pop());
        }
    };
    const visit = (message, scope, isEdition, bundled) => {
        if (message.options && message.options.mapEntry) {
            return;
        }
        const type = `${scope}.${message.name}`;
        // For a .proto file, protobuf.js uses its own copy of the Google types, and that copy has fixed names.
        const bundledFields = bundled?.[message.name]?.fields || {};
        for (const field of message.field) {
            jsonNames.push([type, field.number, field.jsonName || protobufjs.util.jsonName(field.name)]);
            setName(field, isEdition);
            field.jsonName = Object.keys(bundledFields).find((name) => bundledFields[name].id === field.number) || field.jsonName;
        }
        message.extension.forEach((field) => setName(field, isEdition));
        if (!keepCase) {
            message.oneofDecl.forEach((oneof) => { oneof.name = camelCase(oneof.name); });
        }
        message.nestedType.forEach((nested) => visit(nested, type, isEdition));
    };
    for (const file of set.file) {
        const bundled = protobufjs.common.get(file.name)?.nested?.google?.nested?.protobuf?.nested;
        const isEdition = file.syntax === 'editions';
        file.messageType.forEach((message) => visit(message, file.package ? `.${file.package}` : '', isEdition, bundled));
        file.extension.forEach((field) => setName(field, isEdition));
    }
    return jsonNames;
}

// Load a descriptor set. root.files is the path itself, not the source names inside
// the set, so the watcher sees the file that changes.
function loadDescriptor (file, keepCase, root) {
    root.files.push(file);
    const bytes = fs.readFileSync(file);
    let loaded;
    try {
        const set = descriptor.FileDescriptorSet.decode(bytes);
        const jsonNames = useProtoFileNames(set, keepCase);
        loaded = Root.fromDescriptor(set);
        jsonNames.forEach(([type, id, jsonName]) => { loaded.lookupType(type).fieldsById[id].jsonName = jsonName; });
        // Generate the code of each type now. A name that only a .proto file would reject, such as
        // 1field, then fails here and not at the first message (CVE-2026-144580).
        collectTypeNames(loaded).forEach((name) => loaded.lookupType(name).setup());
    }
    catch (error) {
        throw new Error(`${file} is not a usable descriptor set (make it with --include_imports): ${error.message}`, { cause: error });
    }
    if (collectTypeNames(loaded).length === 0) {
        throw new Error(`${file} has no message type.`);
    }
    loaded.files = root.files;
    return loaded;
}

// Load one or more proto files, or one descriptor set, into a protobuf.js Root.
// The caller can pass the Root: loadSync fills root.files with every path it
// tried before it reads one, so the list is still there after a throw.
function loadProtoRoot (protopath, keepCase, root = new Root()) {
    const paths = [].concat(splitProtopath(protopath));
    if (paths.some((file) => DESCRIPTOR_FILE.test(file))) {
        if (paths.length > 1) {
            throw new Error('A descriptor file (.binpb, .desc, .protoset) must be the only path.');
        }
        return loadDescriptor(paths[0], keepCase === true, root);
    }
    addImportFolders(root, paths);
    return root.loadSync(paths, { keepCase: keepCase === true });
}

// The files on disk that a load used or tried. protobuf.js lists bundled
// Google types ("google/protobuf/timestamp.proto") too, and it always uses the
// bundled copy, even if a real file has that path. Those are not watched, and
// neither are the Google files in the folder of protobuf.js.
function filesToWatch (root) {
    return root.files.filter((file) => file && !protobufjs.common.get(file) && !file.startsWith(GOOGLE_FILES));
}

// Parse an inline protobuf definition string into a Root. Inline schemas
// are self-contained: protobuf.js cannot resolve `import` from text.
function parseProtoContent (content, keepCase) {
    const source = (content || '').trim();
    if (!source) {
        throw new Error('No inline protobuf definition.');
    }
    return protobufjs.parse(source, { keepCase: keepCase === true }).root;
}

// Load the proto types from either a file path or inline content. Shared by
// the runtime node and the validate endpoint so they never load differently.
function loadProtoTypes (opts, root) {
    if (opts.sourceType === 'inline') {
        return parseProtoContent(opts.protocontent, opts.keepCase);
    }
    return loadProtoRoot(opts.protopath, opts.keepCase, root);
}

// Collect the fully-qualified names of every message type in a root,
// including types nested inside other messages.
function collectTypeNames (root) {
    const names = [];
    (function walk (namespace) {
        (namespace.nestedArray || []).forEach((child) => {
            if (child instanceof protobufjs.Type) {
                names.push(child.fullName.replace(/^\./, ''));
            }
            if (child.nestedArray) {
                walk(child);
            }
        });
    })(root);
    return names.sort();
}

module.exports = function (RED) {
    // Library collection that stores inline .proto definitions saved from
    // the editor (Save/Open buttons next to the inline editor).
    RED.library.register('protobuf');

    // Validate a proto source and return its message type names. Gated at
    // flows.write so it grants no capability a deploy-capable user lacks,
    // and it only loads the supplied path or inline content - it never
    // lists directories.
    RED.httpAdmin.post('/protobuf-file/types', RED.auth.needsPermission('flows.write'), function (req, res) {
        const body = req.body || {};
        const sourceType = body.sourceType || 'file';
        if (sourceType !== 'inline' && !((body.protopath || '').trim())) {
            res.json({ ok: false, error: 'No proto path supplied.' });
            return;
        }
        try {
            const root = loadProtoTypes(body);
            // protobuf.js checks the field types of a file, but not of inline text.
            root.resolveAll();
            res.json({ ok: true, types: collectTypeNames(root) });
        }
        catch (error) {
            res.json({ ok: false, error: ('Proto file could not be loaded. ' + (error.message || error)).slice(0, 500) });
        }
    });

    function ProtoFileNode (config) {
        RED.nodes.createNode(this, config);
        this.sourceType = config.sourceType || 'file';
        this.protocontent = config.protocontent || '';
        this.protopath = splitProtopath(config.protopath || '');
        this.watchFile = config.watchFile !== false;
        this.keepCase = config.keepCase;
        const protoFileNode = this;
        let reloadTimer = null;

        let watchedFiles = [];

        // Returns the error of a failed load, and keeps the last good schema.
        const load = function () {
            const root = new Root();
            try {
                protoFileNode.protoTypes = loadProtoTypes(protoFileNode, root);
                watchedFiles = filesToWatch(root);
                return null;
            }
            catch (error) {
                // Keep watching what was watched, and add the files that this load tried.
                // An absent file or import is then loaded when it appears.
                watchedFiles = [...new Set([...watchedFiles, ...filesToWatch(root)])];
                return error;
            }
        };
        const reportError = (error) => protoFileNode.error('Proto file could not be loaded. ' + error);
        protoFileNode.closeWatchers = function () {
            (protoFileNode.protoFileWatchers || []).forEach((watcher) => watcher.close());
            protoFileNode.protoFileWatchers = [];
        };
        const loadFromDisk = function (isReload) {
            let before;
            let error;
            do {
                // Watch before the load, so that a change during the load starts a reload.
                // If the load finds other imports, watch those and load again.
                before = watchedFiles.join();
                protoFileNode.watchProtopath();
                // A configured file can be absent for a moment during a save: wait for it.
                if (isReload && ![].concat(protoFileNode.protopath).every((configured) => fs.existsSync(configured))) {
                    return;
                }
                // An absent import is tried: the load works if the import is no longer needed.
                error = load();
            } while (watchedFiles.join() !== before);
            if (error) {
                reportError(error);
            }
            else if (isReload) {
                protoFileNode.log('Protobuf file changed on disk. Reloaded.');
            }
        };
        protoFileNode.watchProtopath = function () {
            protoFileNode.closeWatchers();
            for (const watchedFile of watchedFiles) {
                const watchedDir = path.dirname(watchedFile);
                const watchedName = path.basename(watchedFile);
                try {
                    const watcher = fs.watch(watchedDir, (_eventType, filename) => {
                        if (filename && filename.toString() !== watchedName) {
                            return;
                        }
                        // Editors and fs.watch can fire several events per save,
                        // so changes are batched into a single reload of all files.
                        clearTimeout(reloadTimer);
                        reloadTimer = setTimeout(loadFromDisk, 50, true);
                    });
                    watcher.on('error', (error) => {
                        protoFileNode.error(`Error watching ${watchedFile} on disk: ` + error);
                        protoFileNode.protoFileWatchers = (protoFileNode.protoFileWatchers || []).filter((openWatcher) => openWatcher !== watcher);
                        watcher.close();
                    });
                    protoFileNode.protoFileWatchers.push(watcher);
                }
                catch (error) {
                    protoFileNode.error(`Error when trying to watch ${watchedFile} on disk: ` + error);
                }
            }
        };
        protoFileNode.on('close', () => {
            clearTimeout(reloadTimer);
            protoFileNode.closeWatchers();
        });
        // Inline definitions have no file to watch.
        if (protoFileNode.sourceType !== 'inline' && protoFileNode.watchFile) {
            watchedFiles = filesToWatch({ files: [].concat(protoFileNode.protopath) });
            loadFromDisk(false);
        }
        else {
            const error = load();
            if (error) {
                reportError(error);
            }
        }
    }
    RED.nodes.registerType('protobuf-file', ProtoFileNode);
};
