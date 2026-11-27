try { const a = []; a[1e7] = 1; console.log(a.length === 1e7 + 1 ? "PASS sparse_array" : "FAIL sparse_array: value"); } catch (e) { console.log('FAIL sparse_array: ' + e); }
