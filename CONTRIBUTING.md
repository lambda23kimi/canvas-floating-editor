# Contributing

Thanks for helping improve Canvas Floating Editor.

## Setup

```bash
npm install
npm run dev     # esbuild watch; point a test vault's plugin folder at this repo
```

## Before opening a pull request

- `npm run build` passes (type-check + production bundle)
- `npm run lint` reports 0 errors and 0 warnings (official obsidianmd rules)
- `npm test` passes
- UI text goes through `src/i18n.ts` and follows the Obsidian app language (English is the default/fallback, sentence case); new strings need all 10 languages. CSS classes use the `cfe-` prefix
- Canvas runtime access stays defensive (optional chaining, try/catch) with a file-level fallback, since the Canvas API is not public yet
- `main.js` and `data.json` are build/runtime artifacts and are never committed

## Reporting bugs

Include your Obsidian version, the node type involved, and steps to reproduce. A minimal `.canvas` file that triggers the issue helps a lot.
