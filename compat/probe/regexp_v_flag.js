try { console.log(/[\p{L}--[a-z]]/v.test("A") && !/[\p{L}--[a-z]]/v.test("a") ? "PASS regexp_v_flag" : "FAIL regexp_v_flag: value"); } catch (e) { console.log('FAIL regexp_v_flag: ' + e); }
