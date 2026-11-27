try { const r = new WeakRef({}); console.log(typeof r.deref === "function" ? "PASS weakref" : "FAIL weakref: value"); } catch (e) { console.log('FAIL weakref: ' + e); }
