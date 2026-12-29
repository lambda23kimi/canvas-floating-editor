import {
	Plugin,
	PluginSettingTab,
	Setting,
	App,
	Modal,
	Notice,
	TFile,
	WorkspaceLeaf,
	MarkdownView,
	EventRef,
	setIcon,
	SettingDefinitionItem,
	normalizePath,
	getLanguage,
	Platform,
} from 'obsidian';
import {
	CanvasNodeDataLike,
	applyNodePatch,
	floatingActionKey,
	isEditableNodeType,
	isMarkdownPath,
	validateLinkUrl,
	CANVAS_COLOR_PRESETS,
} from './node-data';
import {
	resolveLanguage,
	translate,
	SupportedLanguage,
	TranslationKey,
} from './i18n';

// ─── Settings ──────────────────────────────────────────────────────────────

type FileOpenMode = 'default' | 'live-preview' | 'source' | 'reading';

interface CanvasFloatingEditorSettings {
	modalWidth: number;
	modalHeight: number;
	fileOpenMode: FileOpenMode;
}

const DEFAULT_SETTINGS: CanvasFloatingEditorSettings = {
	modalWidth: 760,
	modalHeight: 560,
	fileOpenMode: 'default',
};

// ─── Canvas runtime typings ─────────────────────────────────────────────────
// The Canvas API is not part of the official public API yet; these are the
// minimal shapes we rely on. All access is defensive (optional calls + try).

interface CanvasNodeLike {
	getData?: () => CanvasNodeDataLike | null;
	setData?: (data: CanvasNodeDataLike) => void;
	/** Group nodes ignore label/color removal via setData; these clear them. */
	setLabel?: (label: string) => void;
	setColor?: (color: string) => void;
	x?: number;
	y?: number;
}

interface CanvasLike {
	nodes?: Map<string, CanvasNodeLike>;
	selection?: Set<CanvasNodeLike>;
	requestSave?: () => void;
}

interface CanvasViewLike {
	canvas?: CanvasLike;
	file?: TFile | null;
	containerEl?: HTMLElement;
}

interface CanvasContext {
	canvas: CanvasLike | null;
	canvasFile: TFile | null;
	canvasNode: CanvasNodeLike | null;
}

/** getData() that tolerates a changed internal API shape, not just null. */
function safeGetData(node: CanvasNodeLike | null | undefined): CanvasNodeDataLike | null {
	try {
		if (!node || typeof node.getData !== 'function') return null;
		const data = node.getData();
		return data && typeof data === 'object' ? data : null;
	} catch {
		return null;
	}
}

/** Node lookup that tolerates canvas.nodes no longer being a Map. */
function safeNodeById(canvas: CanvasLike | null, id: string | null): CanvasNodeLike | null {
	try {
		if (!canvas || !id || typeof canvas.nodes?.get !== 'function') return null;
		return canvas.nodes.get(id) ?? null;
	} catch {
		return null;
	}
}

/** Selection size, or null when the runtime shape is unrecognisable. */
function safeSelectionSize(canvas: CanvasLike | null): number | null {
	const size = canvas?.selection?.size;
	return typeof size === 'number' ? size : null;
}

/** Keep only string fields; a damaged .canvas must not crash the modal. */
function normalizeNodeData(data: CanvasNodeDataLike): CanvasNodeDataLike {
	const next: CanvasNodeDataLike = { ...data };
	for (const key of ['id', 'type', 'text', 'file', 'subpath', 'url', 'label', 'color'] as const) {
		if (next[key] !== undefined && typeof next[key] !== 'string') delete next[key];
	}
	return next;
}

function sanitizeSize(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value)
		? Math.min(4000, Math.max(200, Math.round(value)))
		: fallback;
}

// ─── Owner document helpers ──────────────────────────────────────────────────
// Obsidian 1.16's multi-document model (settings in its own document,
// pop-out windows, phone sidebar sheets) means UI can live outside the
// main document. Body classes, listeners, observers, timers and viewport
// reads must follow the element's own document/window, or they land in
// the wrong document (observed: modal in the Settings document while
// cfe-modal-open went to the main document, so popovers were not lifted).

function docOf(el: Element | null | undefined): Document {
	return el?.ownerDocument ?? document;
}

type OwnerWindow = Window & {
	Event: typeof Event;
	ResizeObserver: typeof ResizeObserver;
	MutationObserver: typeof MutationObserver;
};

function winOf(el: Element | null | undefined): OwnerWindow {
	return docOf(el).defaultView ?? window;
}

// ─── Plugin ──────────────────────────────────────────────────────────────────

export default class CanvasFloatingEditorPlugin extends Plugin {
	settings: CanvasFloatingEditorSettings = DEFAULT_SETTINGS;
	/** UI language, following the Obsidian app language (English fallback). */
	lang: SupportedLanguage = 'en';

	/** Translate a UI string into the app language. */
	t(key: TranslationKey, params?: Record<string, string>): string {
		return translate(this.lang, key, params);
	}
	/** Documents we have attached observer/listeners/body classes to. */
	attachedDocs = new Map<Document, MutationObserver>();
	clickHandler: ((e: MouseEvent) => void) | null = null;
	pointerHandler: ((e: PointerEvent) => void) | null = null;
	contextMenuHandler: ((e: MouseEvent) => void) | null = null;
	lastInteractedNodeEl: HTMLElement | null = null;
	lastToolbarEl: HTMLElement | null = null;
	toolbarEnsureScheduled = false;
	activeModal: FloatingEditorModal | null = null;
	/** Set on unload so queued rAF callbacks cannot re-inject UI. */
	unloaded = false;
	/**
	 * Pre-warmed native editor (mobile only). Creating a WorkspaceLeaf +
	 * MarkdownView + CodeMirror is the single most expensive step of
	 * opening a text node; doing it once at idle time and reusing the
	 * view makes the sheet open with content instead of a blank sheet
	 * that pops full half a second later.
	 */
	pooledLeaf: WorkspaceLeaf | null = null;
	pooledView: MarkdownView | null = null;
	poolWarming = false;
	/** When the user last clicked / right-clicked a canvas node (menu guard). */
	lastCanvasInteractionAt = 0;

	async onload() {
		this.lang = resolveLanguage(getLanguage());
		await this.loadSettings();

		// 1. Attach to the main document (DOM observer for context-menu
		//    items and toolbar re-attachment, interaction listeners, and
		//    the body.cfe-mobile class on mobile), and to every pop-out
		//    window document as it opens. Other documents that can host
		//    our modal (e.g. Settings) are attached lazily in onOpen.
		this.createInteractionHandlers();
		this.attachDocument(document);
		this.registerEvent(this.app.workspace.on('window-open', (_win, win) => {
			this.attachDocument(win.document);
		}));
		this.registerEvent(this.app.workspace.on('window-close', (_win, win) => {
			this.detachDocument(win.document);
		}));

		// 2. Poll safety net for the toolbar button
		this.injectToolbarButton();

		this.addCommand({
			id: 'open-floating-editor',
			name: this.t('commandName'),
			checkCallback: (checking) => {
				const ctx = this.findSelectedCanvasContext();
				if (!ctx) return false;
				if (!checking) this.openFloatingEditorForContext(ctx, null);
				return true;
			},
		});

		this.addSettingTab(new CanvasFloatingEditorSettingTab(this.app, this));

		// Pre-warm the pooled editor at idle time (mobile only; desktop
		// CPUs mount fast enough and behaviour there stays untouched).
		if (Platform.isMobile) {
			window.setTimeout(() => { void this.warmEditorPool(); }, 1500);
		}
	}

	/** Create the pooled MarkdownView once, off the user's critical path. */
	async warmEditorPool() {
		if (!Platform.isMobile || this.unloaded || this.poolWarming ||
			this.pooledLeaf || this.activeModal) return;
		this.poolWarming = true;
		try {
			const leaf = new (WorkspaceLeaf as unknown as { new (app: App): WorkspaceLeaf })(this.app);
			const view = new MarkdownView(leaf);
			await leaf.open(view);
			const state = view.getState();
			state.mode = 'source';
			await view.setState(state, {} as Parameters<MarkdownView['setState']>[1]);
			view.setViewData('', true);
			if (this.unloaded) {
				leaf.detach();
			} else {
				this.pooledLeaf = leaf;
				this.pooledView = view;
			}
		} catch (e) {
			console.warn('[CanvasFloatingEditor] editor pre-warm failed:', e);
		} finally {
			this.poolWarming = false;
		}
	}

	/** Take the pooled editor for a text-node modal, if it is ready. */
	takePooledEditor(): { leaf: WorkspaceLeaf; view: MarkdownView } | null {
		if (!this.pooledLeaf || !this.pooledView) return null;
		const taken = { leaf: this.pooledLeaf, view: this.pooledView };
		this.pooledLeaf = null;
		this.pooledView = null;
		return taken;
	}

	/**
	 * Return a text-node editor to the pool for the next open. Content is
	 * cleared with clear=true, which resets the document (and its undo
	 * history) so nothing from one node can leak into the next.
	 */
	returnPooledEditor(leaf: WorkspaceLeaf, view: MarkdownView) {
		if (this.unloaded || this.pooledLeaf) {
			try { leaf.detach(); } catch { /* ignore */ }
			return;
		}
		try {
			view.setViewData('', true);
			(view as unknown as { containerEl: HTMLElement }).containerEl.remove();
			this.pooledLeaf = leaf;
			this.pooledView = view;
		} catch {
			try { leaf.detach(); } catch { /* ignore */ }
		}
	}

	onunload() {
		this.unloaded = true;
		this.activeModal?.forceClose();
		this.activeModal = null;
		try { this.pooledLeaf?.detach(); } catch { /* ignore */ }
		this.pooledLeaf = null;
		this.pooledView = null;
		// Detach from every document we touched (main, pop-outs, modal
		// hosts): observers, listeners, body classes, injected buttons.
		for (const doc of Array.from(this.attachedDocs.keys())) {
			this.detachDocument(doc);
		}
		this.lastInteractedNodeEl = null;
		this.lastToolbarEl = null;
		this.toolbarEnsureScheduled = false;
	}

	/**
	 * Attach observer + interaction listeners + body classes to a
	 * document (idempotent). The observer constructor must come from
	 * that document's window, and element checks must not use
	 * `instanceof HTMLElement` (elements from another document fail it).
	 */
	attachDocument(doc: Document) {
		if (this.unloaded || this.attachedDocs.has(doc) || !doc.body) return;
		// Mobile gets larger touch targets via styles.css (body.cfe-mobile).
		if (Platform.isMobile) doc.body.addClass('cfe-mobile');
		const Observer = doc.defaultView?.MutationObserver ?? MutationObserver;
		const observer = new Observer((mutations) => {
			this.handleDomMutations(doc, mutations);
		});
		observer.observe(doc.body, { childList: true, subtree: true });
		this.attachedDocs.set(doc, observer);
		if (this.clickHandler) doc.addEventListener('click', this.clickHandler);
		if (this.contextMenuHandler) doc.addEventListener('contextmenu', this.contextMenuHandler);
		if (this.pointerHandler) doc.addEventListener('pointerdown', this.pointerHandler);
	}

