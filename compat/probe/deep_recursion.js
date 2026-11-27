try { function r(n) { return n ? 1 + r(n - 1) : 0; } console.log(r(5000) === 5000 ? "PASS deep_recursion" : "FAIL deep_recursion: value"); } catch (e) { console.log('FAIL deep_recursion: ' + e); }
