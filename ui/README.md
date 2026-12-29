# The web site of pechka

One page, made with React and Vite. The tabs come from [web-ui-kit](../../web-ui-kit), which must be next to pechka's folder.

## Work on it

1. Install: `pechka install`.
2. Start the development server: `pechka run dev`.
3. Build into `dist/`: `pechka run build`. `dist/` works at any path of a static web server.

## Where things are

| File | What it has |
|---|---|
| `samples/` | The code samples. Each is a program, and the `.out` file beside it is what it prints |
| `src/data/tools.ts`, `src/data/apis.ts` | The text for each tool and API |
| `src/data/figures.ts` | The benchmark figures, copied from the main README |
| `src/tiles.tsx` | The painted tiles |
| `src/styles.css` | The three themes (at the top) and the styles |

## After a change of pechka

1. Run the samples: `pechka run samples path/to/pechka`. It compares each output with its `.out` file.
2. If a new output is correct, add `--write` to store it.
3. If the figures in the main README changed, change `src/data/figures.ts` and the figures in the texts.

The runner checks only the types of `postgres`, `redis`, `s3`, `secrets` and `webview`: they need a service, a browser or the keychain.
