import { useEffect, useState } from "react";
import { clock, plural, withoutIds } from "./text.js";

/**
 * Layout problems the board found by itself. Nothing here reaches the agent until the user
 * picks issues and asks for a fix, which becomes an ordinary note.
 */
export function Issues({ issues, onShow, onHover, onQueue }) {
  const [picked, setPicked] = useState(() => new Set());

  // Drop picks whose issue is gone.
  useEffect(() => {
    const live = new Set(issues.map((issue) => issue.text));
    setPicked((current) => {
      const next = new Set([...current].filter((text) => live.has(text)));
      return next.size === current.size ? current : next;
    });
  }, [issues]);

  if (!issues.length) {
    return (
      <div className="dl-panel dl-panel-empty">
        <strong>No layout issues</strong>
        <p>The board checks every change for labels that do not fit, shapes that overlap and arrows that cross a shape.</p>
      </div>
    );
  }

  const toggle = (text) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(text)) next.delete(text);
      else next.add(text);
      return next;
    });
  const chosen = issues.filter((issue) => picked.has(issue.text));
  const allPicked = chosen.length === issues.length;

  const queue = () => {
    const ids = [...new Set(chosen.flatMap((issue) => issue.ids))];
    onQueue({
      text: `Fix ${chosen.length === 1 ? "this layout issue" : "these layout issues"}:\n${chosen.map((issue) => `- ${withoutIds(issue.text)}`).join("\n")}`,
      targets: ids.map((id) => ({ id, type: "rectangle", kind: "element", label: "" })).slice(0, 12),
    });
    setPicked(new Set());
  };

  return (
    <div className="dl-panel">
      <p className="dl-panel-lead">Found by the board. Pick what the agent should fix.</p>
      <ul className="dl-issue-list">
        {issues.map((issue) => (
          <li key={issue.text} onMouseEnter={() => onHover(issue.ids)} onMouseLeave={() => onHover(null)}>
            <label>
              <input type="checkbox" checked={picked.has(issue.text)} onChange={() => toggle(issue.text)} />
              <span>{withoutIds(issue.text)}</span>
            </label>
            <button type="button" className="dl-link" onClick={() => onShow(issue.ids)}>
              Show
            </button>
          </li>
        ))}
      </ul>
      <div className="dl-panel-actions">
        <button type="button" className="dl-button" onClick={() => setPicked(allPicked ? new Set() : new Set(issues.map((issue) => issue.text)))}>
          {allPicked ? "Clear" : "Select all"}
        </button>
        <button type="button" className="dl-button dl-primary" disabled={!chosen.length} onClick={queue}>
          {chosen.length ? `Add ${plural(chosen.length, "fix")} as a note` : "Add as a note"}
        </button>
      </div>
    </div>
  );
}

function roundText(counts = {}) {
  if (counts.restored) return "Before you restored an earlier version";
  const parts = [];
  if (counts.drew) parts.push(`drew ${counts.drew}`);
  if (counts.changed) parts.push(`changed ${counts.changed}`);
  if (counts.erased) parts.push(`erased ${counts.erased}`);
  return `Before the agent ${parts.join(", ") || "changed the board"}`;
}

/** The board as it was before each burst of agent work, newest first. */
export function History({ rounds, onRestore }) {
  const [armed, setArmed] = useState(null);

  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(null), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  if (!rounds.length) {
    return (
      <div className="dl-panel dl-panel-empty">
        <strong>No history yet</strong>
        <p>Each time the agent works on the board, the version from just before is kept here so you can go back to it.</p>
      </div>
    );
  }

  return (
    <div className="dl-panel">
      <p className="dl-panel-lead">Going back shows up as board edits, so the agent learns what you undid.</p>
      <ul className="dl-round-list">
        {[...rounds].reverse().map((round) => (
          <li key={round.id}>
            <div>
              <strong>{roundText(round.counts)}</strong>
              <span>
                {clock(round.at)}, {plural(round.elements, "element")}
              </span>
            </div>
            <button
              type="button"
              className={`dl-button${armed === round.id ? " dl-primary" : ""}`}
              onClick={() => {
                if (armed !== round.id) return setArmed(round.id);
                setArmed(null);
                return onRestore(round.id);
              }}
            >
              {armed === round.id ? "Confirm" : "Restore"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
