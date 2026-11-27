try { async function f() { return 1; } f().then(v => console.log(v === 1 ? "PASS async_function" : "FAIL async_function: value")); } catch (e) { console.log('FAIL async_function: ' + e); }