	detachDocument(doc: Document) {
		const observer = this.attachedDocs.get(doc);
		if (observer) {
			observer.disconnect();
			this.attachedDocs.delete(doc);
		}
		if (this.clickHandler) doc.removeEventListener('click', this.clickHandler);
		if (this.pointerHandler) doc.removeEventListener('pointerdown', this.pointerHandler);
		if (this.contextMenuHandler) doc.removeEventListener('contextmenu', this.contextMenuHandler);
		doc.body?.removeClass('cfe-modal-open');
		doc.body?.removeClass('cfe-mobile');
		const injected = doc.querySelectorAll('.cfe-float-btn');
		for (let i = 0; i < injected.length; i++) {
			injected[i]?.remove();
		}
	}

	async loadSettings() {
		let saved: Partial<CanvasFloatingEditorSettings> | null = null;
		try {
			saved = (await this.loadData()) as Partial<CanvasFloatingEditorSettings> | null;
		} catch (e) {
			console.warn('[CanvasFloatingEditor] failed to load settings, using defaults:', e);
		}
		const merged = { ...DEFAULT_SETTINGS, ...saved };
		merged.modalWidth = sanitizeSize(merged.modalWidth, DEFAULT_SETTINGS.modalWidth);
		merged.modalHeight = sanitizeSize(merged.modalHeight, DEFAULT_SETTINGS.modalHeight);
		if (!['default', 'live-preview', 'source', 'reading'].includes(merged.fileOpenMode)) {
			merged.fileOpenMode = 'default';
		}
		this.settings = merged;
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	// ─── 1. Context menu injection ───────────────────────────────────────────

	handleDomMutations(doc: Document, mutations: MutationRecord[]) {
		// While the floating editor is open, DOM churn is the embedded
		// native view (typing, Bases); toolbar/menu injection is neither
		// needed nor wanted then. This also keeps typing cost at zero.
		if (this.unloaded || this.activeModal) return;
		// Only mutations that could affect the node toolbar or a menu
		// are worth a follow-up check. Canvas pan/zoom and node
		// re-renders churn the DOM constantly on mobile; running the
		// toolbar ensure (document queries) on every such burst is
		// wasted main-thread work during gestures.
		let toolbarRelevant = false;
		for (const mutation of mutations) {
			for (let i = 0; i < mutation.addedNodes.length; i++) {
				const node = mutation.addedNodes[i] as HTMLElement | undefined;
				// nodeType, not instanceof: elements from another
				// document fail `instanceof HTMLElement`.
				if (!node || node.nodeType !== 1) continue;

				// Native menus mount as body-level .menu elements; only
				// scan a subtree when it could plausibly contain one.
				if (node.classList?.contains('menu')) {
					this.tryInjectMenuItem(node);
				} else if (node.parentElement === doc.body) {
					const menu = node.querySelector<HTMLElement>(':scope > .menu');
					if (menu) this.tryInjectMenuItem(menu);
				}
				if (!toolbarRelevant &&
					(node.classList?.contains('canvas-menu') ||
						node.querySelector?.('.canvas-menu'))) {
					toolbarRelevant = true;
				}
			}
			if (!toolbarRelevant) {
				for (let i = 0; i < mutation.removedNodes.length; i++) {
					const node = mutation.removedNodes[i] as HTMLElement | undefined;
					if (node && node.nodeType === 1 &&
						(node.classList?.contains('canvas-menu') ||
							node.querySelector?.('.cfe-float-btn'))) {
						toolbarRelevant = true;
						break;
					}
				}
			}
		}

		// The node toolbar gets rebuilt on resize/move/render with no
		// click event, wiping our injected button. Re-attach on the next
		// frame so it reappears as instantly as the native icons. The
		// 400ms poll remains as the safety net for any rebuild shape
		// the relevance filter above does not recognise.
		if (toolbarRelevant) this.scheduleToolbarEnsure();
	}

	/**
	 * rAF-debounced ensureToolbarButton: coalesces mutation bursts (e.g.
	 * during a resize drag) into at most one check per frame.
	 */
	scheduleToolbarEnsure() {
		if (this.unloaded || this.activeModal || this.toolbarEnsureScheduled) return;
		this.toolbarEnsureScheduled = true;
		winOf(this.lastInteractedNodeEl).requestAnimationFrame(() => {
			this.toolbarEnsureScheduled = false;
			if (!this.unloaded && !this.activeModal) this.ensureToolbarButton();
		});
	}

	/**
	 * Only treat the open menu as a canvas node menu when the currently
	 * selected canvas node (canvas selects a node on right-click) belongs to
	 * an active canvas view. This avoids injecting into unrelated menus.
	 */
	isActiveCanvasNodeMenu(): HTMLElement | null {
		const node = this.findActiveCanvasNode();
		if (!node) return null;
		return this.isSingleEditableNode(node) ? node : null;
	}

	tryInjectMenuItem(menuEl: HTMLElement) {
		// While the floating editor is open, menus belong to the embedded
		// native view (Bases filter/sort/…, editor context menu); never
		// inject our entry into those.
		if (this.activeModal || this.unloaded) return;
		if (menuEl.dataset.cfeInjected) return;
		// Only canvas node menus: the user must have just interacted with a
		// canvas node. Without this, any menu opened while a node happens to
		// be selected (file explorer, ribbon, …) would get our entry. Not
		// marking yet lets a later mutation retry if selection settles late.
		if (Date.now() - this.lastCanvasInteractionAt > 3000) return;

		const canvasNode = this.isActiveCanvasNodeMenu();
		if (!canvasNode) return;
		if (menuEl.querySelector('.cfe-menu-item')) {
			menuEl.dataset.cfeInjected = 'true';
			return;
		}

		// 1.16 menus are grouped cards: .menu > .menu-scroll >
		// .menu-group (items carry data-section) + .menu-separator.
		// Appending to the .menu root orphaned our entry outside the
		// cards (below the fold on phones, after the red Remove item
		// on desktop). Join the canvas group instead, like a native
		// entry. Older flat menus get the entry before the danger
		// section, separated from it.
		const scroll = menuEl.querySelector<HTMLElement>(':scope > .menu-scroll') ?? menuEl;
		const groups = Array.from(scroll.querySelectorAll<HTMLElement>(':scope > .menu-group'));
		if (groups.length === 0 && !scroll.querySelector('.menu-item')) {
			// Menu element mounted before its items; retry shortly
			// instead of marking injected and landing in the wrong place.
			const attempts = Number(menuEl.dataset.cfeAttempts ?? 0);
			if (attempts < 10 && menuEl.isConnected) {
				menuEl.dataset.cfeAttempts = String(attempts + 1);
				winOf(menuEl).setTimeout(() => this.tryInjectMenuItem(menuEl), 50);
			}
			return;
		}
		menuEl.dataset.cfeInjected = 'true';

		const newItem = scroll.createDiv('menu-item tappable cfe-menu-item');
		const iconEl = newItem.createDiv('menu-item-icon');
		setIcon(iconEl, 'pencil-ruler');
		newItem.createDiv({ cls: 'menu-item-title', text: this.actionLabelFor(canvasNode) });

		if (groups.length > 0) {
			const target = groups.find((g) => g.querySelector('[data-section="canvas"]'))
				?? groups.find((g) => !g.querySelector('.menu-item.is-label'))
				?? groups[0];
			newItem.setAttribute('data-section', 'canvas');
			target?.appendChild(newItem);
		} else {
			newItem.setAttribute('data-section', 'canvas-floating-editor');
			const danger = scroll.querySelector<HTMLElement>(
				':scope > .menu-item.is-warning, :scope > .menu-item[data-section="danger"]',
			);
			if (danger) {
				const prev = danger.previousElementSibling;
				if (prev?.classList.contains('menu-separator')) {
					scroll.insertBefore(newItem, prev);
				} else {
					scroll.insertBefore(newItem, danger);
					const separator = scroll.createDiv('menu-separator');
					scroll.insertBefore(separator, danger);
				}
			} else {
				scroll.appendChild(newItem);
			}
		}

		newItem.addEventListener('click', () => {
			menuEl.dispatchEvent(new (winOf(menuEl).Event)('close-menu', { bubbles: true }));
			this.openFloatingEditor(canvasNode);
		});
	}

	// ─── 2. Floating toolbar button injection ────────────────────────────────

	/** Interaction handlers, registered per document by attachDocument. */
	createInteractionHandlers() {
		// Fast path: inject while the user interacts with a node
		this.clickHandler = (e: MouseEvent) => {
			const target = e.target as HTMLElement;
			if (!target) return;

			const canvasNode = target.closest<HTMLElement>('.canvas-node');
			if (!canvasNode) return;
			this.lastInteractedNodeEl = canvasNode;
			this.lastCanvasInteractionAt = Date.now();

			winOf(canvasNode).requestAnimationFrame(() => {
				if (this.unloaded || this.activeModal) return;
				if (!this.isSingleEditableNode(canvasNode)) {
					this.removeToolbarButton();
					return;
				}
				this.injectButtonIntoToolbar(canvasNode);
			});
		};

		this.contextMenuHandler = (e: MouseEvent) => {
			const target = e.target as HTMLElement;
			const canvasNode = target?.closest<HTMLElement>('.canvas-node');
			if (canvasNode) {
				this.lastInteractedNodeEl = canvasNode;
				this.lastCanvasInteractionAt = Date.now();
			}
		};

		// Touch (and pen/mouse) press: record the node at press time so a
		// mobile long-press menu, which may not fire click/contextmenu the
		// same way as desktop, still passes the menu-injection guard and
		// resolves to the pressed node.
		this.pointerHandler = (e: PointerEvent) => {
			const target = e.target as HTMLElement;
			const canvasNode = target?.closest<HTMLElement>('.canvas-node');
			if (canvasNode) {
				this.lastInteractedNodeEl = canvasNode;
				this.lastCanvasInteractionAt = Date.now();
			}
		};

	}

	injectToolbarButton() {
		// Backup safety net (the DOM observer above is the primary trigger):
		// periodic re-check while a node is selected. Cheap: remembered
		// element or early exit when nothing is selected.
		this.registerInterval(
			window.setInterval(() => {
				if (this.unloaded || this.activeModal) return;
				// Skip while every attached document is hidden.
				if (Array.from(this.attachedDocs.keys()).every((d) => d.hidden)) return;
				if (this.app.workspace.getLeavesOfType('canvas').length === 0) return;
				this.ensureToolbarButton();
			}, 400),
		);
	}

	/**
	 * Poll safety net: make sure the selected node's toolbar carries our
	 * button. Avoids the full-document toolbar search whenever possible.
	 */
	ensureToolbarButton() {
		if (this.unloaded || this.activeModal) return;
		const node = this.findActiveCanvasNode();
		if (!node || !this.isSingleEditableNode(node)) {
			this.removeToolbarButton();
			return;
		}

		// Toolbar element from a previous injection is still in the DOM and
		// belongs to the same canvas view as the selected node?
		const wrapper = node.closest<HTMLElement>('.canvas-wrapper');
		if (this.lastToolbarEl?.isConnected && wrapper?.contains(this.lastToolbarEl)) {
			if (!this.lastToolbarEl.querySelector('.cfe-float-btn')) {
				// Rebuilt/wiped toolbar: re-attach our button
				this.appendToolbarButton(this.lastToolbarEl, node);
			} else {
				this.appendToolbarButton(this.lastToolbarEl, node);
			}
			return;
		}
		this.removeToolbarButton();
		this.injectButtonIntoToolbar(node);
	}

	/**
	 * The node toolbar (.canvas-menu) lives inside the same .canvas-wrapper
	 * as the node. Locate it there — never by scanning the whole document,
	 * which is slow and can match an unrelated toolbar (Bases, other
	 * plugins). Geometry is only a fallback within the wrapper.
	 */
	injectButtonIntoToolbar(nodeEl: HTMLElement) {
		const wrapper = nodeEl.closest<HTMLElement>('.canvas-wrapper');
		if (!wrapper) return;

		let toolbar = wrapper.querySelector<HTMLElement>('.canvas-menu');
		if (toolbar && !toolbar.querySelector(':scope > button, :scope > .clickable-icon')) {
			toolbar = null;
		}
		if (!toolbar) {
			const nodeRect = nodeEl.getBoundingClientRect();
			const candidates = wrapper.querySelectorAll<HTMLElement>('div');
			for (let i = 0; i < candidates.length; i++) {
				const div = candidates[i];
				if (!div || nodeEl.contains(div) || div === nodeEl) continue;
				const buttons = div.querySelectorAll(':scope > button, :scope > .clickable-icon');
				if (buttons.length < 2 || buttons.length > 8) continue;
				const divRect = div.getBoundingClientRect();
				if (divRect.width === 0 && divRect.height === 0) continue;
				const verticalDist = nodeRect.top - divRect.bottom;
				const horizontalAlign = Math.abs(
					divRect.left + divRect.width / 2 - nodeRect.left - nodeRect.width / 2,
				);
				if (verticalDist >= -5 && verticalDist <= 100 && horizontalAlign < 150) {
					toolbar = div;
					break;
				}
			}
		}
		if (!toolbar) return;
		// Never leave a second button behind in another canvas tab.
		if (this.lastToolbarEl && this.lastToolbarEl !== toolbar) {
			this.lastToolbarEl.querySelector('.cfe-float-btn')?.remove();
		}
		this.lastToolbarEl = toolbar;
		this.appendToolbarButton(toolbar, nodeEl);
	}

	/**
	 * Append the floating edit/open button to a toolbar (idempotent).
	 */
	appendToolbarButton(toolbar: HTMLElement, nodeEl: HTMLElement) {
		const existing = toolbar.querySelector<HTMLElement>('.cfe-float-btn');
		if (existing) {
			// Selection may have moved to another node type; keep tooltip
			// fresh, but only write when it actually changed (this runs
			// on the poll/observer path).
			const label = this.actionLabelFor(nodeEl);
			if (existing.getAttribute('aria-label') !== label) {
				existing.setAttribute('aria-label', label);
			}
			return;
		}

		// clickable-icon: same styling as the native toolbar icons
		const btn = toolbar.createEl('button', {
			cls: 'clickable-icon cfe-float-btn',
			attr: { 'aria-label': this.actionLabelFor(nodeEl) },
		});
		setIcon(btn, 'pencil-ruler');

		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			e.preventDefault();
			const currentNode = this.findActiveCanvasNode() ?? nodeEl;
			if (!this.isSingleEditableNode(currentNode)) return;
			this.openFloatingEditor(currentNode);
		});
	}

	// ─── Helpers ─────────────────────────────────────────────────────────────

	findActiveCanvasNode(): HTMLElement | null {
		const recent = this.lastInteractedNodeEl;
		if (recent?.isConnected && (
			recent.classList.contains('is-focused') ||
			recent.classList.contains('is-selected') ||
			recent.classList.contains('is-editing')
		)) {
			return recent;
		}

		// Several Canvas tabs can each retain a focused node. Prefer the
		// node in the most recent (active) leaf; never guess across tabs.
		const nodes: HTMLElement[] = [];
		for (const doc of this.attachedDocs.keys()) {
			nodes.push(...Array.from(doc.querySelectorAll<HTMLElement>(
				'.canvas-node.is-focused, .canvas-node.is-selected, .canvas-node.is-editing',
			)));
		}
		if (nodes.length === 0) {
			nodes.push(...Array.from(document.querySelectorAll<HTMLElement>(
				'.canvas-node.is-focused, .canvas-node.is-selected, .canvas-node.is-editing',
			)));
		}
		const activeContainer = (this.app.workspace.getMostRecentLeaf()?.view as CanvasViewLike | undefined)?.containerEl;
		if (activeContainer) {
			const inActive = nodes.filter((n) => activeContainer.contains(n));
			if (inActive.length === 1) return inActive[0] ?? null;
			if (inActive.length > 1) return null;
		}
		return nodes.length === 1 ? nodes[0] ?? null : null;
	}

	removeToolbarButton() {
		this.lastToolbarEl?.querySelector('.cfe-float-btn')?.remove();
		this.lastToolbarEl = null;
	}

	isSingleEditableNode(nodeEl: HTMLElement): boolean {
		const context = this.findCanvasContext(nodeEl);
		if (!context.canvas || safeSelectionSize(context.canvas) !== 1) return false;
		return isEditableNodeType(safeGetData(context.canvasNode)?.type);
	}

	/** Label for the toolbar/menu entry, based on the node's type. */
	actionLabelFor(nodeEl: HTMLElement): string {
		const data = safeGetData(this.findCanvasContext(nodeEl).canvasNode);
		return this.t(floatingActionKey(data?.type, data?.file));
	}

	/**
	 * Context of the single selected node, for the command palette entry.
	 * Prefers the active canvas leaf; falls back to a unique candidate.
	 */
	findSelectedCanvasContext(): CanvasContext | null {
		const candidates: CanvasContext[] = [];
		for (const leaf of this.app.workspace.getLeavesOfType('canvas')) {
			const view = leaf.view as CanvasViewLike;
			const canvas = view?.canvas;
			if (!canvas || safeSelectionSize(canvas) !== 1) continue;
			const node = (typeof canvas.selection?.values === 'function' ? Array.from(canvas.selection.values())[0] : null) ?? null;
			if (!node || !isEditableNodeType(safeGetData(node)?.type)) continue;
			const ctx: CanvasContext = { canvas, canvasFile: view.file ?? null, canvasNode: node };
			if (leaf === this.app.workspace.getMostRecentLeaf()) return ctx;
			candidates.push(ctx);
		}
		return candidates.length === 1 ? candidates[0] ?? null : null;
	}

	/** Find the Canvas runtime belonging to this DOM node, not another tab. */
	findCanvasForNode(nodeEl: HTMLElement): CanvasLike | null {
		const nodeRoot = nodeEl.closest<HTMLElement>('.canvas-node') ?? nodeEl;
		const leaves = this.app.workspace.getLeavesOfType('canvas');
		for (const leaf of leaves) {
			const view = leaf.view as CanvasViewLike;
			if (view.containerEl?.contains(nodeRoot)) return view.canvas ?? null;
		}
		return null;
	}

	/**
	 * Resolve the canvas runtime objects for the given node element.
	 * Node instances are resolved in order: canvas.selection → data-id →
	 * CSS transform position match.
	 */
	findCanvasContext(nodeEl: HTMLElement): CanvasContext {
		const nodeRoot = nodeEl.closest<HTMLElement>('.canvas-node') ?? nodeEl;

		const leaves = this.app.workspace.getLeavesOfType('canvas');
		for (const leaf of leaves) {
			const view = leaf.view as CanvasViewLike;
			const canvas = view?.canvas;
			if (!canvas || !view.containerEl?.contains(nodeRoot)) continue;

			const canvasFile: TFile | null = view.file ?? null;
			const selectionSize = safeSelectionSize(canvas) ?? 0;
			if (selectionSize > 1) {
				return { canvas, canvasFile, canvasNode: null };
			}

			// 1) Resolve by the clicked DOM node's id first. This prevents
			// multi-selection from selecting an unrelated node.
			let canvasNode: CanvasNodeLike | null = null;
			const nodeId = nodeRoot.dataset?.id ?? null;
			canvasNode = safeNodeById(canvas, nodeId);

			// 2) Selection is only safe when this DOM node itself is selected.
			// Never use selection[0] for an unrelated or stale DOM element.
			if (!canvasNode && (
				nodeRoot.classList.contains('is-selected') ||
				nodeRoot.classList.contains('is-focused') ||
				nodeRoot.classList.contains('is-editing')
			)) {
				try {
					const sel = typeof canvas.selection?.values === 'function' ? Array.from(canvas.selection.values()) : [];
					if (sel.length === 1) canvasNode = sel[0] ?? null;
				} catch {
					/* ignore */
				}
			}

			// 3) CSS transform position match fallback
			if (!canvasNode && typeof canvas.nodes?.values === 'function') {
				const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(
					nodeRoot.getAttribute('style') ?? '',
				);
				if (m && m[1] !== undefined && m[2] !== undefined) {
					const x = parseFloat(m[1]);
					const y = parseFloat(m[2]);
					try {
						for (const n of canvas.nodes.values()) {
							if (Math.abs((n.x ?? NaN) - x) < 0.5 && Math.abs((n.y ?? NaN) - y) < 0.5) {
								canvasNode = n;
								break;
							}
						}
					} catch {
						/* internal shape changed; file fallback remains */
					}
				}
			}

			return { canvas, canvasFile, canvasNode };
		}

		return { canvas: null, canvasFile: null, canvasNode: null };
	}

	// ─── Floating editor ─────────────────────────────────────────────────────

	openFloatingEditor(nodeEl: HTMLElement) {
		if (this.activeModal || !this.isSingleEditableNode(nodeEl)) return;
		this.openFloatingEditorForContext(this.findCanvasContext(nodeEl), nodeEl);
	}

	openFloatingEditorForContext(ctx: CanvasContext, nodeEl: HTMLElement | null) {
		if (this.activeModal) return;
		if (!isEditableNodeType(safeGetData(ctx.canvasNode)?.type)) return;
		const modal = new FloatingEditorModal(this.app, this, ctx, nodeEl);
		this.activeModal = modal;
		modal.open();
	}

	clearActiveModal(modal: FloatingEditorModal) {
		if (this.activeModal === modal) this.activeModal = null;
	}
}

