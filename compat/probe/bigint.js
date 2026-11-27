try { console.log(2n ** 64n === 18446744073709551616n && BigInt.asUintN(8, 257n) === 1n ? "PASS bigint" : "FAIL bigint: value"); } catch (e) { console.log('FAIL bigint: ' + e); }
