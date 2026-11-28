import fs from "node:fs";
import path from "node:path";
import { Board } from "./board.js";
import { Conversation } from "./conversation.js";
import { lintIssues } from "./describe.js";
import { diffScenes, kindOf, labelOf, nameOf } from "./diff.js";
import { attachmentsDir, boardKey, loadBoard, rememberBoard, saveBoard } from "./persist.js";
import { randomId } from "./skeleton.js";

const KEEP_ROUNDS = 10;
const ATTACHMENT_ID = /^[a-f0-9]{16}\.(png|jpg|webp)$/;

export const POLL_NEXT_STEP =
  "Apply this feedback with draw and erase. Then call poll again with reply set to one or two sentences for the user. The reply shows in the board's chat and poll keeps waiting for the next message.";

export class HttpError extends Error {
  constructor(status, message, nextStep) {
    super(message);
    this.status = status;
    this.nextStep = nextStep;
  }
}

/** The stored file of an attachment id, or null. An id is a content hash, never a path. */
export function attachmentPath(id) {
  if (typeof id !== "string" || !ATTACHMENT_ID.test(id)) return null;
  const file = path.join(attachmentsDir(), id);
  return fs.existsSync(file) ? file : null;
}

/**
 * One open board: its scene, its chat, the tabs showing it and the agent waiting on it.
 * A server holds many of these at once, and nothing in one reaches another.
 */
export class Session {
  constructor(file, { baseUrl, requests }) {
    const loaded = loadBoard(file);
    this.file = file;
    this.key = boardKey(file);
    this.baseUrl = baseUrl;
    this.requests = requests;
    this.tabs = new Set();
    this.board = new Board(loaded);
    this.checkpoints = loaded.checkpoints;
    this.appState = loaded.appState;
    this.rounds = loaded.rounds;
    this.roundOpen = false;
    // The public page made from this board, if any: its address and the key that can change it.
    this.published = loaded.published;
    this.selection = [];
    this.touched = Date.now();
    this.saveTimer = null;
    this.pendingTimer = null;
    this.roundTimer = null;
    this.conversation = new Conversation({
      messages: loaded.messages,
      onChange: (event) => {
        if (event.message) this.broadcast({ type: "message", message: event.message });
        if (event.presence) this.broadcast({ type: "presence", presence: this.conversation.presence });
        this.saveSoon();
      },
    });
    rememberBoard(file);
  }

  get url() {
    return `${this.baseUrl()}b/${this.key}`;
  }

  get name() {
    return path.basename(this.file);
  }

  info() {
    return {
      board: this.file,
      url: this.url,
      elements: this.board.list().length,
      tabs: this.tabs.size,
      presence: this.conversation.presence,
    };
  }