// ─── Floating Editor Modal ─────────────────────────────────────────────────
// Embeds Obsidian's native MarkdownView (CodeMirror, live preview WYSIWYG).

class FloatingEditorModal extends Modal {
	plugin: CanvasFloatingEditorPlugin;
	nodeEl: HTMLElement | null;
	ctx: CanvasContext;
	nodeData: CanvasNodeDataLike;

	mdLeaf: WorkspaceLeaf | null = null;
	mdView: MarkdownView | null = null;
	/** True when mdLeaf/mdView came from the plugin's pre-warmed pool. */
	mdFromPool = false;
	/** Leaf hosting a real file (file nodes); independent of any workspace leaf. */
	fileLeaf: WorkspaceLeaf | null = null;
	/** Pending link/group patch flushed on close. */
	pendingPatch: Record<string, unknown> | null = null;
	/** Set in onClose; async mount continuations must bail out after close. */
	closed = false;
	/** Save-failure notices are shown at most once per modal. */
	noticeShown = false;

	originalText: string = '';
	hasRawSource: boolean = false;
	/** True once the editor (or fallback textarea) actually holds the node text. */
	textLoaded = false;

	// Autosave
	changeRef: EventRef | null = null;
	autoSaveTimer: number | null = null;

	// Manual resize (persisted to settings)
	resizeObserver: ResizeObserver | null = null;
	resizeSaveTimer: number | null = null;

