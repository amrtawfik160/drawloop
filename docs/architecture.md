# How drawloop works

This file holds the rules that the code does not explain by itself, and the reason for each one.

## Three parts

| Part | Code | What it holds |
| --- | --- | --- |
| Board server | `src/server/` | The scene, the chat, and the queue of feedback the agent has not taken yet. One Node process on `127.0.0.1:4747`. |
| Browser tab | `web/` | Excalidraw and the chat panel. It talks to the server over one WebSocket. |
| Agent side | `src/tools.js`, `src/mcp.js`, `src/cli.js` | Nothing. Each tool call is one HTTP POST to the server, which the call starts if it is not running. |

The scene is saved to the board's `.excalidraw` file. The chat, the baseline and checkpoints are saved to `~/.drawloop/state/`, so they stay out of the user's repo.

## Many boards

A board is a file, and the server holds one `Session` (`src/server/session.js`) per open file: its scene, chat, tabs, feedback queue, history and timers. `src/server/index.js` only routes to the right session.

- A board's key is the first 16 hex characters of the SHA-1 of its real path. The page lives at `/b/<key>` and its socket is `/ws?board=<key>`.
- An agent route names the board by file path in `board`. The CLI and the MCP server make the path absolute before sending it, because the server runs in another directory. A call with no board goes to the server's default board.
- An agent's calls go to the board it opened last. The MCP process remembers it in memory. A CLI command is a new process each time, so `open` writes a pointer under `~/.drawloop/current/`, keyed by the working directory.
- `rememberBoard` writes the sidecar when a board is first opened. After a restart `/b/<key>` finds its file through that sidecar.
- Nothing crosses sessions: a patch, a message and a poll each belong to one session. The request map for tab work is shared only because its ids are random.

## One scene, two writers

Every Excalidraw element has a `version` and a `versionNonce`. The copy with the higher version wins. On equal versions the lower nonce wins. Excalidraw's own collaboration uses this rule, so the tab merges with Excalidraw's `reconcileElements` and the server applies the same rule in `Board.applyUserPatch`.

An agent write goes this way:

1. `draw` receives the short form. `src/server/skeleton.js` turns it into full elements. Text sizes are estimates, because the server has no fonts. The estimate is meant to be a little wide.
2. `Board.transaction` raises the version of each changed element and gives new elements a z-order `index`.
3. The server sends the changed elements to every tab as a `patch` with `actor: "agent"`.
4. The tab restores them, then reconciles them into the scene. Once its fonts have loaded the restore uses `refreshDimensions`, which measures each text with the real font.
5. The tab sends the measured size of each text back as `measured`. The server writes it onto its own copy and the baseline copy with no version change, so the saved file, exports and share links carry real sizes and the measurement never shows up as a user edit.

A user edit goes this way:

1. Excalidraw calls `onChange`. `BoardSync` collects each element whose version differs from the last one it exchanged with the server.
2. Every 120 ms it sends those elements as a `patch`.
3. The server keeps each copy that wins and relays it to the other tabs. A tab that sent a losing copy gets the stored one back.

Rules that follow from this:

- A tab restores agent patches and passes user patches through untouched. Excalidraw's restore deletes a text element whose text is empty. A label is empty while its author is still typing it, so restoring a user patch in a second tab deleted the label there.
- The tab restores agent elements against the whole scene and keeps only the agent's copies. A label can be measured only with its container in the list. Local elements must keep their identity, because the user may be dragging one.
- Text is measured only after the fonts have really loaded. Excalidraw measures with whatever font the browser has, and a fallback font is narrower than Excalifont, so a box measured early cuts the real text off at its edge. Until `fontsReady` the tab keeps the server's estimate. When the fonts arrive, and again when a later family loads, `remeasure` in `web/src/sync.js` measures every text once more. A timeout must never stand in for loaded fonts: on a slow link that was the cut-off text bug.
- Text that changes width when measured stays anchored by its alignment (`restore` in `web/src/sync.js`): a centered caption stays centered, right-aligned text keeps its right edge.
- Z-order is the fractional `index` string on each element, sorted as plain strings. The server gives new elements indices above the current top, so tabs agree on order with no extra message.
- Deleted elements stay in memory as tombstones with `isDeleted: true`. A tab needs the tombstone to learn about the deletion. Tombstones are left out of the saved file.

## Layout

`draw` with `layout` runs `src/server/layout.js` before the normal draw. It builds an ELK graph from the call: frames are groups, shapes are nodes with the size they will have once drawn, arrows are edges, and an arrow label is an inline edge label so ELK leaves room for it. ELK's positions and routes are written back into the short form as `x`, `y`, `width`, `height` and `route`, and the normal draw takes over.

