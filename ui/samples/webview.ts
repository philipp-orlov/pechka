const view = new Bun.WebView({ width: 1280, height: 800, backend: "chrome" });

await view.navigate("https://example.com");
console.log(view.title);

const links = await view.evaluate("document.links.length");
await view.click("a");
await Bun.write("page.png", await view.screenshot());
view.close();