	// Mobile / viewport handling
	/** Current editor size in px (CSS vars); starts from settings. */
	editorWidth = 760;
	editorHeight = 560;
	/** visualViewport height (shrinks when the soft keyboard opens). */
	viewportHeight: number | null = null;
	/**
	 * Vertical shift (px, --cfe-vv-shift) keeping the modal inside the
	 * visual viewport: centred forms track the visible centre, phone
	 * sheets ride up by the keyboard inset. On iOS the layout viewport
	 * does not shrink for the keyboard, so without this the bottom of
	 * the modal sits behind the keyboard.
	 */
	viewportShift = 0;
	viewportHandler: (() => void) | null = null;
	fullscreenBtn: HTMLElement | null = null;
	pinBtn: HTMLElement | null = null;
	/** Pinned: backdrop clicks and Esc no longer close the modal. */
	pinned = false;
	/** Capture-phase guards enforcing the pinned state; removed on close. */
	pinKeyHandler: ((e: KeyboardEvent) => void) | null = null;
	pinBackdropHandler: ((e: MouseEvent) => void) | null = null;
	/** Set by explicit close paths (close button, Done, unload). */
	allowClose = false;
	/** Element focused before the modal opened (usually the canvas). */
	returnFocusEl: HTMLElement | null = null;
	/** rAF handle coalescing visualViewport updates (mobile keyboard). */
	viewportRaf: number | null = null;
	/** Last style attribute written, to skip no-op style writes. */
	lastStyleAttr = '';
	/** The .modal-container wrapping this modal (state classes for CSS). */
	modalContainerEl: HTMLElement | null = null;

	constructor(app: App, plugin: CanvasFloatingEditorPlugin, ctx: CanvasContext, nodeEl: HTMLElement | null) {
		super(app);
		this.plugin = plugin;
		this.ctx = ctx;
		this.nodeEl = nodeEl;
		this.nodeData = normalizeNodeData(safeGetData(ctx.canvasNode) ?? {});
		const active = nodeEl?.ownerDocument.activeElement;
		this.returnFocusEl = active && active !== nodeEl?.ownerDocument.body
			? (active as HTMLElement)
			: null;
	}

	/** The document/window this modal actually opened in (1.16 multi-doc). */
	get ownerDoc(): Document {
		return docOf(this.modalEl);
	}

	get ownerWin(): OwnerWindow {
		return winOf(this.modalEl);
	}

	get nodeType(): string {
		return this.nodeData.type ?? 'text';
	}

	async onOpen() {
		const { contentEl } = this;
		// Native popovers spawned from inside the modal (Bases filter/sort/
		// properties menus, link suggestions, context menus) mount on <body>
		// at --layer-popover (30), below the modal layer (50), so they would
		// open behind this this.ownerWin. The body class lets styles.css lift them
		// above the modal only while it is open.
		this.plugin.attachDocument(this.ownerDoc);
		this.ownerDoc.body.addClass('cfe-modal-open');

		this.modalEl.addClass('cfe-modal');
		if (Platform.isMobile) {
			this.modalEl.addClass('cfe-mobile-modal');
			if (Platform.isPhone) this.modalEl.addClass('cfe-phone-modal');
		}
		this.editorWidth = this.plugin.settings.modalWidth;
		this.editorHeight = this.plugin.settings.modalHeight;
		if (Platform.isPhone) {
			// Phone: open as a near-full-screen bottom sheet (styles.css),
			// not at the desktop size preference. Touch-resize still
			// adjusts within the session; the size is not persisted (see
			// the ResizeObserver guard), so desktop settings stay intact.
			this.editorWidth = this.ownerWin.innerWidth;
			this.editorHeight = Math.round(
				(this.ownerWin.visualViewport?.height ?? this.ownerWin.innerHeight) * 0.94,
			);
		}
		this.applyModalStyle();

		this.modalEl.addClass(`cfe-kind-${this.nodeType}`);
		if (Platform.isMobile && (this.nodeType === 'link' || this.nodeType === 'group')) {
			// Short forms are centred cards on mobile, not bottom sheets:
			// a bottom-anchored form is exactly where the soft keyboard
			// lands, so it ended up completely hidden behind it.
			this.modalEl.addClass('cfe-mobile-form');
			this.cancelNativeSlideIn();
		}
		// Mirror the modal's mobile shape onto its .modal-container so
		// styles.css can align the container (bottom sheet vs centred
		// card) and drop backdrop blur with plain class selectors.
		// The CSS parent-selector equivalents were flagged by the official
		// plugin review for their style-invalidation cost.
		const container = this.modalEl.parentElement;
		if (container?.hasClass('modal-container')) {
			this.modalContainerEl = container;
			if (this.modalEl.hasClass('cfe-mobile-modal')) container.addClass('cfe-container-mobile');
			if (this.modalEl.hasClass('cfe-phone-modal')) container.addClass('cfe-container-phone');
			if (this.modalEl.hasClass('cfe-mobile-form')) container.addClass('cfe-container-form');
		}
		this.setTitle(this.titleForNode());
		this.addFullscreenButton();
		this.addPinButton();
		this.modalEl.querySelector('.modal-close-button')
			?.addEventListener('click', () => { this.allowClose = true; }, true);
		this.installPinGuards();
		this.installTitleDoubleClick();
		if (Platform.isMobile && (this.nodeType === 'text' || this.nodeType === 'file')) {
			this.addTouchResizeHandle();
		}
		this.watchVisualViewport();

		// Track manual resizing via the CSS `resize: both` handle and persist
		// the chosen size back to the plugin settings (debounced). Mobile
		// sheet sizes are viewport-derived and never persisted, so mobile
		// does not observe at all (one less callback during the animation).
		this.resizeObserver = Platform.isMobile ? null : new this.ownerWin.ResizeObserver(() => {
			// Use border-box dimensions: settings values feed the CSS `width`/
			// `height` properties (box-sizing: border-box), so measuring the
			// content box instead would shrink the saved size on every cycle.
			const width = this.modalEl.offsetWidth;
			const height = this.modalEl.offsetHeight;
			if (width < 200 || height < 200) return;
			// A small window caps the modal at 90vw/85vh; that compressed
			// size is not the user's preference and must not overwrite it.
			if (this.modalEl.hasClass('cfe-fullscreen')) return;
			if (width >= this.ownerWin.innerWidth * 0.9 - 2 ||
				height >= this.ownerWin.innerHeight * 0.85 - 2) return;
			// Skip no-op observations (e.g. the initial layout pass)
			if (width === this.plugin.settings.modalWidth && height === this.plugin.settings.modalHeight) {
				return;
			}
			this.plugin.settings.modalWidth = width;
			this.plugin.settings.modalHeight = height;
			if (this.resizeSaveTimer !== null) {
				this.ownerWin.clearTimeout(this.resizeSaveTimer);
			}
			this.resizeSaveTimer = this.ownerWin.setTimeout(() => {
				this.resizeSaveTimer = null;
				void this.plugin.saveSettings();
			}, 500);
		});
		// Link/group forms size to content; only editor-sized modals persist size.
		if (this.nodeType === 'text' || this.nodeType === 'file') {
			this.resizeObserver?.observe(this.modalEl);
		}

		// Mobile: mounting the native editor (CodeMirror / Bases / Canvas)
		// is a main-thread block on phone CPUs, but waiting for the whole
		// slide-in before mounting left a blank sheet for ~0.5s, which
		// reads as lag. Compromise: let the sheet get moving (first
		// frames painted, most of the travel done), then mount while it
		// settles. Text nodes reuse the pre-warmed pooled editor, so
		// their mount is cheap; the sheet height is fixed by CSS
		// variables, so nothing shifts. Link/group forms are light and
		// mount immediately.
		if (Platform.isMobile && (this.nodeType === 'text' || this.nodeType === 'file')) {
			await this.waitForSheetAnimation(240);
			if (this.closed) return;
		}
		await this.mountContent(contentEl);
		this.syncViewHeaderState();
		// Some native views render their header actions a beat after the
		// view itself mounts; re-check so the empty-row collapse below
		// never hides actions that arrive late.
		for (const delay of [350, 1200]) {
			this.ownerWin.setTimeout(() => {
				if (!this.closed) this.syncViewHeaderState();
			}, delay);
		}
	}

	/**
	 * On mobile the embedded view's header row only carries the action
	 * pill (mode switch etc.). If the view exposes no actions (native-
	 * interface builds may render them outside the DOM), the empty row
	 * is blank space, so collapse it via a state class — the CSS
	 * parent-selector equivalent was flagged by the official plugin review.
	 */
	syncViewHeaderState() {
		if (!Platform.isMobile) return;
		const header = this.modalEl.querySelector('.cfe-editor-container .view-header');
		if (!header) return;
		this.modalEl.toggleClass('cfe-no-view-actions', !header.querySelector('.view-action'));
	}

