// Pure canvas node-data helpers. Kept free of Obsidian imports so they can
// be unit-tested with plain Node (see tests/node-data.test.mjs).

export type CanvasNodeType = 'text' | 'file' | 'link' | 'group';

export interface CanvasNodeDataLike {
	id?: string;
	type?: string;
	text?: string;
	file?: string;
	subpath?: string;
	url?: string;
	label?: string;
	color?: string;
	[key: string]: unknown;
}

const NODE_TYPES: ReadonlySet<string> = new Set(['text', 'file', 'link', 'group']);

/** Node types this plugin can open in the floating editor. */
export function isEditableNodeType(type: string | undefined): type is CanvasNodeType {
	return type !== undefined && NODE_TYPES.has(type);
}

/** File extensions Obsidian opens in its native Markdown editor. */
export function isMarkdownPath(path: string): boolean {
	return /\.(md|markdown)$/i.test(path);
}

/**
 * Validate a link-node URL. JSON Canvas does not constrain the format, but
 * the "open" action hands the URL to the OS/browser, so only an allowlist of
 * inert schemes is accepted. A shared .canvas could otherwise smuggle in
 * protocol-handler URLs (obsidian://, ms-msdt:, blob:, …) that execute
 * commands when an unsuspecting user clicks open.
 */
export type LinkUrlErrorKey = 'urlEmpty' | 'urlInvalid' | 'urlScheme';

export function validateLinkUrl(
	raw: string,
): { ok: true; url: string } | { ok: false; errorKey: LinkUrlErrorKey; scheme?: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, errorKey: 'urlEmpty' };
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, errorKey: 'urlInvalid' };
	}
	const allowed = new Set(['http:', 'https:', 'mailto:', 'tel:']);
	if (!allowed.has(parsed.protocol)) {
		return { ok: false, errorKey: 'urlScheme', scheme: parsed.protocol };
	}
	// Store the normalized form so what we validated is what gets opened.
	return { ok: true, url: parsed.href };
}

/** The six preset canvas colors (JSON Canvas canvasColor "1"–"6"). */
export const CANVAS_COLOR_PRESETS = ['1', '2', '3', '4', '5', '6'] as const;

export function isCanvasColorPreset(color: string | undefined): boolean {
	return color !== undefined && (CANVAS_COLOR_PRESETS as readonly string[]).includes(color);
}

/**
 * Return a copy of node data with `patch` applied. Keys patched to
 * `undefined` are removed (optional JSON Canvas fields should be absent,
 * not empty strings). Unknown extension fields are preserved untouched.
 */
export function applyNodePatch(
	data: CanvasNodeDataLike,
	patch: Record<string, unknown>,
): CanvasNodeDataLike {
	const next: CanvasNodeDataLike = { ...data };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) {
			delete next[key];
		} else {
			next[key] = value;
		}
	}
	return next;
}

/** Translation key for the toolbar / menu label of a node type. */
export function floatingActionKey(
	type: string | undefined,
	filePath?: string,
): 'floatingEdit' | 'floatingOpen' {
	if (type === 'file' && filePath && !isMarkdownPath(filePath) &&
		!/\.(canvas|base)$/i.test(filePath)) {
		return 'floatingOpen';
	}
	return 'floatingEdit';
}
