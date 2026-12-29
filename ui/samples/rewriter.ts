const page = new Response('<h1>Hi</h1><a href="http://example.com">read</a>');

const rewriter = new HTMLRewriter()
  .on("h1", { element: (el) => void el.setInnerContent("Good morning") })
  .on('a[href^="http:"]', {
    element(el) {
      el.setAttribute("href", el.getAttribute("href")!.replace("http:", "https:"));
      el.setAttribute("rel", "noopener");
    },
  });

console.log(await rewriter.transform(page).text());
