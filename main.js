"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// main.ts
var main_exports = {};
__export(main_exports, {
  default: () => CrossVaultSwitcher
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");
var DEFAULT_SETTINGS = {
  enabled: true,
  debugLog: ""
};
var electron = () => window.electron;
var remote = () => electron()?.remote;
var ipc = () => electron()?.ipcRenderer;
function requireRemote() {
  const r = remote();
  if (!r) throw new Error("@electron/remote is not available");
  return r;
}
function norm(p) {
  return p.replace(/[\\/]+$/, "").toLowerCase();
}
function errorText(e) {
  return e instanceof Error ? e.stack ?? e.message : String(e);
}
var MAIN_PROCESS_CODE = String.raw`(function () {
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
var CrossVaultSwitcher = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.settings = { ...DEFAULT_SETTINGS };
    this.origSendSync = null;
    this.origClose = null;
    this.switching = false;
    this.mainApi = null;
    this.pendingModifiedOpen = false;
    this.modifierResetTimer = null;
    this.onPointerDownCapture = (event) => {
      this.pendingModifiedOpen = event.ctrlKey || event.metaKey;
      if (this.modifierResetTimer !== null) window.clearTimeout(this.modifierResetTimer);
      this.modifierResetTimer = this.pendingModifiedOpen ? window.setTimeout(() => {
        this.pendingModifiedOpen = false;
        this.modifierResetTimer = null;
      }, 1e3) : null;
    };
    this.onClickCapture = (event) => {
      this.pendingModifiedOpen = event.ctrlKey || event.metaKey || this.pendingModifiedOpen;
      if (this.modifierResetTimer !== null) window.clearTimeout(this.modifierResetTimer);
      this.modifierResetTimer = window.setTimeout(() => {
        this.pendingModifiedOpen = false;
        this.modifierResetTimer = null;
      }, 0);
    };
  }
  async onload() {
    if (!import_obsidian.Platform.isDesktopApp) return;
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
      callback: () => new VaultPickerModal(this.app, this).open()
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
  patch() {
    const r = ipc();
    if (!r || this.origSendSync) return;
    const originalRaw = r.sendSync;
    this.origSendSync = originalRaw;
    const original = (channel, ...args) => originalRaw.call(r, channel, ...args);
    r.sendSync = (channel, ...args) => {
      if (channel === "vault-open" && this.settings.enabled && !this.switching) {
        const [target, replaceCurrentWindow] = args;
        if (typeof target === "string") {
          this.dlog(
            `vault-open target=${target} arg=${String(replaceCurrentWindow)} modified=${this.pendingModifiedOpen}`
          );
          if (replaceCurrentWindow === true || this.pendingModifiedOpen) {
            return this.openSeparateWindow(target);
          }
          return this.switchTo(target);
        }
      }
      return original(channel, ...args);
    };
    const origClose = window.close.bind(window);
    this.origClose = origClose;
    window.close = () => {
      if (this.switching) return;
      origClose();
    };
  }
  send(channel, ...args) {
    const r = ipc();
    if (!r) return void 0;
    return (this.origSendSync ?? r.sendSync).call(r, channel, ...args);
  }
  // ---------------------------------------------------------------- main api
  getMainApi() {
    if (this.mainApi) return this.mainApi;
    const vm = requireRemote().require("vm");
    const api = vm.runInThisContext(MAIN_PROCESS_CODE);
    if (!api) throw new Error("Main-process hook failed to load");
    if (this.settings.debugLog) api.setLog(this.settings.debugLog);
    if (api.install() !== "ok") throw new Error("Main-process hook failed to install");
    this.mainApi = api;
    return api;
  }
  dlog(msg) {
    if (!this.settings.debugLog) return;
    try {
      this.mainApi?.log("[renderer] " + msg);
    } catch {
    }
  }
  setTaskbarAppId(win) {
    if (!import_obsidian.Platform.isWin || !win) return;
    try {
      win.setAppDetails({ appId: "md.obsidian" });
    } catch (e) {
      this.dlog(`could not set Windows taskbar identity: ${errorText(e)}`);
    }
  }
  // ---------------------------------------------------------------- helpers
  currentVaultPath() {
    const a = this.app.vault.adapter;
    return a instanceof import_obsidian.FileSystemAdapter ? a.getBasePath() : null;
  }
  listVaults() {
    const raw = this.send("vault-list");
    if (!raw) return [];
    return Object.entries(raw).map(([id, v]) => ({ id, ...v })).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
  }
  isCurrent(path) {
    const cur = this.currentVaultPath();
    return !!cur && norm(cur) === norm(path);
  }
  findVaultId(api, path) {
    const list = JSON.parse(api.vaultsJson());
    return Object.keys(list).find((k) => norm(list[k]?.path ?? "") === norm(path));
  }
  suppressCloseForCurrentTask() {
    this.switching = true;
    window.setTimeout(() => {
      this.switching = false;
    }, 0);
  }
  // ---------------------------------------------------------------- switching
  /** Switch this window to a vault. Returns what vault-open would. */
  switchTo(path) {
    if (this.isCurrent(path)) {
      this.suppressCloseForCurrentTask();
      return true;
    }
    try {
      return this.swap(path);
    } catch (e) {
      console.error("[cross-vault-switcher] swap failed", e);
      new import_obsidian.Notice("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0432\u043E\u043B\u0442 \u0432 \u044D\u0442\u043E\u043C \u043E\u043A\u043D\u0435. \u041F\u043E\u0434\u0440\u043E\u0431\u043D\u043E\u0441\u0442\u0438 \u2014 \u0432 \u043A\u043E\u043D\u0441\u043E\u043B\u0438.");
      return false;
    }
  }
  /** Open a vault in another window, suppressing Obsidian's follow-up close(). */
  openSeparateWindow(path) {
    const rm = remote();
    const self = rm?.getCurrentWindow();
    try {
      const api = this.getMainApi();
      const targetId = this.findVaultId(api, path);
      if (targetId && rm) {
        const wcId = rm.getCurrentWebContents().id;
        const mapping = JSON.parse(api.releaseNativeWindowMapping(wcId, targetId));
        this.dlog(`native mapping result ${JSON.stringify(mapping)}`);
        if (!mapping.ok) {
          new import_obsidian.Notice(`\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043A\u0440\u044B\u0442\u044C \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u043E\u0435 \u043E\u043A\u043D\u043E: ${mapping.error ?? "\u043E\u0448\u0438\u0431\u043A\u0430 \u043F\u0440\u0438\u0432\u044F\u0437\u043A\u0438 \u043E\u043A\u043D\u0430"}`);
          return false;
        }
      }
      api.reconcileWindows();
    } catch (e) {
      this.dlog(`could not reconcile vault windows before opening: ${errorText(e)}`);
    }
    const before = new Set(rm?.BrowserWindow.getAllWindows().map((win) => win.id) ?? []);
    this.suppressCloseForCurrentTask();
    let result;
    try {
      result = this.send("vault-open", path, false);
    } finally {
      window.setTimeout(() => this.switching = false, 0);
    }
    if (result !== true) this.switching = false;
    this.dlog(`separate vault-open result=${String(result)} windowsBefore=${before.size}`);
    if (result === true && rm && self) {
      this.focusOpenedVault(path, rm, self, before);
    }
    return result;
  }
  focusOpenedVault(path, rm, self, before) {
    let api = null;
    try {
      api = this.getMainApi();
    } catch (e) {
      this.dlog(`could not inspect opened vault window: ${errorText(e)}`);
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      const fresh = rm.BrowserWindow.getAllWindows().find(
        (win) => !before.has(win.id) && !win.isDestroyed()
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
      if (Date.now() - started >= 8e3) {
        window.clearInterval(timer);
        this.dlog(`no target window appeared after 8000ms; path=${path}`);
        console.warn("[cross-vault-switcher] no target window appeared", { path, windows: before.size });
        new import_obsidian.Notice("\u041E\u043A\u043D\u043E \u0432\u043E\u043B\u0442\u0430 \u043D\u0435 \u043F\u043E\u044F\u0432\u0438\u043B\u043E\u0441\u044C. \u0412\u043A\u043B\u044E\u0447\u0438\u0442\u0435 Debug log file \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043B\u0430\u0433\u0438\u043D\u0430 \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435.");
      }
    }, 100);
  }
  focusWhenVisible(target) {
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
      if (focus() || Date.now() - started > 8e3) window.clearInterval(timer);
    }, 25);
  }
  swap(path) {
    const rm = requireRemote();
    const api = this.getMainApi();
    const self = rm.getCurrentWindow();
    const wcId = rm.getCurrentWebContents().id;
    const targetId = this.findVaultId(api, path);
    if (!targetId) return this.openSeparateWindow(path);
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
  async doSwap(api, wcId, targetId) {
    try {
      this.dlog(`doSwap start wc=${wcId} target=${targetId}`);
      const saves = [];
      this.app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof import_obsidian.TextFileView) saves.push(leaf.view.save());
      });
      await Promise.allSettled(saves);
      await this.app.workspace.requestSaveLayout.run();
      const res = JSON.parse(api.swap(wcId, targetId));
      this.dlog("swap result " + JSON.stringify(res));
      if (!res.ok) throw new Error(res.error ?? "Unknown error");
      window.location.reload();
    } catch (e) {
      this.switching = false;
      this.dlog("doSwap error " + errorText(e));
      console.error("[cross-vault-switcher]", e);
      new import_obsidian.Notice(`\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0438\u0442\u044C \u0432\u043E\u043B\u0442: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  async loadSettings() {
    const data = await this.loadData();
    this.settings = { ...DEFAULT_SETTINGS, ...data ?? {} };
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
};
var VaultPickerModal = class extends import_obsidian.SuggestModal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.setPlaceholder("Switch to vault\u2026");
  }
  getSuggestions(query) {
    const cur = this.plugin.currentVaultPath();
    const q = query.toLowerCase();
    return this.plugin.listVaults().filter((v) => !cur || norm(v.path) !== norm(cur)).filter((v) => v.path.toLowerCase().includes(q));
  }
  renderSuggestion(v, el) {
    el.createDiv({ text: v.path.split(/[\\/]/).pop() ?? v.path });
    el.createEl("small", { text: v.path, cls: "mod-muted" });
  }
  onChooseSuggestion(v) {
    const res = this.plugin.switchTo(v.path);
    if (res !== true) new import_obsidian.Notice(`Couldn't open vault: ${String(res)}`);
  }
};
var SettingsTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  getSettingDefinitions() {
    return [
      {
        name: "Use in Obsidian's vault switcher",
        desc: "Regular click switches this window; Ctrl/Cmd-click opens a separate window and keeps this one open.",
        control: { type: "toggle", key: "enabled", defaultValue: DEFAULT_SETTINGS.enabled }
      },
      {
        name: "Debug log file",
        desc: "Absolute path of a file to write diagnostics to. Leave empty to turn logging off.",
        control: { type: "text", key: "debugLog", defaultValue: DEFAULT_SETTINGS.debugLog, placeholder: "/path/to/swap.log" }
      }
    ];
  }
  getControlValue(key) {
    return this.plugin.settings[key];
  }
  async setControlValue(key, value) {
    const s = this.plugin.settings;
    if (key === "enabled" && typeof value === "boolean") s.enabled = value;
    else if (key === "debugLog" && typeof value === "string") s.debugLog = value.trim();
    else return;
    await this.plugin.saveSettings();
  }
};
