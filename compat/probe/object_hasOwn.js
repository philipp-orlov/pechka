try { console.log(Object.hasOwn({a:1}, "a") && Object.fromEntries([["a",1]]).a === 1 ? "PASS object_hasOwn" : "FAIL object_hasOwn"); } catch (e) { console.log('FAIL object_hasOwn: ' + e); }
