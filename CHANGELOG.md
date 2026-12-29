# Changelog

## 1.0.3

- Pin the floating editor: while pinned, clicking the backdrop or pressing Esc no longer closes it, so a stray click on the canvas behind it cannot end the editing session. The close button still closes it.
- Double-click the title bar to maximise the floating editor, and double-click again to restore it (desktop).
- Closing the editor — Esc included — returns focus to the canvas with the same node re-selected, so keyboard flow continues where it left off.

## 1.0.2

- Addressed the Obsidian community directory review feedback: removed all CSS `:has()` selectors from `styles.css` (mobile sheet/form container alignment, backdrop-blur suppression, and the empty embedded-view toolbar row now use state classes set from TypeScript, with identical appearance and behaviour), and release assets now carry GitHub artifact attestations (build provenance for `main.js`, `manifest.json`, and `styles.css`).

## 1.0.1

- Documentation and metadata fixes: LICENSE is now the unmodified GPL-3.0 text so GitHub detects the license correctly (copyright notice moved to the README), the manifest gained an `authorUrl`, the READMEs give the concrete BRAT repository address, and CONTRIBUTING now describes the i18n workflow (UI strings follow the Obsidian app language with English as default/fallback).

## 1.0.0

- File nodes now open in the floating editor: Markdown notes in the real native editor (including heading/block subpaths), Canvas and Base files in their native editors, and images, PDFs, audio, and video in their native viewers.
- Link nodes: floating URL editor with validation and open-in-browser.
- Group nodes: floating label and preset-color editor.
- New command: "Open floating editor for selected canvas node".
- New setting: file node opening mode (app default, Live Preview, source, reading).
- Missing-file nodes show a clear message instead of failing silently.
- Fixed native view layout inside the floating window for non-Markdown files.
- UI language now follows the Obsidian app language automatically (English, Simplified/Traditional Chinese, Japanese, Korean, Spanish, French, German, Portuguese, Russian; English fallback), including toolbar tooltips, menus, command, settings, and notices.
- Fixed Bases filter/sort/group/properties menus (and other native popovers) opening behind the floating window when editing a `.base` node.
- Settings order is now width, height, then file node opening mode; the editor is focused on open.
- Full mobile support with feature parity: on phones the editor is a native-style bottom sheet (full-bleed width, large top radius, grabber, centred title, raised circular buttons, seamless borderless editor surface, grouped form surfaces), safe-area and soft-keyboard aware, with touch resize, 44px touch targets, and long-press menu entry. Desktop appearance is unchanged.
- Mobile open/close smoothness: the native editor mounts as the sheet slide-in settles instead of blocking it, focus waits for the slide so the soft keyboard does not fight the animation, visual-viewport updates are coalesced without relayouting the canvas behind the sheet, and content stays in place while the sheet slides down.
- Mobile link/group forms are centred cards that track the visible area above the soft keyboard (previously bottom sheets the keyboard could cover completely); phone editor sheets likewise ride up above the keyboard. The text editor is pre-warmed at idle time and reused, so sheets open with content sooner.
- Audit hardening: link URLs are allowlisted to http/https/mailto/tel; edits save to the node captured at open even if selection changes, with external-change conflict detection; clearing a group label/color now actually clears it; toolbar button survives multiple canvas tabs; rapid open/close and plugin disable leave no stray UI; settings values are validated.