Rules:

- Only elements in the call without `x` and `y` are laid out. Everything else on the board stays put.
- A laid-out arrow is an Excalidraw elbow arrow with a `fixedPoint` on each shape. Excalidraw reroutes elbow arrows itself when the user drags a shape. When the agent moves a shape, `routeLinear` reroutes with the simpler `elbowRoute`, and arrows whose two ends moved by the same amount only slide.
- An arrow that arrives with a `route` keeps it. Without that exemption the reroute for moved shapes would overwrite ELK's route in the same draw.
- When the agent moves or resizes one shape, `slideElbowEnds` keeps each attached route and moves only its two ends, using the `fixedPoint` each end was attached at. A planned route avoids other shapes, and a fresh simple route would not.
- ELK ends an edge on the shape's border. `pullOut` moves each end 6 px toward the next point of the route, which is away from the shape, so `fixedPoint` lands exactly on a side.
- When an existing group is laid out again and grows, elements below or right of its old bounds shift by the growth, so the group never lands on top of its neighbors.
- ELK 0.9 crashes when `considerModelOrder` is set on a nested group. It is set on the root only, which is enough to keep groups in the order the agent listed them. If ELK still throws, the layout is retried with plain options.

## Icons

An icon is a drawing from an Excalidraw library, made of many elements. `Board.createIcon` adds one invisible rectangle, the anchor, and the drawing's elements as its parts.

- The anchor carries the agent's id and `customData.icon`. Arrows attach to it, layout sizes it, and `look` and `poll` name it as `icon "label" (id)`.
- Each part carries `customData.iconPart` with the anchor's id. `isIconPart` keeps parts out of the edit list, the description, the lint and the chat chips, the same way a bound label is kept out.
- Anchor and parts share one group id, so Excalidraw moves, resizes and deletes them together when the user acts on any of them.
- When the agent moves the anchor, `patchIcon` moves the parts by the same amount. A new label, size or drawing replaces the parts and keeps the anchor.
- `src/server/library.js` reads libraries from `~/.drawloop/libraries`. It reaches the network only in `loadIndex` and `installLibrary`.
- `src/server/catalog.js` is the curated list behind `library top`. A library is listed only after its file was downloaded and its item names read: `examples` must be real item names, and a library whose items are unnamed stays out, because an agent cannot choose "item 7".

A chart (`src/server/chart.js`) is built the same way: an anchor that keeps the data in `customData.chart`, and bars, lines and labels as parts. Passing the anchor's id with new data replaces the parts. Charts are shapes, not images, so the user can restyle them and they export like the rest of the drawing.

A group of three or more elements that the user adds, such as a library item dragged from the panel, is reported to the agent as one line.

## The baseline

The server keeps a second copy of the scene called the baseline: the scene as the agent last knew it.

- An agent write changes the scene and the baseline. `Board.commit` copies only the fields the agent changed, so a user's unsent move of the same element survives.
- A user edit changes only the scene.
- `diffScenes(baseline, scene)` is therefore the list of things the user did. `poll` returns it as `canvas_edits`, then sets the baseline to the scene.

`src/server/diff.js` writes each edit as a sentence, because the agent acts on the sentence. It folds a label into its shape, groups elements that moved together, leaves out arrows that only followed a moved shape, and says what a hand-drawn mark sits on.

## The feedback queue

1. The user presses Send. The tab sends the notes over the WebSocket. Each note has text and the ids of the elements it points at.
2. `Conversation.userSend` stores the notes in the chat and in `outbox`, and wakes a waiting poll.
3. `poll` takes the outbox together with `canvas_edits` and returns both.
4. The agent's `reply`, or `poll` with `reply`, adds its message to the chat.

Rules:

- Only Send wakes the agent. A canvas edit alone changes a counter in the chat and nothing else, so the agent never reacts to a half-finished drag.
- Taking the outbox is destructive. The poll route takes it only when the HTTP response can still be written. A poll whose client went away leaves the feedback for the next poll.
- Presence comes from the queue. A waiting poll means `listening`. Feedback taken and not answered means `working`. Otherwise `away`. The CLI polls in 100 second requests, so `listening` holds for 5 seconds after a request ends to cover the gap.
- Each user message carries a receipt that the tab shows: `sent`, then `seen` when a poll takes it, then `done` when the agent replies.

## What the user controls

Three more things follow the rule that only a deliberate act by the user reaches the agent.

