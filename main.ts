import {
	App,
	FileSystemAdapter,
	Notice,
	Platform,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	SuggestModal,
	TextFileView,
} from "obsidian";

/*
 * Cross Vault Switcher
 *
 * How Obsidian (desktop, 1.15.x) handles vaults internally:
 *   - The main process keeps a private map  vaultId -> BrowserWindow.
 *   - A window learns which vault it shows by calling  ipcRenderer.sendSync("vault"),
 *     answered from that map.
 *   - The vault switcher calls  ipcRenderer.sendSync("vault-open", path, false),
 *     which opens (or focuses) a separate window for that vault.
 *   - Obsidian enables @electron/remote for vault windows, so a plugin can reach
 *     main-process objects.
 *
 * A regular vault click swaps this window in place. Ctrl/Cmd-click opens the
 * selected vault in a separate window and keeps this one open.
 */

interface Settings {
	enabled: boolean;
	debugLog: string;
}

const DEFAULT_SETTINGS: Settings = {
	enabled: true,
	debugLog: "",
};

interface VaultEntry {
	id: string;
	path: string;
	ts?: number;
	open?: boolean;
}

type VaultList = Record<string, { path: string; ts?: number; open?: boolean }>;

// ------------------------------------------------------------------ Electron types
// Minimal typings for the parts of Electron that Obsidian exposes on `window.electron`.

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface WebContentsLike {
	id: number;
}

interface BrowserWindowLike {
	id: number;
	webContents: WebContentsLike;
	isDestroyed(): boolean;
	isVisible(): boolean;
	isMaximized(): boolean;
	isFullScreen(): boolean;
	getBounds(): Rect;
	getNormalBounds(): Rect;
	setBounds(bounds: Rect): void;
	maximize(): void;
	unmaximize(): void;
	setFullScreen(flag: boolean): void;
	focus(): void;
	setAppDetails(options: { appId: string }): void;
}

interface IpcRendererLike {
	sendSync: (channel: string, ...args: unknown[]) => unknown;
}

interface VmLike {
	runInThisContext(code: string): unknown;
}

interface RemoteLike {
	getCurrentWindow(): BrowserWindowLike;
	getCurrentWebContents(): WebContentsLike;
	getGlobal(name: string): unknown;
	require(module: "vm"): VmLike;
	BrowserWindow: {
		getAllWindows(): BrowserWindowLike[];
		fromId(id: number): BrowserWindowLike | null;
	};
}

interface ElectronLike {
	ipcRenderer?: IpcRendererLike;
	remote?: RemoteLike;
}

/** The object returned by MAIN_PROCESS_CODE (lives in Obsidian's main process). */
interface MainApi {
	version: number;
	setLog(file: string): string;
	log(msg: string): string;
	install(): string;
	vaultsJson(): string;
	currentJson(wcId: number): string;
	findShowing(vaultId: string, excludeWcId: number): number;
	reconcileWindows(): string;
	releaseNativeWindowMapping(wcId: number, targetId: string): string;
	swap(wcId: number, targetId: string): string;
}

interface SwapResult {
	ok: boolean;
	error?: string;
}

interface NativeMappingResult {
	ok: boolean;
	released?: boolean;
	realId?: string;
	shownId?: string;
	error?: string;
}

type SendSync = IpcRendererLike["sendSync"];

const electron = (): ElectronLike | undefined => (window as unknown as { electron?: ElectronLike }).electron;
const remote = (): RemoteLike | undefined => electron()?.remote;
const ipc = (): IpcRendererLike | undefined => electron()?.ipcRenderer;

function requireRemote(): RemoteLike {
	const r = remote();
	if (!r) throw new Error("@electron/remote is not available");
	return r;
}

function norm(p: string): string {
	return p.replace(/[\\/]+$/, "").toLowerCase();
}

