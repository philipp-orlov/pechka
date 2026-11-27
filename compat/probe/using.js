let log = []; { using x = { [Symbol.dispose]() { log.push("d"); } }; log.push("b"); } console.log(log.join() === "b,d" ? "PASS using" : "FAIL using: " + log);