	/**
	 * Resolve when the native mobile sheet slide-in finishes (WAAPI
	 * transform animation on the modal element), with a timeout fallback
	 * so content mounts even if the animation shape changes upstream.
	 */
	async waitForSheetAnimation(remainingMs: number): Promise<void> {
		// The native slide-in starts a few frames after onOpen, so poll
		// for it. Mount once only `remainingMs` of travel is left, so
		// content is ready as the sheet lands instead of half a second
		// after the tap. If no animation appears (upstream change,
		// reduced motion), mount after a short grace period.
		const start = performance.now();
		await new Promise<void>((resolve) => {
			const check = () => {
				if (this.closed) return resolve();
				const elapsed = performance.now() - start;
				const animations = this.modalEl.getAnimations();
				if (animations.length === 0) {
					if (elapsed > 120) return resolve();
				} else {
					const remaining = Math.max(...animations.map((a) => {
						const duration = a.effect?.getTiming().duration;
						const total = typeof duration === 'number' ? duration : 0;
						const current = typeof a.currentTime === 'number' ? a.currentTime : 0;
						return total - current;
					}));
					if (remaining <= remainingMs || elapsed > 700) return resolve();
				}
				this.ownerWin.requestAnimationFrame(check);
			};
			this.ownerWin.requestAnimationFrame(check);
		});
	}

	/**
	 * Centred mobile forms should scale/fade in like a native modal, not
	 * slide up from the bottom edge like a sheet. The slide-in is a WAAPI
	 * animation Obsidian starts a few frames after onOpen; cancel it as
	 * soon as it appears and let the CSS enter animation take over.
	 */
	cancelNativeSlideIn() {
		const start = performance.now();
		let entered = false;
		const check = () => {
			if (this.closed) return;
			// Obsidian positions phone modals with an inline transform
			// (bottom-anchored sheet placement). Cancelling the slide-in
			// leaves that inline value behind, overriding the centred
			// card's CSS transform, so clear it whenever it (re)appears
			// during the entrance this.ownerWin.
			if (this.modalEl.style.transform) {
				this.modalEl.style.removeProperty('transform');
				this.modalEl.style.removeProperty('will-change');
			}
			const animations = this.modalEl.getAnimations();
			if (animations.length > 0) {
				for (const a of animations) a.cancel();
				if (!entered) {
					entered = true;
					this.modalEl.addClass('cfe-form-enter');
				}
			}
			if (performance.now() - start < 600) {
				this.ownerWin.requestAnimationFrame(check);
			} else if (!entered) {
				this.modalEl.addClass('cfe-form-enter');
			}
		};
		this.ownerWin.requestAnimationFrame(check);
	}

	async mountContent(contentEl: HTMLElement) {
		if (this.nodeType === 'file') {
			await this.mountFileView(contentEl);
			return;
		}
		if (this.nodeType === 'link') {
			this.mountLinkEditor(contentEl);
			return;
		}
		if (this.nodeType === 'group') {
			this.mountGroupEditor(contentEl);
			return;
		}

		// Read the node's raw markdown
		const loaded = await this.loadNodeMarkdown();
		if (this.closed) return;
		this.originalText = loaded.text;
		this.hasRawSource = loaded.raw;

		if (!loaded.raw) {
			new Notice(this.plugin.t('readOnlyNotice'));
		}

		const editorContainer = contentEl.createDiv('cfe-editor-container');

		// ── Mount the native MarkdownView editor ──
		if (loaded.raw) {
			try {
				// Mobile: reuse the pre-warmed pooled editor when ready —
				// creating CodeMirror from scratch is the expensive part.
				const pooled = Platform.isMobile ? this.plugin.takePooledEditor() : null;
				if (pooled) {
					this.mdLeaf = pooled.leaf;
					this.mdView = pooled.view;
					this.mdFromPool = true;
				} else {
					this.mdLeaf = new (WorkspaceLeaf as unknown as { new (app: App): WorkspaceLeaf })(this.app);
					this.mdView = new MarkdownView(this.mdLeaf);
					await this.mdLeaf.open(this.mdView);
				}
				// onClose may have run during the await and already cleared this.
				if (this.closed) { this.releaseMdEditor(); return; }
				const viewContainer = (this.mdView as unknown as { containerEl: HTMLElement }).containerEl;
				editorContainer.appendChild(viewContainer);

				// Go straight to editing mode (reading view renders no editor)
				const state = this.mdView.getState();
				if (state.mode !== 'source') {
					state.mode = 'source';
					await this.mdView.setState(state, {} as Parameters<MarkdownView['setState']>[1]);
				}
				if (this.closed) { this.releaseMdEditor(); return; }

				// Load content (clear = fresh document)
				this.mdView.setViewData(loaded.text, true);
				this.textLoaded = true;

				// A detached leaf is never "activated", so CodeMirror misses
				// its initial measurement → nudge a re-layout. On mobile a
				// window resize also relayouts the canvas behind the sheet,
				// so only the editor itself is nudged there.
				this.ownerWin.setTimeout(() => {
					if (this.closed) return;
					viewContainer.dispatchEvent(new this.ownerWin.Event('cm6-resize'));
					if (!Platform.isMobile) this.ownerWin.dispatchEvent(new this.ownerWin.Event('resize'));
				}, 50);

				// Autosave trigger 1: workspace editor-change event
				this.changeRef = this.app.workspace.on(
					'editor-change',
					(editor, info) => {
						if (this.mdView && editor === this.mdView.editor) {
							this.scheduleAutoSave();
						}
					},
				);

				// Land the cursor in the editor so typing just works.
				this.ownerWin.setTimeout(() => { if (!this.closed) this.mdView?.editor.focus(); }, 80);

				// Autosave trigger 2 (redundant): native DOM input events from
				// CodeMirror bubble up to the container. Covers environments
				// where the workspace event does not reach this detached leaf.
				editorContainer.addEventListener('input', () => {
					this.scheduleAutoSave();
				});
			} catch (e) {
				console.error('[CanvasFloatingEditor] failed to mount native editor:', e);
				this.releaseMdEditor();
				this.mountFallbackTextarea(editorContainer, loaded.text, true);
			}
		} else {
			this.mountFallbackTextarea(editorContainer, loaded.text, false);
		}
	}

	/**
	 * Release the text editor: pooled editors go back to the pool for the
	 * next open, others are detached. Safe to call when already released.
	 */
	releaseMdEditor() {
		const leaf = this.mdLeaf;
		const view = this.mdView;
		const fromPool = this.mdFromPool;
		this.mdLeaf = null;
		this.mdView = null;
		this.mdFromPool = false;
		if (!leaf) return;
		if (fromPool && view) {
			this.plugin.returnPooledEditor(leaf, view);
		} else {
			try { leaf.detach(); } catch { /* ignore */ }
		}
	}

	/**
	 * While pinned, implicit closes (Esc, backdrop click — both funnel
	 * through Modal.close()) are ignored. Explicit paths call
	 * forceClose() instead. Intercepting here rather than on keydown:
	 * Obsidian's keymap handlers registered on window before us, so a
	 * capture listener cannot reliably pre-empt Esc.
	 */
	override close() {
		if (this.pinned && !this.allowClose) return;
		super.close();
	}

	/** Explicit close that works even while pinned. */
	forceClose() {
		this.allowClose = true;
		super.close();
	}

	onClose() {
		this.closed = true;
		if (this.pinKeyHandler) {
			this.ownerWin.removeEventListener('keydown', this.pinKeyHandler, true);
			this.pinKeyHandler = null;
		}
		if (this.pinBackdropHandler && this.modalContainerEl) {
			this.modalContainerEl.removeEventListener('click', this.pinBackdropHandler, true);
			this.pinBackdropHandler = null;
		}
		this.ownerDoc.body.removeClass('cfe-modal-open');
		this.modalContainerEl?.removeClasses([
			'cfe-container-mobile',
			'cfe-container-phone',
			'cfe-container-form',
		]);
		this.modalContainerEl = null;
		if (this.viewportHandler) {
			this.ownerWin.visualViewport?.removeEventListener('resize', this.viewportHandler);
			this.ownerWin.visualViewport?.removeEventListener('scroll', this.viewportHandler);
			this.ownerWin.removeEventListener('orientationchange', this.viewportHandler);
			this.viewportHandler = null;
		}
		if (this.viewportRaf !== null) {
			this.ownerWin.cancelAnimationFrame(this.viewportRaf);
			this.viewportRaf = null;
		}
		// Stop autosave timers/listeners
		if (this.autoSaveTimer !== null) {
			this.ownerWin.clearTimeout(this.autoSaveTimer);
			this.autoSaveTimer = null;
		}
		if (this.changeRef) {
			this.app.workspace.offref(this.changeRef);
			this.changeRef = null;
		}

		// Stop resize tracking; flush a pending size so closing right after a
		// drag does not lose the last adjustment.
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		if (this.resizeSaveTimer !== null) {
			this.ownerWin.clearTimeout(this.resizeSaveTimer);
			this.resizeSaveTimer = null;
			void this.plugin.saveSettings();
		}

		// Flush pending changes; editor content must be read before detach.
		if (this.nodeType === 'text') {
			void this.saveNodeText();
		} else if (this.pendingPatch) {
			const patch = this.pendingPatch;
			this.pendingPatch = null;
			void this.saveNodePatch(patch);
		}

		// File nodes: ask the native view to save, then detach only our own
		// detached leaf. A leaf the user has open elsewhere is untouched.
		const fileLeaf = this.fileLeaf;
		this.fileLeaf = null;
		if (fileLeaf) {
			void this.flushAndDetachFileLeaf(fileLeaf);
		}

		if (Platform.isMobile) {
			// Let the sheet slide down with its content still in place;
			// emptying/detaching synchronously here shows a blank sheet
			// and blocks the close animation. Content was already read
			// for saving above. A pooled editor then returns to the pool
			// (ready for the next open); a fresh one is detached and the
			// pool re-warms at idle time.
			const hadEditor = this.mdLeaf !== null;
			const wasPooled = this.mdFromPool;
			this.ownerWin.setTimeout(() => {
				this.releaseMdEditor();
				contentElEmpty(this);
				if (hadEditor && !wasPooled) {
					this.ownerWin.setTimeout(() => { void this.plugin.warmEditorPool(); }, 800);
				}
			}, 500);
		} else {
			this.releaseMdEditor();
			contentElEmpty(this);
		}
		this.plugin.clearActiveModal(this);
		this.restoreCanvasFocus();
	}

