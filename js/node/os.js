// node:os.
'use strict';

const info = native.osInfo();
const signals = native.platform === 'darwin' ? {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6, SIGBUS: 10, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 30,
    SIGSEGV: 11, SIGUSR2: 31, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 20, SIGCONT: 19, SIGSTOP: 17, SIGTSTP: 18,
    SIGTTIN: 21, SIGTTOU: 22, SIGURG: 16, SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28, SIGIO: 23,
    SIGINFO: 29, SIGSYS: 12,
} : {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10,
    SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGSTKFLT: 16, SIGCONT: 18, SIGSTOP: 19,
    SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28,
    SIGIO: 29, SIGPOLL: 29, SIGPWR: 30, SIGSYS: 31,
};
const errno = {};
for (let e = 1; e < 134; e++) {
    const [name] = native.fs.errname(-e);
    if (name !== 'UNKNOWN') errno[name] = e;
}
// (Two names for one number where the system has it so.)
if (errno.EOPNOTSUPP === undefined) errno.EOPNOTSUPP = errno.ENOTSUP;
if (errno.EWOULDBLOCK === undefined) errno.EWOULDBLOCK = errno.EAGAIN;

module.exports = {
    EOL: '\n',
    devNull: '/dev/null',
    arch: () => native.arch,
    platform: () => native.platform,
    type: () => info.sysname,
    release: () => info.release,
    version: () => info.version,
    machine: () => info.machine,
    hostname: () => (native.hostname ? native.hostname() : native.osInfo().hostname),
    homedir: () => process.env.HOME || '/',
    tmpdir: () => {
        let t = process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
        if (t.length > 1 && t.endsWith('/')) t = t.slice(0, -1);
        return t;
    },
    endianness: () => 'LE',
    uptime: () => native.osInfo().uptime,
    loadavg: () => native.osInfo().loadavg,
    totalmem: () => info.totalmem,
    freemem: () => native.osInfo().freemem,
    availableParallelism: () => info.cpus,
    cpus: () => Array.from({ length: info.cpus }, () => ({ model: info.machine, speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } })),
    networkInterfaces: () => ({}),
    userInfo(options) {
        // The system's user database, whatever the environment says. (Windows: the environment.)
        const user = native.proc.user ? native.proc.user() : [process.env.USERNAME || '', process.env.USERPROFILE || '', null];
        if (user === null) throw require('internal/errors').uvException(-errno.ENOENT, 'uv_os_get_passwd');
        const [username, homedir, shell] = options && options.encoding === 'buffer' ? user.map((s) => s && Buffer.from(s)) : user;
        return { uid: process.getuid(), gid: process.getgid(), username, homedir, shell };
    },
    getPriority: () => 0,
    setPriority: () => {},
    constants: {
        signals, errno,
        priority: { PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0, PRIORITY_ABOVE_NORMAL: -7, PRIORITY_HIGH: -14, PRIORITY_HIGHEST: -20 },
        dlopen: process.platform === 'linux' ? { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 256, RTLD_LOCAL: 0, RTLD_DEEPBIND: 8 }
            : process.platform === 'darwin' ? { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 8, RTLD_LOCAL: 4 } : { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 256, RTLD_LOCAL: 0 },
        UV_UDP_REUSEADDR: 4,
    },
};