  // ---- disk ---------------------------------------------------------------

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    saveBoard(this.file, {
      elements: this.board.list(),
      files: this.board.files,
      appState: this.appState,
      messages: this.conversation.messages,
      baseline: [...this.board.baseline.values()],
      checkpoints: this.checkpoints,
      rounds: this.rounds,
      published: this.published,
    });
  }

  /** The board as an Excalidraw file. */
  scene() {
    return {
      type: "excalidraw",
      version: 2,
      source: "drawloop",
      elements: this.board.list(),
      appState: { gridSize: null, viewBackgroundColor: "#ffffff", ...this.appState },
      files: this.board.files,
    };
  }

  get title() {
    return this.name.replace(/\.excalidraw(\.json)?$/i, "");
  }

  saveSoon() {
    this.saveTimer ??= setTimeout(() => {
      try {
        this.save();
      } catch (error) {
        console.error(`drawloop: could not save ${this.file}: ${error.message}`);
      }
    }, 400);
  }

  close() {
    clearTimeout(this.pendingTimer);
    clearTimeout(this.roundTimer);
    try {
      this.save();
    } catch (error) {
      console.error(`drawloop: could not save ${this.file}: ${error.message}`);
    }
    for (const tab of this.tabs) tab.terminate();
  }

  // ---- what tabs are told -------------------------------------------------

  pending() {
    const diff = diffScenes(this.board.baseline, this.board.elements);
    return { count: diff.count, summary: diff.summary.slice(0, 8) };
  }

  pendingSoon() {
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => {
      this.broadcast({ type: "pending", ...this.pending() });
      this.broadcast({ type: "issues", issues: lintIssues(this.board.list()) });
    }, 250);
  }

  roundsMeta() {
    return this.rounds.map((round) => ({ id: round.id, at: round.at, elements: round.elements.length, counts: round.counts ?? {} }));
  }

  initMessage() {
    return {
      type: "init",
      board: { file: this.file, name: this.name, key: this.key },
      elements: this.board.all(),
      files: this.board.files,
      messages: this.conversation.messages,
      presence: this.conversation.presence,
      pending: this.pending(),
      issues: lintIssues(this.board.list()),
      rounds: this.roundsMeta(),
      ended: this.conversation.ended,
    };
  }

  send(tab, message) {
    if (tab.readyState === 1) tab.send(JSON.stringify(message));
  }

  broadcast(message, except) {
    for (const tab of this.tabs) if (tab !== except) this.send(tab, message);
  }

  addTab(tab) {
    this.tabs.add(tab);
    this.touched = Date.now();
    this.send(tab, this.initMessage());
  }

  /** Ask an open tab to do work only Excalidraw can do: render a PNG or convert Mermaid. */
  askTab(type, payload, timeoutMs = 20000) {
    const tab = [...this.tabs].reverse().find((t) => t.readyState === 1);
    if (!tab) {
      throw new HttpError(409, "No browser tab has the board open.", `Ask the user to open ${this.url} and retry. look without image works with no tab.`);
    }
    const requestId = randomId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(requestId);
        reject(new HttpError(504, `The browser tab did not answer the ${type} request in time.`));
      }, timeoutMs);
      this.requests.set(requestId, { resolve, reject, timer });
      this.send(tab, { type, requestId, ...payload });
    });
  }

  // ---- agent writes -------------------------------------------------------

  /**
   * Keep a copy of the board from before a burst of agent work, so the user can go back to it.
   * One burst is everything the agent does until it takes feedback again or goes quiet for a minute.
   */
  beginRound() {
    clearTimeout(this.roundTimer);
    this.roundTimer = setTimeout(() => (this.roundOpen = false), 60000);
    this.roundTimer.unref?.();
    if (this.roundOpen) return;
    this.roundOpen = true;
    this.pushRound({});
  }

  pushRound(counts) {
    this.rounds.push({ id: randomId(), at: new Date().toISOString(), elements: structuredClone(this.board.list()), counts });
    if (this.rounds.length > KEEP_ROUNDS) this.rounds.splice(0, this.rounds.length - KEEP_ROUNDS);
  }

  /** Publish an agent write: live to every tab, one line in the chat, and to disk. */
  agentWrote(changed, counts) {
    if (!changed.length) return;
    this.touched = Date.now();
    this.broadcast({ type: "patch", actor: "agent", elements: changed });
    const ids = changed.filter((el) => !el.isDeleted && !el.containerId).map((el) => el.id);
    if (Object.values(counts).some(Boolean)) this.conversation.activity(counts, ids);
    const round = this.roundOpen ? this.rounds[this.rounds.length - 1] : null;
    if (round) {
      for (const [key, value] of Object.entries(counts)) if (value) round.counts[key] = (round.counts[key] ?? 0) + value;
      this.broadcast({ type: "rounds", rounds: this.roundsMeta() });
    }
    this.saveSoon();
    this.pendingSoon();
  }

  /** Quick answers the agent offers under a question. */
  optionsOf(options) {
    return (Array.isArray(options) ? options : []).map((o) => String(o).trim().slice(0, 80)).filter(Boolean).slice(0, 6);
  }

  /** The elements a chat message points at, as the chat shows them. */
  targetsOf(ids) {
    const map = this.board.elements;
    const seen = new Set();
    return (Array.isArray(ids) ? ids : [])
      .map((id) => this.board.get(String(id)))
      // A selected piece of an icon stands for the icon.
      .map((el) => (el?.customData?.iconPart ? this.board.get(el.customData.iconPart) : el))
      .filter((el) => el && !seen.has(el.id) && seen.add(el.id))
      .slice(0, 50)
      .map((el) => ({ id: el.id, kind: kindOf(el), type: el.customData?.icon ? "icon" : el.customData?.chart ? "chart" : el.type, label: labelOf(el, map).replace(/\s+/g, " ").slice(0, 60) }));
  }

  reply(text, ids, options) {
    this.conversation.agentReply(text, this.targetsOf(ids), this.optionsOf(options));
  }

  // ---- the user -----------------------------------------------------------

  onTabMessage(tab, message) {
    if (message.type === "patch") {
      const { accepted, rejected } = this.board.applyUserPatch(message.elements);
      if (accepted.length) {
        this.broadcast({ type: "patch", actor: "user", elements: accepted }, tab);
        this.saveSoon();
        this.pendingSoon();
      }
      if (rejected.length) this.send(tab, { type: "patch", actor: "server", elements: rejected });
    } else if (message.type === "files") {
      Object.assign(this.board.files, message.files ?? {});
      this.broadcast({ type: "files", files: message.files ?? {} }, tab);
      this.saveSoon();
    } else if (message.type === "measured") {
      this.applyMeasured(message.elements);
    } else if (message.type === "selection") {
      this.selection = Array.isArray(message.ids) ? message.ids.slice(0, 200) : [];
    } else if (message.type === "send") {
      this.userSend(message.notes);
    } else if (message.type === "end") {
      this.conversation.end();
      this.broadcast({ type: "ended", ended: true });
    } else if (message.type === "restore") {
      this.restoreRound(message.id);
    } else if (message.type === "result") {
      const request = this.requests.get(message.requestId);
      if (!request) return;
      this.requests.delete(message.requestId);
      clearTimeout(request.timer);
      if (message.error) request.reject(new HttpError(502, message.error));
      else request.resolve(message);
    }
  }

  /**
   * Take the real size of text from a tab that has the fonts. The server only estimates text
   * sizes, and an estimate saved to the file or sent to Excalidraw cuts the text off there.
   * This is not an edit: no version changes, nothing is broadcast, and the agent is not told.
   */
  applyMeasured(measured) {
    let changed = false;
    for (const m of Array.isArray(measured) ? measured.slice(0, 5000) : []) {
      const element = this.board.elements.get(m?.id);
      if (!element || element.type !== "text" || element.isDeleted || element.version !== m.version) continue;
      const size = [m.x, m.y, m.width, m.height];
      if (!size.every(Number.isFinite) || m.width <= 0 || m.height <= 0 || m.width > 20000 || m.height > 20000) continue;
      const known = this.board.baseline.get(element.id);
      for (const copy of [element, known?.version === element.version ? known : null]) {
        if (!copy) continue;
        Object.assign(copy, { x: m.x, y: m.y, width: m.width, height: m.height });
        if (typeof m.text === "string" && m.text) copy.text = m.text;
      }
      changed = true;
    }
    if (changed) this.saveSoon();
  }

  restoreRound(id) {
    const round = this.rounds.find((r) => r.id === id);
    if (!round) return;
    // Keep the board as it is now too, so a restore can itself be taken back.
    const before = structuredClone(this.board.list());
    const { changed } = this.board.revertTo(round.elements);
    if (!changed.length) return;
    this.rounds.push({ id: randomId(), at: new Date().toISOString(), elements: before, counts: { restored: 1 } });
    if (this.rounds.length > KEEP_ROUNDS) this.rounds.splice(0, this.rounds.length - KEEP_ROUNDS);
    this.broadcast({ type: "rounds", rounds: this.roundsMeta() });
    // Sent to every tab, the asking one included: the server made these copies.
    this.broadcast({ type: "patch", actor: "server", elements: changed });
    this.saveSoon();
    this.pendingSoon();
  }

  userSend(rawNotes) {
    const notes = (Array.isArray(rawNotes) ? rawNotes : [])
      .map((note) => ({
        text: String(note?.text ?? "").trim().slice(0, 8000),
        targets: this.targetsOf(note?.targets),
        images: (Array.isArray(note?.images) ? note.images : []).filter(attachmentPath).slice(0, 6),
        answers: typeof note?.answers === "string" ? note.answers : undefined,
      }))
      .filter((note) => note.text || note.targets.length || note.images.length);
    const edits = this.pending();
    if (!notes.length && !edits.count) return;
    if (!notes.length) notes.push({ text: "", targets: [] });
    notes[notes.length - 1].edits = edits.count;
    this.touched = Date.now();
    this.conversation.userSend(notes);
    this.broadcast({ type: "ended", ended: false });
  }

  /** Hand the queued messages and the user's canvas edits to the agent. Destructive: call once per delivery. */
  takeFeedback() {
    const board = this.board;
    const map = board.elements;
    const messages = this.conversation.take().map((message) => {
      const about = (message.targets ?? []).map((target) => {
        const element = board.get(target.id);
        return element
          ? `${nameOf(element, map)} at (${Math.round(element.x)}, ${Math.round(element.y)})`
          : `${target.kind}${target.label ? ` "${target.label}"` : ""} (${target.id}), deleted since`;
      });
      const question = message.answers ? this.conversation.messages.find((m) => m.id === message.answers) : null;
      const images = (message.images ?? []).map(attachmentPath).filter(Boolean);
      return {
        text: message.text,
        ...(question ? { answer_to: question.text } : {}),
        ...(about.length ? { about } : {}),
        ...(images.length ? { images } : {}),
      };
    });
    const diff = diffScenes(board.baseline, board.elements);
    board.markSeen();
    this.roundOpen = false;
    this.pendingSoon();
    this.saveSoon();
    const selected = this.selection.map((id) => board.get(id)).filter(Boolean).map((el) => nameOf(el, map));
    return {
      status: "feedback",
      messages,
      canvas_edits: diff.summary,
      ...(selected.length ? { selected } : {}),
      ...(messages.some((m) => m.images) ? { images_note: "images are files on this machine. Read them to see what the user attached." } : {}),
      next_step: POLL_NEXT_STEP,
    };
  }
}