	/**
	 * Debounced autosave after content changes.
	 */
	scheduleAutoSave() {
		if (this.nodeType === 'text' && !this.hasRawSource) return;
		if (this.autoSaveTimer !== null) {
			this.ownerWin.clearTimeout(this.autoSaveTimer);
		}
		this.autoSaveTimer = this.ownerWin.setTimeout(() => {
			this.autoSaveTimer = null;
			if (this.nodeType === 'text') {
				void this.saveNodeText();
			} else if (this.pendingPatch) {
				const patch = this.pendingPatch;
				this.pendingPatch = null;
				void this.saveNodePatch(patch);
			}
			// Mobile: each autosave re-renders the canvas node behind the
			// sheet and writes the .canvas file; a longer pause keeps
			// that work out of typing bursts. Close always flushes.
		}, Platform.isMobile ? 1600 : 800);
	}


	// ─── Mobile / viewport ───────────────────────────────────────────────────

	/** Push size + visual-viewport height into CSS variables. */
	applyModalStyle() {
		const vvh = this.viewportHeight !== null
			? ` --cfe-vvh: ${Math.round(this.viewportHeight)}px;`
			: '';
		const shift = Platform.isMobile
			? ` --cfe-vv-shift: ${Math.round(this.viewportShift)}px;`
			: '';
		const style = `--editor-width: ${this.editorWidth}px; --editor-height: ${this.editorHeight}px;${vvh}${shift}`;
		// Rewriting the style attribute forces style recalculation even
		// when nothing changed (visualViewport fires in bursts).
		if (style === this.lastStyleAttr) return;
		this.lastStyleAttr = style;
		this.modalEl.setAttribute('style', style);
	}

	/**
	 * Soft keyboard / rotation: visualViewport shrinks when the keyboard
	 * opens; styles.css caps the modal to --cfe-vvh so the editor stays
	 * visible above the keyboard instead of being covered by it.
	 */
	watchVisualViewport() {
		const apply = () => {
			if (this.closed) return;
			const vv = this.ownerWin.visualViewport;
			const height = vv ? vv.height : this.ownerWin.innerHeight;
			const keyboardOpen = !!vv && vv.height < this.ownerWin.innerHeight * 0.78;
			if (Platform.isMobile) {
				// The soft keyboard animates visualViewport through many
				// intermediate heights. Skip no-op steps, update only the
				// CSS variables, and nudge just the embedded editor: a
				// window resize per step relayouts the whole workspace
				// (canvas included) behind the sheet and is the main
				// source of keyboard-open jank.
				//
				// The shift keeps the modal inside the *visual* viewport.
				// On iOS the layout viewport keeps its full height when
				// the keyboard opens, so a bottom-anchored sheet/form
				// would sit behind the keyboard. Centred forms track the
				// visible centre; phone sheets ride up by the keyboard
				// inset. Transform-only, so following the keyboard
				// animation costs no layout.
				const vvTop = vv?.offsetTop ?? 0;
				const inset = Math.max(0, this.ownerWin.innerHeight - (vvTop + height));
				const isForm = this.nodeType === 'link' || this.nodeType === 'group';
				const shift = isForm
					? vvTop + height / 2 - this.ownerWin.innerHeight / 2
					: (Platform.isPhone ? -inset : 0);
				const heightChanged = this.viewportHeight === null ||
					Math.abs(height - this.viewportHeight) >= 2 ||
					Math.abs(shift - this.viewportShift) >= 2;
				const keyboardChanged = this.modalEl.hasClass('cfe-keyboard-open') !== keyboardOpen;
				if (!heightChanged && !keyboardChanged) return;
				this.viewportHeight = height;
				this.viewportShift = shift;
				if (keyboardChanged) this.modalEl.toggleClass('cfe-keyboard-open', keyboardOpen);
				this.applyModalStyle();
				this.contentEl.dispatchEvent(new this.ownerWin.Event('cm6-resize'));
				return;
			}
			this.viewportHeight = height;
			this.modalEl.toggleClass('cfe-keyboard-open', keyboardOpen);
			this.applyModalStyle();
			this.ownerWin.dispatchEvent(new this.ownerWin.Event('resize'));
		};
		// Coalesce bursts (keyboard animation, rotation) into one update
		// per frame on mobile; desktop keeps the immediate behaviour.
		const update = Platform.isMobile
			? () => {
				if (this.viewportRaf !== null) return;
				this.viewportRaf = this.ownerWin.requestAnimationFrame(() => {
					this.viewportRaf = null;
					apply();
				});
			}
			: apply;
		this.viewportHandler = update;
		this.ownerWin.visualViewport?.addEventListener('resize', update);
		// offsetTop changes (keyboard + scroll-into-view) fire scroll,
		// not resize; the shift depends on it.
		this.ownerWin.visualViewport?.addEventListener('scroll', update);
		this.ownerWin.addEventListener('orientationchange', update);
		apply();
	}