- Issues. `lintIssues` runs after every change and the result is broadcast to tabs. The agent sees warnings only in the result of its own `draw` and in `look`. An issue reaches it as feedback only when the user picks it in the Issues tab, which adds an ordinary note.
- History. `beginRound` copies the board before the first agent write of a round. A round ends when the agent takes feedback, or after a minute without agent writes. Restoring goes through `Board.revertTo`, which leaves the baseline alone, so the restore shows up in `canvas_edits`. The board from just before a restore is kept as a round too.
- Ending. `end` from a tab sets `Conversation.ended`. A waiting poll returns `status: "ended"` and so does every later poll, until the user sends a message.

Images a user attaches are stored under `~/.drawloop/attachments`, named by a hash of their bytes. The upload route requires an `Origin` header, checks the first bytes for PNG, JPEG or WebP and ignores the declared type. A note may name only ids that match that pattern and exist. The agent receives absolute file paths.

## Getting a board out

`src/server/share.js` holds the three ways out. Each one states where the drawing goes, because two of them send it to another service.

- A standalone page. The tab renders the scene to SVG with fonts embedded (`exportSvg` in `web/src/sync.js`) and `buildHtmlPage` wraps it with a small pan and zoom script. Excalidraw draws an HTML card as an empty box, so each card's page is laid over the drawing in a sandboxed frame at the card's position. The file loads nothing from the network.
- `tidySvg` rounds geometry attributes to two decimals. Excalidraw writes 14 or more. The public host scans pages, read those digit runs as card numbers and refused the page with `Scan failed: payment_card`. Text and embedded fonts are left alone.
- An Excalidraw link. `encryptScene` compresses and encrypts the scene with a fresh AES-GCM key in Excalidraw's own format, uploads it to `json.excalidraw.com`, and puts the key in the link's fragment, which a browser never sends to a server. A test decrypts a payload to hold the format.
- A public page on ht-ml.app. The host returns an update key once. It is kept in the board's sidecar, which is written readable by its owner only, so publishing again updates the same address. The host has no delete: `unpublishPage` replaces the page with a notice behind a discarded password, and the next publish makes a new page.

## Work only a tab can do

Rendering a PNG and converting Mermaid both need Excalidraw, which needs a browser. For `look` with `image` and for `mermaid`, the server sends a request with a `requestId` to the most recently opened tab and waits for a `result` message. With no tab open the call fails with a `next_step` telling the agent to have the user open the board. `look` as text needs no tab.

## HTML cards

An HTML card is an Excalidraw `iframe` element with `customData.generationData = { status: "done", html }`. Excalidraw renders that HTML in a frame with `sandbox="allow-scripts ..."` and no `allow-same-origin`, so the page runs with no access to the board or its origin. A card moves, resizes, syncs and saves like any other element. PNG export draws it as a placeholder box.

## Where the time goes

Drawing is Excalidraw's work. In a profile of pan, zoom, drag and typing on a board of 311 elements, drawloop's own code is under 4% of the main thread. Excalidraw keeps one canvas per element, sized for the current zoom and the screen's pixel density. It draws every visible one on each frame and rebuilds them when the zoom changes. So a board costs by its pixels, and a retina screen at 100% zoom is the expensive case.

- `web/patch-excalidraw.js` changes one piece of Excalidraw when the web app is built. For an arrow with a label, Excalidraw made a second, square canvas as wide as the arrow is long: 127 MB for one arrow of 2700 px on a retina screen. With the patch an unrotated arrow cuts the label gap into its own canvas. On that board, with the CPU slowed four times, 40 zoom steps went from 111 s to 23 s and the canvases held at 100% zoom from 197 MB to 40 MB. A rotated labelled arrow keeps Excalidraw's path. A labelled arrow now sits where an unlabelled one does, which moves its edges by under a pixel.
- The installed icon libraries are megabytes of shapes. The page starts with the Library items the user added by hand, and fetches the installed ones when the Library panel is first opened.
- `src/server/compress.js` gzips the web app's scripts and large JSON. Files under `assets/` carry a hash of their content in the name, so the browser keeps them for good.
- A tab sends its next patch only after the last one has left the socket (`flush` in `web/src/sync.js`). A drag of 300 elements is 220 kB every 120 ms, and a slow link would otherwise queue every step.

## Who may speak as the user

A user message reaches the agent as an instruction, so the path that creates one is guarded.

- The server listens on loopback. A request for a hostname outside `localhost`, `127.0.0.1` and `DRAWLOOP_ALLOWED_HOSTS` gets 403. This stops DNS rebinding.
- A request with an `Origin` header from another site gets 403.
- User messages arrive only over the WebSocket, and the WebSocket requires an `Origin` header that passes the same check. The HTTP routes are for the agent and cannot create a user message.
