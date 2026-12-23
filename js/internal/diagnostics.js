// What the built-in modules publish on node:diagnostics_channel. `api` is that module once a program has loaded it:
// before that nothing can be subscribed, so nothing is published and the module is not loaded.
'use strict';

const diagnostics = {
    api: null,
    /// Whether somebody listens on the channel.
    wants(name) { return diagnostics.api !== null && diagnostics.api.hasSubscribers(name); },
    publish(name, message) { if (diagnostics.wants(name)) diagnostics.api.channel(name).publish(message); },
    /// The tracing channels of a name when somebody listens on one of them, else null.
    tracing(name) {
        if (diagnostics.api === null) return null;
        const channels = diagnostics.api.tracingChannel(name);
        return channels.hasSubscribers ? channels : null;
    },
};
module.exports = diagnostics;
