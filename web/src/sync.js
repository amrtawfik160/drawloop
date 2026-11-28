import {
  CaptureUpdateAction,
  FONT_FAMILY,
  convertToExcalidrawElements,
  exportToBlob,
  exportToCanvas,
  exportToSvg,
  getCommonBounds,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";

const FLUSH_MS = 120;
// Room for Excalidraw's own toolbars, so a fitted drawing is never under them.
const CANVAS_OFFSETS = { top: 96, right: 24, bottom: 64, left: 24 };
const READABLE_ZOOM = 0.5;
// Excalidraw sizes a text element from whatever font the browser has at that moment, and it
// loads its fonts lazily. Text measured with a fallback font gets a box that is too narrow, and
// the real font is then cut off at the box's edge. So:
//   - a tiny off-screen export of every family starts the fonts loading at once
//     (approach from yctimlin/mcp_excalidraw),
//   - until they have really arrived, text keeps the size the server estimated, which is safe,
//   - when they arrive, every text is measured again.
let fontsReady = false;
let fontsLoading = null;
function loadFonts() {
  if (!fontsLoading) {
    const latin = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
    fontsLoading = exportToCanvas({
      elements: convertToExcalidrawElements(
        Object.values(FONT_FAMILY).map((fontFamily, i) => ({ type: "text", x: 0, y: i * 40, text: latin, fontFamily })),
      ),
      appState: {},
      files: null,
    })
      .then(() => {
        fontsReady = true;
      })
      .catch(() => undefined);
  }
  return fontsLoading;
}

/** The first scene waits a moment for the fonts, and never long on a slow connection. */
const fontsOrTimeout = (ms = 2500) => Promise.race([loadFonts(), new Promise((resolve) => setTimeout(resolve, ms))]);

/**
 * Excalidraw's restore, with two rules for text. Text is measured only with the real fonts, and
 * before that the server's estimate stands. And text that turns out wider or narrower than the
 * estimate stays where its alignment anchors it: a centered caption stays centered under its
 * icon, a right-aligned axis number keeps its right edge.
 */
function restore(elements, measure = fontsReady) {
  const restored = restoreElements(elements, null, { repairBindings: true, refreshDimensions: measure });
  if (!measure) return restored;
  const source = new Map(elements.map((el) => [el.id, el]));
  return restored.map((el) => {
    const was = source.get(el.id);
    if (el.type !== "text" || el.containerId || !was || el.textAlign === "left" || el.autoResize === false) return el;
    const grew = el.width - was.width;
    if (Math.abs(grew) < 0.5 || Math.abs(el.x - was.x) > 0.01) return el;
    return { ...el, x: el.x - (el.textAlign === "center" ? grew / 2 : grew) };
  });
}

/**
 * Show the whole drawing when that keeps it readable. A drawing too large for that is shown
 * from its top left corner at a zoom where labels can still be read, as a document would open.
 */
function fitView(api, animate) {
  const elements = api.getSceneElements();
  if (!elements.length) return;
  const [minX, minY, maxX, maxY] = getCommonBounds(elements);
  const state = api.getAppState();
  const room = { width: state.width - CANVAS_OFFSETS.left - CANVAS_OFFSETS.right, height: state.height - CANVAS_OFFSETS.top - CANVAS_OFFSETS.bottom };
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const whole = Math.min(room.width / width, room.height / height, 1);
  if (whole >= READABLE_ZOOM) {
    api.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.95, canvasOffsets: CANVAS_OFFSETS, maxZoom: 1, animate });
    return;
  }
  const zoom = Math.max(READABLE_ZOOM, Math.min(room.width / width, 1));
  const left = CANVAS_OFFSETS.left + Math.max(0, (room.width - width * zoom) / 2);
  api.updateScene({
    appState: { zoom: { value: zoom }, scrollX: left / zoom - minX, scrollY: CANVAS_OFFSETS.top / zoom - minY },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Keeps this tab's Excalidraw scene and the server's scene the same.
 * Each element carries a version. A copy travels only when its version differs from the
 * last one exchanged, and the higher version wins on both sides.
 */
export class BoardSync {
  constructor(handlers) {
    this.handlers = handlers;
    this.api = null;
    this.socket = null;
    this.synced = new Map();
    this.outgoing = new Set();
    this.sentFiles = new Set();
    this.backlog = [];
    this.pendingInit = null;
    this.ready = false;
    this.file = null;
    this.selectionKey = "";
    this.flushTimer = null;
    this.closed = false;
    // Text sizes this tab has already reported to the server, by element id.
    this.measured = new Map();
    this.remeasureTimer = null;
    loadFonts().then(() => this.remeasureSoon());
    // A family that loads later, such as CJK glyphs, changes text sizes again.
    document.fonts?.addEventListener?.("loadingdone", () => this.remeasureSoon());
  }

  remeasureSoon(delay = 80) {
    clearTimeout(this.remeasureTimer);
    this.remeasureTimer = setTimeout(() => this.remeasure(), delay);
  }

  /**
   * Measure every text again with the fonts that are loaded now, and correct the ones whose box
   * is the wrong size. Versions are not touched: this is the same text, drawn correctly.
   */
  remeasure() {
    const api = this.api;
    if (!api || !this.ready || !fontsReady) return;
    const state = api.getAppState();
    if (state.editingTextElement || state.newElement || state.selectedElementsAreBeingDragged || state.isResizing) {
      this.remeasureSoon(700);
      return;
    }
    const before = api.getSceneElementsIncludingDeleted();
    const fresh = new Map(restore(before, true).map((el) => [el.id, el]));
    let changed = false;
    const next = before.map((el) => {
      const now = fresh.get(el.id);
      if (el.type !== "text" || el.isDeleted || !now || now.isDeleted) return el;
      if (Math.abs(now.width - el.width) < 0.5 && Math.abs(now.height - el.height) < 0.5 && Math.abs(now.y - el.y) < 0.5 && now.text === el.text) return el;
      changed = true;
      return { ...el, x: now.x, y: now.y, width: now.width, height: now.height, text: now.text };
    });
    if (changed) api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
    this.reportMeasured();
  }

  /**
   * Tell the server the real size of each text. The server can only estimate, and its copy is
   * what gets saved to the file, exported and shared, so it needs the measured one.
   */
  reportMeasured() {
    if (!fontsReady || !this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    const elements = [];
    for (const el of this.api.getSceneElements()) {
      if (el.type !== "text" || this.synced.get(el.id) !== el.version) continue;
      const key = [el.version, el.x, el.y, el.width, el.height].map((n) => Math.round(n * 10) / 10).join("|");
      if (this.measured.get(el.id) === key) continue;
      this.measured.set(el.id, key);
      elements.push({ id: el.id, version: el.version, x: el.x, y: el.y, width: el.width, height: el.height, text: el.text });
    }
    if (elements.length) this.send({ type: "measured", elements });
  }

  attach(api) {
    this.api = api;
    if (this.pendingInit) this.applyInit(this.pendingInit);
  }

  connect() {
    // The page address names the board: /b/<key>.
    const key = /^\/b\/([a-f0-9]+)/.exec(window.location.pathname)?.[1] ?? "";
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws?board=${key}`);
    this.socket = socket;
    socket.onopen = () => this.handlers.onStatus(true);
    socket.onmessage = (event) => this.receive(JSON.parse(event.data));
    socket.onclose = () => {
      if (this.socket !== socket || this.closed) return;
      this.ready = false;
      this.handlers.onStatus(false);
      setTimeout(() => this.connect(), 1500);
    };
  }

  close() {
    this.closed = true;
    this.socket?.close();
  }

  send(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  receive(message) {
    switch (message.type) {
      case "init":
        this.handlers.onInit(message);
        if (this.api) this.applyInit(message);
        else this.pendingInit = message;
        break;
      case "patch":
        if (this.ready) this.applyRemote(message.elements, message.actor);
        else this.backlog.push(message);
        break;
      case "files":
        this.addFiles(message.files);
        break;
      case "message":
        this.handlers.onMessage(message.message);
        break;
      case "presence":
        this.handlers.onPresence(message.presence);
        break;
      case "pending":
        this.handlers.onPending(message);
        break;
      case "issues":
        this.handlers.onIssues(message.issues);
        break;
      case "rounds":
        this.handlers.onRounds(message.rounds);
        break;
      case "ended":
        this.handlers.onEnded(message.ended);
        break;
      case "library":
        this.handlers.onLibrary(message.id);
        break;
      case "focus":
        this.handlers.onAgentChange(this.focus(message.ids));
        break;
      case "export":
      case "mermaid":
      case "svg":
        this.answer(message);
        break;
      default:
    }
  }

  addFiles(files) {
    const list = Object.values(files ?? {});
    if (!list.length || !this.api) return;
    this.api.addFiles(list);
    for (const file of list) this.sentFiles.add(file.id);
  }

  async applyInit(message) {
    this.pendingInit = null;
    this.ready = false;
    await fontsOrTimeout();
    const api = this.api;
    const sameBoard = this.file === message.board.file;
    this.file = message.board.file;
    this.addFiles(message.files);
    const remote = restore(message.elements);
    // A reconnect to the same board keeps edits made while offline. A different board replaces the scene.
    const local = sameBoard ? api.getSceneElementsIncludingDeleted() : [];
    const next = sameBoard ? reconcileElements(local, remote, api.getAppState()) : remote;
    this.synced = new Map(remote.map((el) => [el.id, el.version]));
    if (!sameBoard) this.outgoing.clear();
    api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
    if (!sameBoard) {
      api.history.clear();
      fitView(api, false);
    }
    this.ready = true;
    for (const queued of this.backlog.splice(0)) this.applyRemote(queued.elements, queued.actor);
    this.onChange(api.getSceneElementsIncludingDeleted(), api.getAppState());
    this.reportMeasured();
  }

  applyRemote(elements, actor) {
    const api = this.api;
    const local = api.getSceneElementsIncludingDeleted();
    const wasEmpty = !local.some((el) => !el.isDeleted);
    const ids = new Set(elements.map((el) => el.id));
    // Copies from another tab are finished Excalidraw elements and go in as they are: restoring
    // them would delete a label that is still empty because its author is typing it.
    // Agent elements carry estimated text sizes, so they are restored against the whole scene,
    // which measures each label inside its container. Only the remote copies are kept.
    const remote =
      actor === "agent"
        ? restore([...local.filter((el) => !ids.has(el.id)), ...elements]).filter((el) => ids.has(el.id))
        : elements;
    const next = reconcileElements(local, remote, api.getAppState());
    const byId = new Map(next.map((el) => [el.id, el]));
    for (const el of remote) {
      const now = byId.get(el.id);
      if (now && now.version === el.version && now.versionNonce === el.versionNonce) this.synced.set(el.id, el.version);
    }
    api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
    if (actor !== "agent") return;
    this.reportMeasured();
    const live = remote.filter((el) => !el.isDeleted);
    if (live.length) this.handlers.onAgentChange(live.filter((el) => !el.containerId).map((el) => el.id));
    if (wasEmpty && live.length) fitView(api, true);
    else if (this.handlers.shouldFollow() && live.length) {
      api.scrollToContent(live, { fitToViewport: true, viewportZoomFactor: 0.8, canvasOffsets: CANVAS_OFFSETS, animate: true });
    }
  }

  /** Excalidraw's onChange: queue every element whose version the server has not seen. */
  onChange(elements, appState) {
    if (!this.ready) return;
    let dirty = false;
    for (const el of elements) {
      if (this.synced.get(el.id) === el.version) continue;
      if (el.isDeleted && !this.synced.has(el.id)) continue;
      this.outgoing.add(el.id);
      dirty = true;
    }
    if (dirty && !this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);

    const selected = Object.keys(appState.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds[id]).sort();
    const key = selected.join(",");
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      this.send({ type: "selection", ids: selected });
    }
  }

  flush() {
    this.flushTimer = null;
    if (!this.ready || !this.outgoing.size || this.socket?.readyState !== WebSocket.OPEN) return;
    // The last patch has not left yet: the link is slower than the edits. Wait for it, so a long
    // drag of many elements sends its newest positions instead of queueing every step.
    if (this.socket.bufferedAmount > 0) {
      this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
      return;
    }
    const elements = this.api.getSceneElementsIncludingDeleted().filter((el) => this.outgoing.has(el.id));
    this.outgoing.clear();
    const known = this.api.getFiles();
    const files = {};
    for (const el of elements) {
      if (el.type === "image" && el.fileId && known[el.fileId] && !this.sentFiles.has(el.fileId)) {
        files[el.fileId] = known[el.fileId];
        this.sentFiles.add(el.fileId);
      }
    }
    if (Object.keys(files).length) this.send({ type: "files", files });
    for (const el of elements) this.synced.set(el.id, el.version);
    this.send({ type: "patch", elements });
  }

  /** Store an image on the server. Returns its id, which a note then carries. */
  async upload(file) {
    const response = await fetch("/api/attachments", { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? "The image could not be attached.");
    return result.id;
  }

  /** Scroll and zoom to these elements, or to the whole drawing. Returns the ids that are on the board. */
  focus(ids) {
    const api = this.api;
    if (!api) return [];
    const wanted = new Set(ids ?? []);
    const targets = api.getSceneElements().filter((el) => wanted.has(el.id));
    if (!targets.length) {
      fitView(api, true);
      return [];
    }
    api.scrollToContent(targets, {
      fitToViewport: true,
      viewportZoomFactor: 0.9,
      canvasOffsets: CANVAS_OFFSETS,
      maxZoom: 1.4,
      animate: true,
    });
    return targets.map((el) => el.id);
  }

  /** Work the server asks of a tab because it needs Excalidraw: PNG export and Mermaid conversion. */
  async answer(request) {
    try {
      const work = { export: () => this.exportPng(request), mermaid: () => this.convertMermaid(request), svg: () => this.exportSvg() };
      const result = await work[request.type]();
      this.send({ type: "result", requestId: request.requestId, ...result });
    } catch (error) {
      this.send({ type: "result", requestId: request.requestId, error: String(error?.message ?? error) });
    }
  }

  async exportPng({ ids, dark, scale }) {
    const api = this.api;
    const all = api.getSceneElements();
    const wanted = ids?.length ? new Set(ids) : null;
    const elements = wanted ? all.filter((el) => wanted.has(el.id) || (el.containerId && wanted.has(el.containerId))) : all;
    if (!elements.length) throw new Error("There is nothing to render.");
    const zoom = Math.min(Math.max(Number(scale) || 1, 1), 3);
    const blob = await exportToBlob({
      elements,
      appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: dark === true },
      files: api.getFiles(),
      mimeType: "image/png",
      exportPadding: 24,
      getDimensions: (width, height) => {
        const fit = Math.min(zoom, 2600 / Math.max(width, height));
        return { width: Math.round(width * fit), height: Math.round(height * fit), scale: fit };
      },
    });
    return { data: await blobToBase64(blob) };
  }

  /**
   * The drawing as SVG with its fonts embedded, for a standalone page. HTML cards are drawn as
   * empty boxes by Excalidraw, so their pages and positions go along for the page to place.
   */
  async exportSvg() {
    const api = this.api;
    const elements = api.getSceneElements();
    if (!elements.length) throw new Error("There is nothing to export.");
    const padding = 40;
    const state = api.getAppState();
    const svg = await exportToSvg({
      elements,
      appState: { ...state, exportBackground: true, exportWithDarkMode: false, exportEmbedScene: false },
      files: api.getFiles(),
      exportPadding: padding,
    });
    const [minX, minY] = getCommonBounds(elements);
    const cards = elements
      .filter((el) => el.type === "iframe" && el.customData?.generationData?.html)
      .map((el) => ({ x: el.x - minX + padding, y: el.y - minY + padding, width: el.width, height: el.height, html: el.customData.generationData.html }));
    return {
      svg: new XMLSerializer().serializeToString(svg),
      width: Math.ceil(parseFloat(svg.getAttribute("width"))),
      height: Math.ceil(parseFloat(svg.getAttribute("height"))),
      background: state.viewBackgroundColor || "#ffffff",
      cards,
    };
  }

  async convertMermaid({ source, x, y }) {
    const { parseMermaidToExcalidraw } = await import("@excalidraw/mermaid-to-excalidraw");
    const parsed = await parseMermaidToExcalidraw(source);
    const elements = convertToExcalidrawElements(parsed.elements, { regenerateIds: true });
    if (!elements.length) throw new Error("Mermaid produced no shapes. Check the diagram source.");
    const [minX, minY] = getCommonBounds(elements);
    const existing = this.api.getSceneElements();
    const [, top, right] = existing.length ? getCommonBounds(existing) : [0, 100, 20, 0];
    const dx = (x ?? right + 80) - minX;
    const dy = (y ?? top) - minY;
    return { elements: elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy })), files: parsed.files ?? {} };
  }
}
