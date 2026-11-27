try { let r; class A { static { r = 5; } } console.log(r === 5 ? "PASS static_block" : "FAIL static_block: value"); } catch (e) { console.log('FAIL static_block: ' + e); }
