try { function F() { return new.target === F; } console.log(new F() instanceof F && !F() ? "PASS new_target" : "FAIL new_target: value"); } catch (e) { console.log('FAIL new_target: ' + e); }
