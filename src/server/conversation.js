import { randomId } from "./skeleton.js";

const KEEP_MESSAGES = 300;
const LISTEN_GRACE_MS = 5000;

/**
 * The chat between one user and one agent, and the queue between them.
 * A user message waits in `outbox` until an agent poll takes it.
 */
export class Conversation {
  constructor({ messages = [], onChange = () => {} } = {}) {
    this.messages = messages;
    this.outbox = messages.filter((m) => m.role === "user" && m.status === "sent").map((m) => m.id);
    this.waiters = new Set();
    this.lastListenedAt = 0;
    this.working = false;
    this.ended = false;
    this.onChange = onChange;
  }

  get presence() {
    if (this.waiters.size || Date.now() - this.lastListenedAt < LISTEN_GRACE_MS) return "listening";
    return this.working ? "working" : "away";
  }

  push(message) {
    const entry = { id: randomId(), at: new Date().toISOString(), ...message };
    this.messages.push(entry);
    if (this.messages.length > KEEP_MESSAGES) this.messages.splice(0, this.messages.length - KEEP_MESSAGES);
    this.onChange({ message: entry });
    return entry;
  }

  update(message, patch) {
    Object.assign(message, patch);
    this.onChange({ message });
  }

  /** Queue what the user sent and wake a waiting poll. */
  userSend(notes) {
    const entries = [];
    this.ended = false;
    for (const note of notes) {
      const entry = this.push({
        role: "user",
        text: String(note.text ?? "").trim(),
        targets: note.targets ?? [],
        ...(note.images?.length ? { images: note.images } : {}),
        ...(note.edits ? { edits: note.edits } : {}),
        ...(note.answers ? { answers: note.answers } : {}),
        status: "sent",
      });
      // An answer to a question the agent asked closes that question.
      const question = note.answers ? this.messages.find((m) => m.id === note.answers && m.options) : null;
      if (question) this.update(question, { answered: entry.text });
      this.outbox.push(entry.id);
      entries.push(entry);
    }
    for (const waiter of [...this.waiters]) waiter.wake();
    return entries;
  }

  hasFeedback() {
    return this.outbox.length > 0;
  }

  /** Hand the queued messages to the agent. Call only when the response will reach it. */
  take() {
    const taken = this.outbox.map((id) => this.messages.find((m) => m.id === id)).filter(Boolean);
    this.outbox = [];
    // The agent has the feedback now, so it is working, not listening.
    if (taken.length) this.lastListenedAt = 0;
    for (const message of taken) this.update(message, { status: "seen" });
    this.working = taken.length > 0;
    this.onChange({ presence: true });
    return taken;
  }

  /** Wait until the user sends something. Resolves true on feedback, false on timeout or cancel. */
  wait(timeoutMs, onCancel) {
    if (this.hasFeedback() || this.ended) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = { wake: () => finish(true), cancel: () => finish(false) };
      const finish = (value) => {
        if (!this.waiters.delete(waiter)) return;
        clearTimeout(timer);
        this.lastListenedAt = Date.now();
        setTimeout(() => this.onChange({ presence: true }), LISTEN_GRACE_MS + 50).unref?.();
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      onCancel(() => finish(false));
      this.waiters.add(waiter);
      this.working = false;
      this.onChange({ presence: true });
    });
  }

  cancelWaiters() {
    for (const waiter of [...this.waiters]) waiter.cancel();
  }

  /** The user is done with the board for now. A waiting poll returns, and the agent stops polling. */
  end() {
    if (this.ended) return;
    this.ended = true;
    this.working = false;
    this.push({ role: "system", text: "You ended the session. Send a message to start again." });
    for (const waiter of [...this.waiters]) waiter.wake();
    this.onChange({ presence: true });
  }

  agentReply(text, targets = [], options = []) {
    const entry = this.push({ role: "agent", text: String(text), targets, ...(options.length ? { options } : {}) });
    for (const message of this.messages) {
      if (message.role === "user" && message.status === "seen") this.update(message, { status: "done" });
    }
    this.working = false;
    this.onChange({ presence: true });
    return entry;
  }

  /** One line in the chat for what the agent just did on the canvas. Close writes merge into one line. */
  activity(counts, ids) {
    const last = this.messages[this.messages.length - 1];
    if (last?.role === "activity" && Date.now() - Date.parse(last.at) < 4000) {
      const merged = { ...last.counts };
      for (const [key, value] of Object.entries(counts)) merged[key] = (merged[key] ?? 0) + value;
      this.update(last, { counts: merged, ids: [...new Set([...last.ids, ...ids])].slice(-200), at: new Date().toISOString() });
      return last;
    }
    return this.push({ role: "activity", counts, ids: ids.slice(-200) });
  }
}
