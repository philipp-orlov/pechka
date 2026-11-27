try { const m = /a(b)/d.exec("xab"); console.log(m.indices[1][0] === 2 ? "PASS regexp_d_flag" : "FAIL regexp_d_flag: value"); } catch (e) { console.log('FAIL regexp_d_flag: ' + e); }