function errorText(e: unknown): string {
	return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

/**
 * Code that runs inside Obsidian's MAIN process (via @electron/remote + vm).
 * It persists across renderer reloads, which is what makes the in-place swap
 * possible. All functions take/return primitives (JSON strings) so nothing
 * crosses the remote boundary by reference.
 */
const MAIN_PROCESS_CODE = String.raw`(function () {
	const G = globalThis;
	const KEY = "__crossVaultSwitcher";
	if (G[KEY] && G[KEY].api && G[KEY].api.version === 4) return G[KEY].api;

	const req = process.mainModule.require.bind(process.mainModule);
	const { ipcMain, BrowserWindow, app, webContents } = req("electron");
	const fs = req("fs");
	const path = req("path");

	const prev = G[KEY];
	const st = G[KEY] = prev ? Object.assign(prev, { api: null }) : { overrides: {}, watched: {}, closeHandlers: {}, quitting: false, hooked: false, origVault: null, origList: null, api: null, logFile: null };
	if (!st.closeHandlers) st.closeHandlers = {};
	if (!st.logFile) st.logFile = null;

	function log(msg) {
		if (!st.logFile) return;
		try { fs.appendFileSync(st.logFile, new Date().toISOString() + " [main] " + msg + "\n"); } catch (e) {}
	}
	function installDiagnostics() {
		if (st.diag) return;
		st.diag = true;
		app.on("before-quit", () => log("app before-quit\n" + new Error("quit caller").stack));
		app.on("will-quit", () => log("app will-quit"));
		app.on("child-process-gone", (_e, d) => log("child-process-gone " + JSON.stringify(d)));
		app.on("render-process-gone", (_e, wc, d) => log("render-process-gone wc=" + (wc && wc.id) + " " + JSON.stringify(d)));
		app.on("window-all-closed", () => log("window-all-closed"));
		process.on("exit", (code) => log("process exit code=" + code));
		process.on("uncaughtException", (err) => log("uncaughtException " + (err && err.stack)));
	}

	function hook() {
		if (st.hooked) return;
		const vl = ipcMain.listeners("vault");
		const ll = ipcMain.listeners("vault-list");
		if (vl.length !== 1 || ll.length < 1) {
			throw new Error("Unexpected Obsidian internals (vault listeners: " + vl.length + ", vault-list listeners: " + ll.length + ")");
		}
		st.origVault = vl[0];
		st.origList = ll[0];
		const wrapper = function (e) {
			const o = e && e.sender && st.overrides[e.sender.id];
			if (o) { log("vault (swapped) wc=" + e.sender.id + " -> " + o.id); e.returnValue = { id: o.id, path: o.path }; return; }
			return st.origVault.apply(this, arguments);
		};
		ipcMain.removeListener("vault", st.origVault);
		ipcMain.on("vault", wrapper);

		// Obsidian 1.15+: per-window startup info and startup snapshots are keyed
		// by the window's *real* vault. For swapped windows, hide those so the
		// window doesn't boot with the old vault's snapshot/colors or overwrite
		// the old vault's snapshot with this vault's layout.
		const sl = ipcMain.listeners("startup");
		if (sl.length === 1) {
			const origStartup = sl[0];
			ipcMain.removeListener("startup", origStartup);
			ipcMain.on("startup", function (e) {
				const o = e && e.sender && st.overrides[e.sender.id];
				if (!o) return origStartup.apply(this, arguments);
				const ev = { sender: e.sender };
				try { origStartup(ev); } catch (err) {}
				const info = ev.returnValue || null;
				log("startup (swapped) wc=" + e.sender.id + " -> " + o.id);
				e.returnValue = info ? { id: o.id, zoom: info.zoom } : null;
			});
		}
		const ssl = ipcMain.listeners("startup-snapshot-save");
		if (ssl.length === 1) {
			const origSave = ssl[0];
			ipcMain.removeListener("startup-snapshot-save", origSave);
			ipcMain.on("startup-snapshot-save", function (e) {
				if (e && e.sender && st.overrides[e.sender.id]) return;
				return origSave.apply(this, arguments);
			});
		}
		const handlers = ipcMain._invokeHandlers;
		if (handlers && typeof handlers.get === "function" && handlers.has("startup-snapshot")) {
			const origSnap = handlers.get("startup-snapshot");
			ipcMain.removeHandler("startup-snapshot");
			ipcMain.handle("startup-snapshot", function (e) {
				if (e && e.sender && st.overrides[e.sender.id]) return null;
				return origSnap.apply(this, arguments);
			});
		}
		app.on("before-quit", () => { st.quitting = true; });
		app.on("activate", () => { st.quitting = false; });
		st.hooked = true;
	}

	function vaults() { const ev = {}; st.origList(ev); return ev.returnValue || {}; }
	function realVault(wc) { const ev = { sender: wc }; st.origVault(ev); return ev.returnValue || {}; }
	function effective(wc) { return st.overrides[wc.id] || realVault(wc); }
	function isRoot(w) {
		try { return !w.isDestroyed() && !w.getParentWindow() && !w.webContents.opener; } catch (e) { return false; }
	}
	function showing(id, excludeWcId) {
		for (const w of BrowserWindow.getAllWindows()) {
			if (!isRoot(w) || w.webContents.id === excludeWcId) continue;
			try { if (effective(w.webContents).id === id) return w; } catch (e) {}
		}
		return null;
	}
	function save() {
		try {
			const file = path.join(app.getPath("userData"), "obsidian.json");
			const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
			const R = vaults();
			// Only write if this is clearly the same vault registry Obsidian uses.
			if (!cfg.vaults || Object.keys(cfg.vaults).sort().join() !== Object.keys(R).sort().join()) return false;
			cfg.vaults = R;
			fs.writeFileSync(file, JSON.stringify(cfg));
			return true;
		} catch (e) { return false; }
	}
	// Make "open" flags (used to reopen vaults on launch) match what windows actually show.
	function reconcile(excludeWcId) {
		const R = vaults();
		const shown = new Set();
		for (const w of BrowserWindow.getAllWindows()) {
			if (!isRoot(w) || w.webContents.id === excludeWcId) continue;
			try { const v = effective(w.webContents); if (v && v.id) shown.add(v.id); } catch (e) {}
		}
		for (const id in R) { if (shown.has(id)) R[id].open = true; else delete R[id].open; }
		log("reconcile shown=" + JSON.stringify([...shown]) + " saved=" + save());
	}
	function watch(win, wcId) {
		if (st.watched[wcId]) return;
		st.watched[wcId] = true;
		const onClosed = () => {
			log("closed wc=" + wcId);
			delete st.overrides[wcId];
			delete st.watched[wcId];
			delete st.closeHandlers[wcId];
			if (!st.quitting) reconcile(wcId);
		};
		st.closeHandlers[wcId] = onClosed;
		win.once("closed", onClosed);
	}

	installDiagnostics();

	const api = {
		version: 4,
		setLog(file) { st.logFile = file || null; log("log started, pid=" + process.pid + " electron=" + process.versions.electron); return "ok"; },
		log(msg) { log(String(msg)); return "ok"; },
		install() { hook(); return "ok"; },
		vaultsJson() { hook(); return JSON.stringify(vaults()); },
		currentJson(wcId) { hook(); const wc = webContents.fromId(wcId); return JSON.stringify(wc ? effective(wc) : {}); },
		findShowing(vaultId, excludeWcId) { hook(); const w = showing(vaultId, excludeWcId); return w ? w.id : -1; },
		reconcileWindows() { hook(); reconcile(-1); return "ok"; },
		releaseNativeWindowMapping(wcId, targetId) {
			hook();
			const wc = webContents.fromId(wcId);
			const win = wc && BrowserWindow.fromWebContents(wc);
			if (!wc || !win) return JSON.stringify({ ok: false, error: "Current window not found" });
			const real = realVault(wc);
			const shown = effective(wc);
			if (!real.id || real.id !== targetId || shown.id === targetId) {
				return JSON.stringify({ ok: true, released: false, realId: real.id || "", shownId: shown.id || "" });
			}
			if (!shown.id || !shown.path) {
				return JSON.stringify({ ok: false, error: "Current effective vault could not be identified" });
			}

			// Obsidian keeps its original vault -> BrowserWindow entry after an
			// in-place swap. Its vault-open handler then focuses this window
			// instead of creating a new one for the original vault. Run and remove
			// Obsidian's native "closed" bookkeeping callback without closing the
			// BrowserWindow, then keep our effective-vault override in place.
			const nativeClose = win.listeners("closed").find((listener) => {
				const source = Function.prototype.toString.call(listener);
				const mapping = source.match(/delete\s+([A-Za-z_$][\w$]*)\[([A-Za-z_$][\w$]*)\]/);
				if (!mapping) return false;
				const [, mapName, vaultIdName] = mapping;
				const updatesOpenState =
					source.includes("ke(" + vaultIdName + ",!1)") ||
					source.includes("io(" + vaultIdName + ",!1)");
				return source.includes("Object.keys(" + mapName + ")") && updatesOpenState;
			});
			if (!nativeClose) {
				return JSON.stringify({ ok: false, error: "Obsidian native window mapping callback not found" });
			}

			const pluginClose = st.closeHandlers[wcId];
			if (pluginClose) win.removeListener("closed", pluginClose);
			delete st.closeHandlers[wcId];
			delete st.watched[wcId];
			try {
				nativeClose.call(win);
				win.removeListener("closed", nativeClose);
				st.overrides[wcId] = { id: shown.id, path: path.resolve(shown.path) };
				watch(win, wcId);
				reconcile(-1);
				log("released native mapping wc=" + wcId + " original=" + real.id + " shown=" + shown.id);
				return JSON.stringify({ ok: true, released: true, realId: real.id, shownId: shown.id });
			} catch (e) {
				watch(win, wcId);
				return JSON.stringify({ ok: false, error: String(e) });
			}
		},
		swap(wcId, targetId) {
			hook();
			const wc = webContents.fromId(wcId);
			if (!wc) return JSON.stringify({ ok: false, error: "Window not found" });
			const win = BrowserWindow.fromWebContents(wc);
			const R = vaults();
			const t = R[targetId];
			if (!t) return JSON.stringify({ ok: false, error: "Vault not found" });
			const real = realVault(wc);
			log("swap wc=" + wcId + " real=" + real.id + " target=" + targetId + " " + t.path);
			if (real.id === targetId) delete st.overrides[wcId];
			else st.overrides[wcId] = { id: targetId, path: path.resolve(t.path) };
			t.ts = Date.now();
			reconcile(-1);
			if (win) watch(win, wcId);
			log("swap ok, overrides=" + JSON.stringify(st.overrides));
			return JSON.stringify({ ok: true });
		},
	};
	st.api = api;
	return api;
})()`;

export default class CrossVaultSwitcher extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS };
	private origSendSync: SendSync | null = null;
	private origClose: (() => void) | null = null;
	private switching = false;
	private mainApi: MainApi | null = null;
	private pendingModifiedOpen = false;
	private modifierResetTimer: number | null = null;

	private onPointerDownCapture = (event: PointerEvent) => {
		this.pendingModifiedOpen = event.ctrlKey || event.metaKey;
		if (this.modifierResetTimer !== null) window.clearTimeout(this.modifierResetTimer);
		this.modifierResetTimer = this.pendingModifiedOpen
			? window.setTimeout(() => {
					this.pendingModifiedOpen = false;
					this.modifierResetTimer = null;
				}, 1000)
			: null;
	};

	private onClickCapture = (event: MouseEvent) => {
		this.pendingModifiedOpen = event.ctrlKey || event.metaKey || this.pendingModifiedOpen;
		if (this.modifierResetTimer !== null) window.clearTimeout(this.modifierResetTimer);
		this.modifierResetTimer = window.setTimeout(() => {
			this.pendingModifiedOpen = false;
			this.modifierResetTimer = null;
		}, 0);
	};

	async onload() {
		if (!Platform.isDesktopApp) return;
		await this.loadSettings();
		this.patch();
		document.addEventListener("pointerdown", this.onPointerDownCapture, true);
		document.addEventListener("click", this.onClickCapture, true);
		try {
			this.setTaskbarAppId(remote()?.getCurrentWindow());
		} catch (e) {
			this.dlog(`could not set current taskbar identity: ${errorText(e)}`);
		}

		this.addCommand({
			id: "switch-vault-in-current-window",
			name: "Switch vault in this window",
			callback: () => new VaultPickerModal(this.app, this).open(),
		});

		this.addSettingTab(new SettingsTab(this.app, this));

		if (this.settings.debugLog) {
			try {
				this.getMainApi();
				this.dlog(`plugin loaded in vault ${this.currentVaultPath() ?? "?"}`);
			} catch (e) {
				console.error("[cross-vault-switcher]", e);
			}
		}
	}

	onunload() {
		document.removeEventListener("pointerdown", this.onPointerDownCapture, true);
		document.removeEventListener("click", this.onClickCapture, true);
		if (this.modifierResetTimer !== null) window.clearTimeout(this.modifierResetTimer);
		this.modifierResetTimer = null;
		this.pendingModifiedOpen = false;
		const r = ipc();
		if (r && this.origSendSync) r.sendSync = this.origSendSync;
		if (this.origClose) window.close = this.origClose;
		this.origSendSync = null;
		this.origClose = null;
	}

	// ---------------------------------------------------------------- patches

	private patch() {
		const r = ipc();
		if (!r || this.origSendSync) return;
		const originalRaw = r.sendSync;
		this.origSendSync = originalRaw;
		const original = (channel: string, ...args: unknown[]): unknown => originalRaw.call(r, channel, ...args);

		r.sendSync = (channel: string, ...args: unknown[]): unknown => {
			if (channel === "vault-open" && this.settings.enabled && !this.switching) {
				const [target, replaceCurrentWindow] = args;
				if (typeof target === "string") {
					// Obsidian 1.15+ passes `true` for Ctrl/Cmd-click (replace
					// current window). Preserve the current window by translating
					// this to Obsidian's normal separate-window request.
					this.dlog(
						`vault-open target=${target} arg=${String(replaceCurrentWindow)} modified=${this.pendingModifiedOpen}`,
					);
					if (replaceCurrentWindow === true || this.pendingModifiedOpen) {
						return this.openSeparateWindow(target);
					}
					return this.switchTo(target);
				}
			}
			return original(channel, ...args);
		};

		// Obsidian's vault picker calls window.close() after some successful
		// vault-open requests. Suppress it while a switch is being handled.
		const origClose = window.close.bind(window);
		this.origClose = origClose;
		window.close = () => {
			if (this.switching) return;
			origClose();
		};
	}

	private send(channel: string, ...args: unknown[]): unknown {
		const r = ipc();
		if (!r) return undefined;
		return (this.origSendSync ?? r.sendSync).call(r, channel, ...args);
	}

	// ---------------------------------------------------------------- main api

	private getMainApi(): MainApi {
		if (this.mainApi) return this.mainApi;
		const vm = requireRemote().require("vm");
		const api = vm.runInThisContext(MAIN_PROCESS_CODE) as MainApi | undefined;
		if (!api) throw new Error("Main-process hook failed to load");
		if (this.settings.debugLog) api.setLog(this.settings.debugLog);
		if (api.install() !== "ok") throw new Error("Main-process hook failed to install");
		this.mainApi = api;
		return api;
	}

	private dlog(msg: string) {
		if (!this.settings.debugLog) return;
		try {
			this.mainApi?.log("[renderer] " + msg);
		} catch {
			// Logging is best-effort.
		}
	}

	private setTaskbarAppId(win: BrowserWindowLike | null | undefined) {
		if (!Platform.isWin || !win) return;
		try {
			// Match the AppUserModelID on the installed Obsidian shortcut so
			// Windows groups this BrowserWindow with the pinned Obsidian icon.
			win.setAppDetails({ appId: "md.obsidian" });
		} catch (e) {
			this.dlog(`could not set Windows taskbar identity: ${errorText(e)}`);
		}
	}

	// ---------------------------------------------------------------- helpers

	currentVaultPath(): string | null {
		const a = this.app.vault.adapter;
		return a instanceof FileSystemAdapter ? a.getBasePath() : null;
	}

	listVaults(): VaultEntry[] {
		const raw = this.send("vault-list") as VaultList | undefined;
		if (!raw) return [];
		return Object.entries(raw)
			.map(([id, v]) => ({ id, ...v }))
			.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
	}

	private isCurrent(path: string): boolean {
		const cur = this.currentVaultPath();
		return !!cur && norm(cur) === norm(path);
	}

	private findVaultId(api: MainApi, path: string): string | undefined {
		const list = JSON.parse(api.vaultsJson()) as VaultList;
		return Object.keys(list).find((k) => norm(list[k]?.path ?? "") === norm(path));
	}

	private suppressCloseForCurrentTask() {
		this.switching = true;
		window.setTimeout(() => {
			this.switching = false;
		}, 0);
	}

	// ---------------------------------------------------------------- switching

	/** Switch this window to a vault. Returns what vault-open would. */
	switchTo(path: string): unknown {
		if (this.isCurrent(path)) {
			this.suppressCloseForCurrentTask();
			return true;
		}
		try {
			return this.swap(path);
		} catch (e) {
			console.error("[cross-vault-switcher] swap failed", e);
			new Notice("Не удалось переключить волт в этом окне. Подробности — в консоли.");
			return false;
		}
	}

	/** Open a vault in another window, suppressing Obsidian's follow-up close(). */
	private openSeparateWindow(path: string): unknown {
		const rm = remote();
		const self = rm?.getCurrentWindow();
		// If this is the original vault assigned to the current BrowserWindow,
		// Obsidian will focus this window instead of creating another one.
		try {
			const api = this.getMainApi();
			const targetId = this.findVaultId(api, path);
			if (targetId && rm) {
				const wcId = rm.getCurrentWebContents().id;
				const mapping = JSON.parse(api.releaseNativeWindowMapping(wcId, targetId)) as NativeMappingResult;
				this.dlog(`native mapping result ${JSON.stringify(mapping)}`);
				if (!mapping.ok) {
					new Notice(`Не удалось открыть отдельное окно: ${mapping.error ?? "ошибка привязки окна"}`);
					return false;
				}
			}
			// Correct stale "open" flags before Obsidian decides whether to
			// create or focus a window for this vault.
			api.reconcileWindows();
		} catch (e) {
			this.dlog(`could not reconcile vault windows before opening: ${errorText(e)}`);
		}
		const before = new Set<number>(rm?.BrowserWindow.getAllWindows().map((win) => win.id) ?? []);
		this.suppressCloseForCurrentTask();
		let result: unknown;
		try {
			// `true` means creating a new vault, not opening an existing one.
			// `false` opens/focuses the registered vault in a separate window.
			result = this.send("vault-open", path, false);
		} finally {
			// The built-in picker may call window.close() immediately after the
			// synchronous IPC call. Let that call be suppressed, then restore it.
			window.setTimeout(() => (this.switching = false), 0);
		}
		if (result !== true) this.switching = false;
		this.dlog(`separate vault-open result=${String(result)} windowsBefore=${before.size}`);
		if (result === true && rm && self) {
			this.focusOpenedVault(path, rm, self, before);
		}
		return result;
	}

	private focusOpenedVault(
		path: string,
		rm: RemoteLike,
		self: BrowserWindowLike,
		before: Set<number>,
	) {
		let api: MainApi | null = null;
		try {
			api = this.getMainApi();
		} catch (e) {
			this.dlog(`could not inspect opened vault window: ${errorText(e)}`);
		}

		const started = Date.now();
		const timer = window.setInterval(() => {
			const fresh = rm.BrowserWindow.getAllWindows().find(
				(win) => !before.has(win.id) && !win.isDestroyed(),
			);
			if (fresh) {
				window.clearInterval(timer);
				this.dlog(`new vault window found id=${fresh.id}`);
				this.focusWhenVisible(fresh);
				return;
			}

			if (api) {
				try {
					const targetId = this.findVaultId(api, path);
					const winId = targetId ? api.findShowing(targetId, self.webContents.id) : -1;
					const existing = winId >= 0 ? rm.BrowserWindow.fromId(winId) : null;
					if (existing) {
						window.clearInterval(timer);
						this.dlog(`existing vault window found id=${existing.id}`);
						this.setTaskbarAppId(existing);
						existing.focus();
						return;
					}
				} catch (e) {
					this.dlog(`could not inspect vault windows: ${errorText(e)}`);
				}
			}

			if (Date.now() - started >= 8000) {
				window.clearInterval(timer);
				this.dlog(`no target window appeared after 8000ms; path=${path}`);
				console.warn("[cross-vault-switcher] no target window appeared", { path, windows: before.size });
				new Notice("Окно волта не появилось. Включите Debug log file в настройках плагина и повторите.");
			}
		}, 100);
	}

	private focusWhenVisible(target: BrowserWindowLike) {
		this.setTaskbarAppId(target);
		const focus = () => {
			try {
				if (target.isDestroyed()) return true;
				if (!target.isVisible()) return false;
				target.focus();
				return true;
			} catch {
				return true;
			}
		};
		if (focus()) return;
		const started = Date.now();
		const timer = window.setInterval(() => {
			if (focus() || Date.now() - started > 8000) window.clearInterval(timer);
		}, 25);
	}

	private swap(path: string): unknown {
		const rm = requireRemote();
		const api = this.getMainApi();
		const self = rm.getCurrentWindow();
		const wcId = rm.getCurrentWebContents().id;

		const targetId = this.findVaultId(api, path);
		// Unknown folder (not yet a registered vault): open it separately rather
		// than closing this window. The user can switch to it after it is registered.
		if (!targetId) return this.openSeparateWindow(path);

		// If this vault is already open elsewhere, focus it but keep this window.
		const winId = api.findShowing(targetId, wcId);
		if (winId >= 0) {
			const other = rm.BrowserWindow.fromId(winId);
			if (other && other.id !== self.id) {
				this.suppressCloseForCurrentTask();
				this.setTaskbarAppId(other);
				other.focus();
				return true;
			}
		}

		this.switching = true;
		void this.doSwap(api, wcId, targetId);
		return true;
	}

	private async doSwap(api: MainApi, wcId: number, targetId: string) {
		try {
			this.dlog(`doSwap start wc=${wcId} target=${targetId}`);
			// Flush unsaved editor content and the workspace layout first.
			const saves: Promise<void>[] = [];
			this.app.workspace.iterateAllLeaves((leaf) => {
				if (leaf.view instanceof TextFileView) saves.push(leaf.view.save());
			});
			await Promise.allSettled(saves);
			await this.app.workspace.requestSaveLayout.run();

			const res = JSON.parse(api.swap(wcId, targetId)) as SwapResult;
			this.dlog("swap result " + JSON.stringify(res));
			if (!res.ok) throw new Error(res.error ?? "Unknown error");
			window.location.reload();
		} catch (e) {
			this.switching = false;
			this.dlog("doSwap error " + errorText(e));
			console.error("[cross-vault-switcher]", e);
			new Notice(`Не удалось переключить волт: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<Settings> | null;
		this.settings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

// -------------------------------------------------------------------- picker

class VaultPickerModal extends SuggestModal<VaultEntry> {
	constructor(
		app: App,
	private plugin: CrossVaultSwitcher,
	) {
		super(app);
		this.setPlaceholder("Switch to vault…");
	}

	getSuggestions(query: string): VaultEntry[] {
		const cur = this.plugin.currentVaultPath();
		const q = query.toLowerCase();
		return this.plugin
			.listVaults()
			.filter((v) => !cur || norm(v.path) !== norm(cur))
			.filter((v) => v.path.toLowerCase().includes(q));
	}

	renderSuggestion(v: VaultEntry, el: HTMLElement) {
		el.createDiv({ text: v.path.split(/[\\/]/).pop() ?? v.path });
		el.createEl("small", { text: v.path, cls: "mod-muted" });
	}

	onChooseSuggestion(v: VaultEntry) {
		const res = this.plugin.switchTo(v.path);
		if (res !== true) new Notice(`Couldn't open vault: ${String(res)}`);
	}
}

// -------------------------------------------------------------------- settings

class SettingsTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: CrossVaultSwitcher,
	) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Use in Obsidian's vault switcher",
				desc: "Regular click switches this window; Ctrl/Cmd-click opens a separate window and keeps this one open.",
				control: { type: "toggle", key: "enabled", defaultValue: DEFAULT_SETTINGS.enabled },
			},
			{
				name: "Debug log file",
				desc: "Absolute path of a file to write diagnostics to. Leave empty to turn logging off.",
				control: { type: "text", key: "debugLog", defaultValue: DEFAULT_SETTINGS.debugLog, placeholder: "/path/to/swap.log" },
			},
		];
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof Settings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const s = this.plugin.settings;
		if (key === "enabled" && typeof value === "boolean") s.enabled = value;
		else if (key === "debugLog" && typeof value === "string") s.debugLog = value.trim();
		else return;
		await this.plugin.saveSettings();
	}
}
