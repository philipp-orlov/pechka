try { console.log(typeof globalThis === "object" ? "PASS globalThis" : "FAIL globalThis"); } catch (e) { console.log('FAIL json_modules_gt: ' + e); }
