try { console.log("Å".normalize("NFC") === "Å" && "Å".normalize("NFD").length === 2 ? "PASS normalize" : "FAIL normalize: value"); } catch (e) { console.log('FAIL normalize: ' + e); }
