try { console.log(new Intl.NumberFormat("en-US").format(1234.5) === "1,234.5" ? "PASS intl_number" : "FAIL intl_number: value"); } catch (e) { console.log('FAIL intl_number: ' + e); }
