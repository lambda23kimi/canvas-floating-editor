# Canvas Floating Editor

English | [简体中文](README.zh.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [Español](README.es.md)

Edit any canvas node in a floating, native editor.

![Demo: select a note node, edit it in the floating editor, close back to the canvas](docs/assets/demo.gif)

## Why Canvas Floating Editor

A text node on a canvas can be edited in place by double-clicking it, but the editing area is only as big as the node. Write a little more, or add a table or a code block, and it gets cramped.

The plugin does it another way: select a node and click **Floating edit** in the toolbar. The content opens in a floating window, still in Obsidian's own editor. When you close the window, your changes are already saved.

- Text nodes and Markdown notes use Obsidian's own editor: live preview, source mode, links, undo, IME input, same as writing a note anywhere else. File nodes are handed to their own native views.
- Almost anything you can put on a canvas opens: text, link and group nodes, Markdown notes (including heading and block subpaths), Canvas and Bases files, images, PDFs, audio, video and other file types.
- Once the window is open, the cursor is already in the editor; just start typing, and everything is saved as you go. Native popovers such as the Bases filter and sort menus and link suggestions show up above the window. The window remembers its size (desktop).
- The interface follows the Obsidian app language: English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский. Anything else falls back to English.
- It does one thing only: edit the selected node in a floating window. No new panels, no second editor to learn, and the only settings are the window width/height and how file nodes open.

## What opens where

Select a single canvas node, then click **Floating edit** in the node toolbar, choose it from the node's context menu, or run the command **Open floating editor for selected canvas node** (you can bind a hotkey too).

| Node type | What opens | Where it saves |
| --- | --- | --- |
| Text | Native Markdown editor (live preview) with the node's raw Markdown | The node's `text` in the `.canvas` file |
| File — Markdown note | The real note in the native editor: live preview, source mode, properties, links, undo, and heading/block `subpath` all behave natively | The note file itself, via native saving |
| File — Canvas / Bases | The native Canvas or Bases editor, fully editable | That file, via its native view |
| File — image, PDF, audio, video, other | The native viewer for that file type (**Floating open**) | — (viewing only; PDF annotation works as natively supported) |
| Link | URL editor with validation, plus **Open in browser** | The node's `url` |
| Group | Label editor + the six preset canvas colors | The node's `label` / `color` |

![Floating editor over a canvas](docs/assets/screenshot.png)

## Details

- Saves as you type (debounced), and once more when the window closes
- Drag the bottom-right corner to resize the window; the size is remembered (desktop)
- Bases filter, sort, group and properties menus, link suggestions and context menus show above the floating window
- The cursor is in the editor when the window opens
- Pin the window and backdrop clicks or Esc will not close it; double-click the title bar to maximise or restore (desktop). Closing returns focus to the canvas with the node still selected
- With multiple nodes selected, no editor opens
- When the file a node points to cannot be found, you get a clear message instead of a silent failure
- Unknown node fields written by other plugins are kept as they are

## Settings

- **Editor width / height**: the floating window size in pixels (you can also drag the window)
- **File node opening mode**: follow the app default, or always open Markdown file nodes in live preview / source mode / reading view

## Notes and limitations

- Link nodes edit the URL only, with no embedded web preview: loading arbitrary pages in the editor is a security and privacy risk, and most sites do not allow framing. The canvas's own link preview stays behind the floating window. For safety, only `http:`, `https:`, `mailto:` and `tel:` links can be saved or opened.
- A group's background image cannot be edited here; its label and color can.
- The toolbar button and menu item are injected into the canvas UI, so a future Obsidian change may need the plugin to follow.
- Requires Obsidian **1.9.0+**, on desktop and mobile.
- **Mobile** has the same features as desktop: every node type, toolbar and long-press menu entries, the command, settings and autosave. The editor adapts to phone/tablet viewports and safe areas and stays above the soft keyboard; drag the bottom-right corner to resize.

## Privacy

The plugin runs entirely locally: no network requests, no telemetry, no account, and no paid features. It only reads and writes the canvases and files you open with it, plus its own settings.

## Installation

### Community plugins

Settings → Community plugins → Browse → search "Canvas Floating Editor" → Install → Enable.

### Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<vault>/.obsidian/plugins/canvas-floating-editor/`.
3. Open Settings → Community plugins and enable **Canvas Floating Editor**.

## Development

```bash
npm install
npm run dev     # esbuild watch → builds main.js in this directory
npm run build   # type check + production build
npm run lint    # official obsidianmd eslint rules
npm test        # unit tests for the node-data helpers
```

## License

Copyright (C) 2026 lambda23kimi. GPL-3.0-only. See [LICENSE](LICENSE) for the full text.