	/**
	 * Full-screen toggle next to the native close button (desktop only).
	 * On mobile the sheet already fills the screen, so the button is
	 * omitted entirely and no other path can enter full-screen mode.
	 */
	addFullscreenButton() {
		if (Platform.isMobile) return;
		const btn = this.modalEl.createEl('button', {
			cls: 'clickable-icon cfe-fullscreen-btn',
			attr: { 'aria-label': this.plugin.t('fullscreen') },
		});
		setIcon(btn, 'maximize-2');
		this.fullscreenBtn = btn;
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.toggleFullscreen();
		});
	}

	/** Toggle the full-screen (maximised) shape; shared by button + title. */
	toggleFullscreen() {
		if (Platform.isMobile) return;
		const on = !this.modalEl.hasClass('cfe-fullscreen');
		this.modalEl.toggleClass('cfe-fullscreen', on);
		if (this.fullscreenBtn) {
			setIcon(this.fullscreenBtn, on ? 'minimize-2' : 'maximize-2');
			this.fullscreenBtn.setAttribute(
				'aria-label',
				this.plugin.t(on ? 'exitFullscreen' : 'fullscreen'),
			);
		}
		this.ownerWin.setTimeout(() => {
			if (!this.closed) this.ownerWin.dispatchEvent(new this.ownerWin.Event('resize'));
		}, 50);
	}

	/**
	 * Pin toggle: while pinned, backdrop clicks and Esc do not close the
	 * editor, so a stray click on the canvas behind it cannot lose the
	 * editing session. The close button (and unpinning) still close it.
	 */
	addPinButton() {
		const btn = this.modalEl.createEl('button', {
			cls: 'clickable-icon cfe-pin-btn',
			attr: {
				'aria-label': this.plugin.t('pin'),
				'aria-pressed': 'false',
			},
		});
		setIcon(btn, 'pin');
		this.pinBtn = btn;
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.pinned = !this.pinned;
			this.modalEl.toggleClass('cfe-pinned', this.pinned);
			btn.toggleClass('is-active', this.pinned);
			btn.setAttribute('aria-pressed', String(this.pinned));
			btn.setAttribute('aria-label', this.plugin.t(this.pinned ? 'unpin' : 'pin'));
		});
	}

	/**
	 * Capture-phase guards for the pinned state. Esc still reaches native
	 * popovers/menus/suggestions first (they close themselves); only the
	 * modal's own Esc-to-close is swallowed while pinned.
	 */
	installPinGuards() {
		this.pinKeyHandler = (e: KeyboardEvent) => {
			if (!this.pinned || e.key !== 'Escape') return;
			const popoverOpen = this.ownerDoc.querySelector(
				'.menu, .popover, .suggestion-container',
			);
			if (popoverOpen) return;
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
		};
		// Window capture runs before Obsidian's keymap scope handlers
		// (document-level capture loses to them: they registered first).
		this.ownerWin.addEventListener('keydown', this.pinKeyHandler, true);
		if (this.modalContainerEl) {
			this.pinBackdropHandler = (e: MouseEvent) => {
				if (!this.pinned) return;
				const target = e.target as HTMLElement | null;
				if (target === this.modalContainerEl || target?.hasClass('modal-bg')) {
					e.preventDefault();
					e.stopPropagation();
				}
			};
			this.modalContainerEl.addEventListener('click', this.pinBackdropHandler, true);
		}
	}

	/** Double-clicking the title bar maximises/restores, like a window. */
	installTitleDoubleClick() {
		if (Platform.isMobile) return;
		const header = this.modalEl.querySelector('.modal-header');
		header?.addEventListener('dblclick', (e: Event) => {
			const target = e.target as HTMLElement | null;
			if (target?.closest('button')) return;
			e.preventDefault();
			this.toggleFullscreen();
		});
	}

	/**
	 * Return focus to the canvas exactly where editing started: the node
	 * is re-selected and the canvas wrapper focused, so keyboard flow
	 * (arrows, Enter, Esc) continues on the same node after closing —
	 * including Esc-to-close, where the modal teardown would otherwise
	 * leave focus on <body>. Deferred a frame because Obsidian restores
	 * focus to the previously focused element during modal teardown.
	 */
	restoreCanvasFocus() {
		const restore = () => {
			const node = this.ctx.canvasNode;
			const selection = this.ctx.canvas?.selection;
			if (node && selection && typeof selection.add === 'function') {
				try {
					if (typeof selection.clear === 'function') selection.clear();
					selection.add(node);
				} catch { /* runtime shape changed; focus alone still helps */ }
			}
			const wrapper = this.nodeEl?.closest<HTMLElement>('.canvas-wrapper');
			if (wrapper?.isConnected) {
				wrapper.focus({ preventScroll: true });
			} else if (this.returnFocusEl?.isConnected) {
				this.returnFocusEl.focus({ preventScroll: true });
			}
		};
		restore();
		this.ownerWin.requestAnimationFrame(restore);
		// Modal teardown can still steal focus a beat later (observed:
		// focus landing on a stray button after Esc), so re-assert once
		// the close animation has settled — unless the user has already
		// moved focus somewhere deliberate in the meantime.
		this.ownerWin.setTimeout(restore, 150);
	}

	/**
	 * Touch resize: CSS `resize: both` has no usable touch handle, so on
	 * mobile a corner handle drags the modal size with pointer events.
	 * The chosen size persists through the same settings path as desktop
	 * (ResizeObserver), unless it is viewport-compressed.
	 */
	addTouchResizeHandle() {
		const handle = this.modalEl.createDiv({
			cls: 'cfe-resize-handle',
			attr: { 'aria-hidden': 'true' },
		});
		handle.addEventListener('pointerdown', (e: PointerEvent) => {
			e.preventDefault();
			e.stopPropagation();
			handle.setPointerCapture(e.pointerId);
			const startX = e.clientX;
			const startY = e.clientY;
			const startW = this.modalEl.offsetWidth;
			const startH = this.modalEl.offsetHeight;
			let moveRaf: number | null = null;
			const move = (ev: PointerEvent) => {
				this.editorWidth = Math.min(
					this.ownerWin.innerWidth - 16,
					Math.max(280, Math.round(startW + (ev.clientX - startX) * 2)),
				);
				this.editorHeight = Math.min(
					this.ownerWin.innerHeight - 24,
					Math.max(280, Math.round(startH + (ev.clientY - startY) * 2)),
				);
				// Pointermove can fire faster than frames; one style
				// write (and layout) per frame is enough.
				if (moveRaf === null) {
					moveRaf = this.ownerWin.requestAnimationFrame(() => {
						moveRaf = null;
						this.applyModalStyle();
					});
				}
			};
			const up = () => {
				handle.removeEventListener('pointermove', move);
				handle.removeEventListener('pointerup', up);
				handle.removeEventListener('pointercancel', up);
				if (moveRaf !== null) {
					this.ownerWin.cancelAnimationFrame(moveRaf);
					moveRaf = null;
				}
				this.applyModalStyle();
				this.contentEl.dispatchEvent(new this.ownerWin.Event('cm6-resize'));
			};
			handle.addEventListener('pointermove', move);
			handle.addEventListener('pointerup', up);
			handle.addEventListener('pointercancel', up);
		});
	}

	titleForNode(): string {
		if (this.nodeType === 'file' && this.nodeData.file) {
			const rawName = this.nodeData.file.split('/').pop() ?? this.nodeData.file;
			const name = rawName.replace(/\.(md|markdown)$/i, '');
			return this.nodeData.subpath ? `${name} ${this.nodeData.subpath}` : name;
		}
		if (this.nodeType === 'link') return this.plugin.t('editLink');
		if (this.nodeType === 'group') return this.plugin.t('editGroup');
		return this.plugin.t('floatingEditor');
	}

	// ─── File nodes: native view for the real file ──────────────────────────

	async mountFileView(contentEl: HTMLElement) {
		const container = contentEl.createDiv('cfe-editor-container cfe-file-container');
		const path = this.nodeData.file ?? '';
		const abstract = path ? this.app.vault.getAbstractFileByPath(normalizePath(path)) : null;
		if (!(abstract instanceof TFile)) {
			container.createDiv({
				cls: 'cfe-missing-file',
				text: this.plugin.t('missingFile', { path: path || this.plugin.t('noPath') }),
			});
			new Notice(this.plugin.t('missingFileNotice'));
			return;
		}

		try {
			const leaf = new (WorkspaceLeaf as unknown as { new (app: App): WorkspaceLeaf })(this.app);
			this.fileLeaf = leaf;
			const leafEl = (leaf as unknown as { containerEl: HTMLElement }).containerEl;
			container.appendChild(leafEl);

			// Let Obsidian mount the native view for this file type: Markdown
			// editor for notes, image/PDF/audio/video viewers, Canvas and
			// Bases editors, and so on. Subpath jumps to a heading/block.
			const eState: Record<string, unknown> = { focus: true };
			if (this.nodeData.subpath) eState.subpath = this.nodeData.subpath;
			await leaf.openFile(abstract, { eState });
			if (this.closed) { leaf.detach(); if (this.fileLeaf === leaf) this.fileLeaf = null; return; }

			if (isMarkdownPath(abstract.path)) {
				await this.applyFileOpenMode(leaf);
				if (this.plugin.settings.fileOpenMode !== 'reading' &&
					leaf.view instanceof MarkdownView) {
					const editor = leaf.view.editor;
					this.ownerWin.setTimeout(() => { if (!this.closed) editor.focus(); }, 80);
				}
			}
			this.nudgeLayout(leafEl);
		} catch (e) {
			console.error('[CanvasFloatingEditor] failed to open file node:', e);
			new Notice(this.plugin.t('unableOpenNotice', { name: abstract.name }));
			container.createDiv({
				cls: 'cfe-missing-file',
				text: this.plugin.t('unableOpen', { path: abstract.path }),
			});
		}
	}

	async applyFileOpenMode(leaf: WorkspaceLeaf) {
		const mode = this.plugin.settings.fileOpenMode;
		if (mode === 'default') return; // follow the user's global default
		const view = leaf.view;
		if (!(view instanceof MarkdownView)) return;
		const state = view.getState();
		if (mode === 'reading') {
			state.mode = 'preview';
		} else {
			state.mode = 'source';
			state.source = mode === 'source';
		}
		await view.setState(state, {} as Parameters<MarkdownView['setState']>[1]);
	}

	nudgeLayout(el: HTMLElement) {
		this.ownerWin.setTimeout(() => {
			if (this.closed) return;
			el.dispatchEvent(new this.ownerWin.Event('cm6-resize'));
			// Mobile: a window resize relayouts the canvas behind the
			// sheet for no benefit; the embedded view only needs cm6-resize.
			if (!Platform.isMobile) this.ownerWin.dispatchEvent(new this.ownerWin.Event('resize'));
		}, 50);
	}

	async flushAndDetachFileLeaf(leaf: WorkspaceLeaf) {
		try {
			const view = leaf.view as unknown as {
				save?: () => Promise<void>;
				requestSave?: () => void;
			};
			if (view.save) await view.save();
			else view.requestSave?.();
		} catch (e) {
			console.warn('[CanvasFloatingEditor] file view save failed:', e);
		}
		const detach = () => {
			try {
				leaf.detach();
			} catch {
				/* ignore */
			}
		};
		// Mobile: keep the view in place while the sheet slides down.
		if (Platform.isMobile) this.ownerWin.setTimeout(detach, 500);
		else detach();
	}

	// ─── Link nodes ──────────────────────────────────────────────────────────
	// No embedded web preview: loading arbitrary URLs in an iframe would be
	// a security/privacy surface and most sites block framing anyway. The
	// native canvas link preview stays visible behind the modal.

	mountLinkEditor(contentEl: HTMLElement) {
		const wrap = contentEl.createDiv('cfe-form');
		wrap.createEl('label', { cls: 'cfe-form-label', text: this.plugin.t('url') });
		const input = wrap.createEl('input', {
			cls: 'cfe-form-input',
			attr: { type: 'url', placeholder: 'https://example.com', spellcheck: 'false' },
		});
		input.value = this.nodeData.url ?? '';
		const error = wrap.createDiv('cfe-form-error');
		const row = wrap.createDiv('cfe-form-row');
		const openBtn = row.createEl('button', { text: this.plugin.t('openInBrowser') });
		const doneBtn = row.createEl('button', { cls: 'mod-cta', text: this.plugin.t('done') });

		const validate = (): boolean => {
			const result = validateLinkUrl(input.value);
			error.setText(result.ok ? '' : this.plugin.t(result.errorKey, { scheme: result.scheme ?? '' }));
			openBtn.disabled = !result.ok;
			doneBtn.disabled = !result.ok;
			if (!result.ok || result.url === this.nodeData.url) {
				// Invalid or reverted input must not flush an intermediate
				// value on close.
				this.pendingPatch = null;
			} else {
				this.pendingPatch = { url: result.url };
				this.scheduleAutoSave();
			}
			return result.ok;
		};
		input.addEventListener('input', validate);
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && validate()) this.forceClose();
		});
		openBtn.addEventListener('click', () => {
			const result = validateLinkUrl(input.value);
			if (result.ok) this.ownerWin.open(result.url, '_blank', 'noopener');
		});
		doneBtn.addEventListener('click', () => {
			if (validate()) this.forceClose();
			else input.focus();
		});
		validate();
		this.ownerWin.setTimeout(() => { if (!this.closed) { input.focus(); input.select(); } }, this.focusDelayMs());
	}

	/**
	 * Mobile: focusing raises the soft keyboard, whose animation fights
	 * the sheet slide-in (visualViewport churn mid-animation). Wait for
	 * the slide to settle first. Desktop focus stays near-instant.
	 */
	focusDelayMs(): number {
		// Centred forms enter with a short scale/fade; focus (and the
		// keyboard) can follow right after it instead of waiting out a
		// full sheet slide.
		return Platform.isMobile ? 260 : 50;
	}

	// ─── Group nodes ─────────────────────────────────────────────────────────

	mountGroupEditor(contentEl: HTMLElement) {
		const wrap = contentEl.createDiv('cfe-form');
		wrap.createEl('label', { cls: 'cfe-form-label', text: this.plugin.t('label') });
		const input = wrap.createEl('input', {
			cls: 'cfe-form-input',
			attr: { type: 'text', placeholder: this.plugin.t('groupLabelPlaceholder') },
		});
		input.value = this.nodeData.label ?? '';

		wrap.createEl('label', { cls: 'cfe-form-label', text: this.plugin.t('color') });
		const swatches = wrap.createDiv('cfe-swatches');
		let selectedColor: string | undefined = this.nodeData.color;
		const buttons: HTMLButtonElement[] = [];
		const renderSelection = () => {
			for (const btn of buttons) {
				btn.toggleClass('is-selected', btn.dataset.color === (selectedColor ?? ''));
			}
		};
		const addSwatch = (color: string | undefined, label: string, cls: string) => {
			const btn = swatches.createEl('button', {
				cls: `cfe-swatch ${cls}`,
				attr: { 'aria-label': label },
			});
			btn.dataset.color = color ?? '';
			btn.addEventListener('click', () => {
				selectedColor = color;
				renderSelection();
				queuePatch();
			});
			buttons.push(btn);
		};
		addSwatch(undefined, this.plugin.t('noColor'), 'cfe-swatch-none');
		for (const preset of CANVAS_COLOR_PRESETS) {
			addSwatch(preset, this.plugin.t('colorN', { n: preset }), `cfe-swatch-${preset}`);
		}
		renderSelection();

		const row = wrap.createDiv('cfe-form-row');
		const doneBtn = row.createEl('button', { cls: 'mod-cta', text: this.plugin.t('done') });
		doneBtn.addEventListener('click', () => this.forceClose());

		const queuePatch = () => {
			const label = input.value;
			this.pendingPatch = {
				label: label === '' ? undefined : label,
				color: selectedColor,
			};
			this.scheduleAutoSave();
		};
		input.addEventListener('input', queuePatch);
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') this.forceClose();
		});
		// Cursor at end, not select-all: one stray keystroke must not wipe
		// the label (autosave would persist the damage immediately).
		this.ownerWin.setTimeout(() => {
			if (this.closed) return;
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		}, this.focusDelayMs());
	}

	// ─── Generic node-data save (link/group, and text via saveNodeText) ────

	notifySaveFailure(key: TranslationKey) {
		if (this.noticeShown) return;
		this.noticeShown = true;
		new Notice(this.plugin.t(key));
	}

	async saveNodePatch(patch: Record<string, unknown>) {
		const { canvas, canvasFile, canvasNode } = this.ctx;
		const nodeId = this.nodeData.id ?? safeGetData(canvasNode)?.id ?? null;
		// Save to the node captured at open, regardless of current selection
		// (which may legitimately be cleared while the modal is up). Only
		// refuse when that node no longer exists in the canvas.
		const node = safeNodeById(canvas, nodeId) ?? canvasNode;
		if (canvas && nodeId && typeof canvas.nodes?.get === 'function' && !safeNodeById(canvas, nodeId)) {
			this.notifySaveFailure('saveFailedCanvas');
			return;
		}
		if (node && typeof node.setData === 'function') {
			try {
				const data = safeGetData(node) ?? this.nodeData;
				// External edit while the modal was open: do not silently
				// overwrite fields the user did not touch here.
				for (const key of Object.keys(patch)) {
					if (data[key] !== this.nodeData[key] && data[key] !== patch[key]) {
						this.notifySaveFailure('saveConflict');
						return;
					}
				}
				const next = applyNodePatch(data, patch);
				node.setData(next);
				// Group nodes keep their label/color when the field is merely
				// absent from setData; the dedicated setters actually clear.
				if ('label' in patch && typeof node.setLabel === 'function') {
					node.setLabel(typeof patch.label === 'string' ? patch.label : '');
				}
				if ('color' in patch && typeof node.setColor === 'function') {
					node.setColor(typeof patch.color === 'string' ? patch.color : '');
				}
				if (typeof canvas?.requestSave === 'function') canvas.requestSave();
				this.nodeData = next;
				return;
			} catch (e) {
				console.warn('[CanvasFloatingEditor] canvas API save failed:', e);
			}
		}
		if (canvasFile && nodeId) {
			try {
				await this.app.vault.process(canvasFile, (content) => {
					const json = JSON.parse(content) as { nodes?: CanvasNodeDataLike[] };
					const idx = json.nodes?.findIndex((n) => n.id === nodeId) ?? -1;
					if (!json.nodes || idx < 0) throw new Error('Canvas node not found');
					json.nodes[idx] = applyNodePatch(json.nodes[idx] as CanvasNodeDataLike, patch);
					return JSON.stringify(json, null, '\t');
				});
				this.nodeData = applyNodePatch(this.nodeData, patch);
				return;
			} catch (e) {
				console.warn('[CanvasFloatingEditor] file save failed:', e);
			}
		}
		this.notifySaveFailure('saveFailedCanvas');
	}


	/**
	 * Fallback plain textarea when the native editor cannot be mounted.
	 * Read-only when no raw source is available (nothing could be saved).
	 */
	mountFallbackTextarea(container: HTMLElement, text: string, editable: boolean) {
		const ta = container.createEl('textarea', { cls: 'cfe-fallback-textarea' });
		ta.value = text;
		this.textLoaded = true;
		if (!editable) {
			ta.readOnly = true;
			ta.addClass('cfe-fallback-readonly');
			return;
		}
		ta.addEventListener('input', () => {
			this.scheduleAutoSave();
		});
	}

	// ─── Read raw markdown ───────────────────────────────────────────────────

	async loadNodeMarkdown(): Promise<{ text: string; raw: boolean }> {
		const { canvas, canvasFile, canvasNode } = this.ctx;

		// 1. Canvas runtime node instance (includes unsaved edits)
		const runtimeData = safeGetData(canvasNode);
		if (runtimeData?.type === 'text' && typeof runtimeData.text === 'string') {
			return { text: runtimeData.text, raw: true };
		}
		if (runtimeData && runtimeData.type !== 'text') {
			return { text: '', raw: false };
		}

		// 2. Canvas runtime map + data-id
		const nodeRoot = this.nodeEl?.closest<HTMLElement>('.canvas-node') ?? this.nodeEl;
		const nodeId = safeGetData(canvasNode)?.id ?? nodeRoot?.dataset?.id ?? null;
		const mapData = safeGetData(safeNodeById(canvas, nodeId));
		if (mapData?.type === 'text' && typeof mapData.text === 'string') {
			return { text: mapData.text, raw: true };
		}

		// 3. Canvas file JSON (raw markdown source)
		if (canvasFile && nodeId) {
			try {
				const json = JSON.parse(await this.app.vault.cachedRead(canvasFile)) as {
					nodes?: Array<{ id?: string; type?: string; text?: string }>;
				};
				const nd = json.nodes?.find((n) => n.id === nodeId);
				if (nd && nd.type === 'text' && typeof nd.text === 'string') {
					return { text: nd.text, raw: true };
				}
			} catch (e) {
				console.warn('[CanvasFloatingEditor] file read failed:', e);
			}
		}

		// 4. DOM fallback (rendered text; markdown syntax is lost)
		const previewEl = nodeRoot?.querySelector<HTMLElement>(
			'.markdown-preview-view, .canvas-node-content',
		);
		return {
			text: previewEl?.innerText ?? nodeRoot?.innerText ?? '',
			raw: false,
		};
	}

	// ─── Save ────────────────────────────────────────────────────────────────

	getCurrentText(): string | null {
		if (this.mdView) {
			return this.mdView.getViewData();
		}
		const ta = this.contentEl.querySelector<HTMLTextAreaElement>(
			'.cfe-fallback-textarea',
		);
		return ta?.value ?? null;
	}

	async saveNodeText() {
		// Closing while onOpen is still mounting the native editor must not
		// read the empty, not-yet-filled MarkdownView: it would look like an
		// edit and overwrite the node with "".
		if (!this.textLoaded) return;
		const newText = this.getCurrentText();
		if (newText === null) return;
		if (newText === this.originalText) return;

		if (!this.hasRawSource) {
			this.notifySaveFailure('saveFailedRaw');
			return;
		}

		const { canvas, canvasFile, canvasNode } = this.ctx;
		const nodeRoot = this.nodeEl?.closest<HTMLElement>('.canvas-node') ?? this.nodeEl;
		const nodeId = safeGetData(canvasNode)?.id ?? nodeRoot?.dataset?.id ?? null;

		// Save to the node captured at open regardless of current selection;
		// refuse only if that node no longer exists in the canvas.
		if (canvas && nodeId && typeof canvas.nodes?.get === 'function' && !safeNodeById(canvas, nodeId)) {
			this.notifySaveFailure('saveFailedCanvas');
			return;
		}

		// 1. Canvas runtime API (preferred, updates the canvas instantly)
		const node = safeNodeById(canvas, nodeId) ?? canvasNode;
		if (node && typeof node.setData === 'function' && canvas) {
			try {
				const data = safeGetData(node);
				if (data?.type === 'text') {
					if (typeof data.text === 'string' && data.text !== this.originalText && data.text !== newText) {
						this.notifySaveFailure('saveConflict');
						return;
					}
					node.setData({ ...data, text: newText });
					if (typeof canvas.requestSave === 'function') canvas.requestSave();
					this.originalText = newText;
					return;
				}
			} catch (e) {
				console.warn('[CanvasFloatingEditor] canvas API save failed:', e);
			}
		}

		// 2. File-level fallback: rewrite the .canvas JSON on disk
		if (canvasFile && nodeId) {
			try {
				await this.app.vault.process(canvasFile, (content) => {
					const json = JSON.parse(content) as {
						nodes?: Array<{ id?: string; type?: string; text?: string }>;
					};
					const nd = json.nodes?.find((n) => n.id === nodeId);
					if (!nd || nd.type !== 'text' || typeof nd.text !== 'string') {
						throw new Error('Canvas text node not found');
					}
					nd.text = newText;
					return JSON.stringify(json, null, '\t');
				});
				this.originalText = newText;
				return;
			} catch (e) {
				console.warn('[CanvasFloatingEditor] file save failed:', e);
			}
		}

		this.notifySaveFailure('saveFailedCanvas');
	}
}

