// blob: URLs from URL.createObjectURL.
'use strict';
const urls = new Map();
let next = 1;
module.exports = {
    createObjectURL(blob) {
        const id = `blob:nodedata:${(next++).toString(16).padStart(8, '0')}-pechka`;
        urls.set(id, blob);
        return id;
    },
    revokeObjectURL(url) { urls.delete(String(url)); },
    lookup(url) { return urls.get(url); },
};
