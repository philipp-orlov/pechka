const { tiles } = await (await fetch("/api/tiles")).json();
document.querySelector("h1")!.textContent += `: ${tiles}`;
