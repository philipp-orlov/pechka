try { const e = new Error("x", { cause: 1 }); console.log(e.cause === 1 ? "PASS error_cause" : "FAIL error_cause: value"); } catch (e) { console.log('FAIL error_cause: ' + e); }