/** Empty the modal content (helper to keep onClose tidy). */
function contentElEmpty(modal: FloatingEditorModal) {
	modal.contentEl.empty();
}

// ─── Settings Tab ──────────────────────────────────────────────────────────
// Dual implementation: display() for Obsidian < 1.13, declarative
// getSettingDefinitions() for 1.13+ (enables the settings search index).

class CanvasFloatingEditorSettingTab extends PluginSettingTab {
	plugin: CanvasFloatingEditorPlugin;

	constructor(app: App, plugin: CanvasFloatingEditorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const t = (key: TranslationKey) => this.plugin.t(key);
		return [
			{
				name: t('editorWidth'),
				desc: t('editorWidthDesc'),
				control: {
					type: 'number',
					key: 'modalWidth',
					defaultValue: 760,
					validate: (value) =>
						Number.isFinite(value) && value >= 200
							? undefined
							: t('widthMin'),
				},
			},
			{
				name: t('editorHeight'),
				desc: t('editorHeightDesc'),
				control: {
					type: 'number',
					key: 'modalHeight',
					defaultValue: 560,
					validate: (value) =>
						Number.isFinite(value) && value >= 200
							? undefined
							: t('heightMin'),
				},
			},
			{
				name: t('fileMode'),
				desc: t('fileModeDesc'),
				control: {
					type: 'dropdown',
					key: 'fileOpenMode',
					defaultValue: 'default',
					options: {
						default: t('followDefault'),
						'live-preview': t('livePreview'),
						source: t('sourceMode'),
						reading: t('readingView'),
					},
				},
			},
		];
	}

	display(): void {
		const { containerEl } = this;
		const t = (key: TranslationKey) => this.plugin.t(key);
		containerEl.empty();

		new Setting(containerEl)
			.setName(t('editorWidth'))
			.setDesc(t('editorWidthDesc'))
			.addText((text) => {
				text.inputEl.setAttribute('inputmode', 'numeric');
				return text
					.setValue(String(this.plugin.settings.modalWidth))
					.onChange(async (value) => {
						const width = parseInt(value);
						if (!Number.isFinite(width) || width < 200) return;
						this.plugin.settings.modalWidth = sanitizeSize(width, 760);
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName(t('editorHeight'))
			.setDesc(t('editorHeightDesc'))
			.addText((text) => {
				text.inputEl.setAttribute('inputmode', 'numeric');
				return text
					.setValue(String(this.plugin.settings.modalHeight))
					.onChange(async (value) => {
						const height = parseInt(value);
						if (!Number.isFinite(height) || height < 200) return;
						this.plugin.settings.modalHeight = sanitizeSize(height, 560);
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName(t('fileMode'))
			.setDesc(t('fileModeDesc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('default', t('followDefault'))
					.addOption('live-preview', t('livePreview'))
					.addOption('source', t('sourceMode'))
					.addOption('reading', t('readingView'))
					.setValue(this.plugin.settings.fileOpenMode)
					.onChange(async (value) => {
						this.plugin.settings.fileOpenMode = value as FileOpenMode;
						await this.plugin.saveSettings();
					}),
			);
	}

}
