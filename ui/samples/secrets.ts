import { secrets } from "bun";

const entry = { service: "my-cli", name: "github-token" };

await secrets.set({ ...entry, value: "ghp_example" });
const token = await secrets.get(entry);
await secrets.delete(entry);
