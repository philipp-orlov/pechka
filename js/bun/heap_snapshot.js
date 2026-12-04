// Bun.generateHeapSnapshot and node:v8's heap snapshots. The engine counts the heap's bytes and gives no walk of its
// objects, so a snapshot here is true and small: the root, and one node that stands for the whole heap with its size.
'use strict';

function heapBytes() { return process.memoryUsage().heapUsed; }

/// JavaScriptCore's form, as Bun's default: nodes are [id, size, class, flags], edges [from, to, type, data].
function jsc() {
    return {
        version: 3,
        type: 'Inspector',
        nodes: [0, 0, 0, 0, 1, heapBytes(), 1, 0],
        nodeClassNames: ['<root>', 'Heap'],
        edges: [0, 1, 0, 0],
        edgeTypes: ['Internal', 'Property', 'Index', 'Variable'],
        edgeNames: [],
    };
}

/// V8's form (a .heapsnapshot file for Chrome's tools), as text.
function v8() {
    return JSON.stringify({
        snapshot: {
            meta: {
                node_fields: ['type', 'name', 'id', 'self_size', 'edge_count', 'trace_node_id', 'detachedness'],
                node_types: [['hidden', 'array', 'string', 'object', 'code', 'closure', 'regexp', 'number', 'native', 'synthetic',
                    'concatenated string', 'sliced string', 'symbol', 'bigint', 'object shape'], 'string', 'number', 'number', 'number', 'number', 'number'],
                edge_fields: ['type', 'name_or_index', 'to_node'],
                edge_types: [['context', 'element', 'property', 'internal', 'hidden', 'shortcut', 'weak'], 'string_or_number', 'node'],
                trace_function_info_fields: ['function_id', 'name', 'script_name', 'script_id', 'line', 'column'],
                trace_node_fields: ['id', 'function_info_index', 'count', 'size', 'children'],
                sample_fields: ['timestamp_us', 'last_assigned_id'],
                location_fields: ['object_index', 'script_id', 'line', 'column'],
            },
            node_count: 3,
            edge_count: 2,
            trace_function_count: 0,
        },
        // The root, the roots of the collector, and the heap as one native node.
        nodes: [9, 0, 1, 0, 1, 0, 0, 9, 1, 2, 0, 1, 0, 0, 8, 2, 3, heapBytes(), 0, 0, 0],
        edges: [1, 0, 7, 1, 0, 14],
        trace_function_infos: [],
        trace_tree: [],
        samples: [],
        locations: [],
        strings: ['', '(GC roots)', '(heap)'],
    });
}

function generateHeapSnapshot(format, encoding) {
    if (format === 'v8') {
        if (encoding === undefined) return v8();
        if (encoding !== 'arraybuffer') throw new TypeError("Expected 'arraybuffer' or undefined as second argument");
        const bytes = Buffer.from(v8());
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (typeof format === 'string' && format !== 'jsc') throw new TypeError("Expected 'v8' or 'jsc' or undefined");
    return jsc();
}

/// v8.getHeapSnapshot: the V8 form as a stream of bytes.
function getHeapSnapshot() {
    const { Readable } = require('node/stream');
    class HeapSnapshotReadable extends Readable {
        _read() {
            this.push(Buffer.from(v8()));
            this.push(null);
        }
    }
    return new HeapSnapshotReadable();
}

/// v8.writeHeapSnapshot: the V8 form in a file; the name is node's when none is given.
function writeHeapSnapshot(path, options) {
    if (path === undefined) {
        const d = new Date();
        const two = (n) => String(n).padStart(2, '0');
        path = `Heap-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-${process.pid}-0.heapsnapshot`;
    } else if (typeof path !== 'string') {
        throw require('internal/errors').makeError(TypeError, 'ERR_INVALID_ARG_TYPE',
            `The "path" argument must be of type string. Received ${path === null ? 'null' : typeof path === 'object' ? 'an instance of ' + path.constructor.name : `type ${typeof path} (${String(path)})`}`);
    }
    require('node/fs').writeFileSync(path, v8());
    return path;
}

module.exports = { generateHeapSnapshot, getHeapSnapshot, writeHeapSnapshot };
