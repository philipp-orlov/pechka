try { const f = new FinalizationRegistry(() => {}); f.register({}, 1); console.log("PASS finalization_registry"); } catch (e) { console.log('FAIL finalization_registry: ' + e); }
