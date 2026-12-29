import { renderToString } from "react-dom/server";

function Card({ name, tags }: { name: string; tags: string[] }) {
  return (
    <article>
      <h2>{name}</h2>
      <ul>{tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>
    </article>
  );
}

console.log(renderToString(<Card name="Stove" tags={["small", "warm"]} />));
