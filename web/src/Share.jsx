import { useEffect, useRef, useState } from "react";
import { CheckIcon, CloseIcon, CopyIcon } from "./icons.jsx";

const FORMATS = [
  { id: "html", label: "HTML page" },
  { id: "svg", label: "SVG" },
  { id: "png", label: "PNG" },
  { id: "excalidraw", label: "Excalidraw file" },
];

function LinkRow({ url }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="dl-link-row">
      <input readOnly value={url} aria-label="Link" onFocus={(event) => event.target.select()} />
      <button
        type="button"
        className="dl-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } catch {
            // The link stays selectable in the field when the clipboard is refused.
          }
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/**
 * Ways to get the board out: files that stay on this device, and two kinds of link that send
 * the drawing to another service. Each link says where the drawing goes before it is made.
 */
export function ShareDialog({ board, onClose }) {
  const [published, setPublished] = useState(null);
  const [excalidrawUrl, setExcalidrawUrl] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const dialogRef = useRef(null);

  const share = async (kind, extra = {}) => {
    const response = await fetch("/api/share", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ board: board.file, kind, ...extra }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? "That did not work.");
    return result;
  };

  const run = async (name, work) => {
    setBusy(name);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    share("status").then((result) => setPublished(result.published)).catch(() => {});
    dialogRef.current?.focus();
    const onKey = (event) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const download = (format) =>
    run(format, async () => {
      const response = await fetch(`/api/export/${board.key}/${format}`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "The file could not be made.");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${board.name.replace(/\.excalidraw$/, "")}.${format}`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });

  const refresh = async () => setPublished((await share("status")).published);
  const live = published?.live;

  return (
    <div className="dl-dialog-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dl-dialog" role="dialog" aria-modal="true" aria-labelledby="dl-share-title" tabIndex={-1} ref={dialogRef}>
        <header>
          <h2 id="dl-share-title">Share or export</h2>
          <button type="button" className="dl-icon-button" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        <section>
          <h3>Download a file</h3>
          <p>Stays on this device. The HTML page works offline and can be hosted anywhere.</p>
          <div className="dl-dialog-row">
            {FORMATS.map((format) => (
              <button key={format.id} type="button" className="dl-button" disabled={Boolean(busy)} onClick={() => download(format.id)}>
                {busy === format.id ? "Preparing" : format.label}
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3>Link that opens in Excalidraw</h3>
          <p>Uploads an encrypted copy to excalidraw.com. Anyone with the link can open it and edit their own copy. A link cannot be deleted.</p>
          {excalidrawUrl ? <LinkRow url={excalidrawUrl} /> : null}
          <div className="dl-dialog-row">
            <button type="button" className="dl-button" disabled={Boolean(busy)} onClick={() => run("excalidraw", async () => setExcalidrawUrl((await share("excalidraw")).url))}>
              {busy === "excalidraw" ? "Uploading" : excalidrawUrl ? "Create a new link" : "Create link"}
            </button>
          </div>
        </section>

        <section>
          <h3>Public page</h3>
          <p>Puts a view-only page on ht-ml.app, a separate service. Anyone with the link can see it, or anyone with the password if you set one.</p>
          {live ? <LinkRow url={published.url} /> : null}
          {live ? (
            <p className="dl-dialog-note">
              {published.protected ? "Protected by a password. " : "Public. "}
              Publishing again updates this same address.
            </p>
          ) : (
            <input
              className="dl-dialog-input"
              type="text"
              value={password}
              placeholder="Password (optional)"
              aria-label="Password for the page, optional"
              autoComplete="off"
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
          <div className="dl-dialog-row">
            <button
              type="button"
              className="dl-button dl-primary"
              disabled={Boolean(busy)}
              onClick={() =>
                run("page", async () => {
                  await share("page", { password: live ? undefined : password });
                  await refresh();
                })
              }
            >
              {busy === "page" ? "Publishing" : live ? "Update the page" : "Publish page"}
            </button>
            {live ? (
              <button
                type="button"
                className="dl-button"
                disabled={Boolean(busy)}
                onClick={() =>
                  run("unpublish", async () => {
                    await share("unpublish");
                    await refresh();
                  })
                }
              >
                {busy === "unpublish" ? "Taking down" : "Take down"}
              </button>
            ) : null}
          </div>
          {published && !live ? <p className="dl-dialog-note">The earlier page was taken down. Publishing again makes a new page at a new address.</p> : null}
        </section>

        {error ? (
          <p className="dl-dialog-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
