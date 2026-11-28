# AGENTS.md

For agents changing this repo. To use drawloop as a tool, run `drawloop guide`.

## Who owns what

- `src/guide.js` owns everything an agent is told about using drawloop. The skill, the README and MCP instructions point at it. Change guidance there.
- `src/server/session.js` owns everything that belongs to one board. `src/server/index.js` only finds the session and calls it. State added to the server goes on the session unless every board shares it.
- `src/tools.js` owns the agent operations. The CLI and the MCP server both read this one table, so a new operation is one entry there plus a route in `src/server/index.js`.
- [docs/architecture.md](docs/architecture.md) owns the sync rules and the reasons behind them. Read it before touching `src/server/board.js`, `src/server/diff.js` or `web/src/sync.js`.
- `web/patch-excalidraw.js` owns the one change made to Excalidraw's code, applied by `npm run build`. A test fails when an Excalidraw upgrade no longer fits it.
- `README.md` owns what users are promised.

## Commands

```sh
npm test         # node:test, no browser needed
npm run build    # bundle the web app into dist/web
npm start        # run the board server on port 4747
```

Tests that start the server set `DRAWLOOP_HOME` to a temp folder and listen on port 0.

## Release

1. Set the same version in `package.json` and `.claude-plugin/plugin.json`. A test fails when they differ.
2. `npm publish`. It runs the tests and builds the web app into the package.
3. Tag the commit `v<version>`, push the tag and create a GitHub release from it.

The plugin and the skill both run `npx -y drawloop`, so a change reaches their users only once it is on npm.

## Rules

- Plain ESM JavaScript, Node 20 or newer. No TypeScript, no build step for the server.
- Write a failing test first for a bug in the board, the diff or the server.
- An agent write goes through `Board.transaction`, which records it in the baseline. A write that skips it comes back to the agent as a user edit.
- The words in `poll` output are an interface. Keep `nameOf` in `src/server/diff.js` as the one way an element is named.
- User messages enter only through the WebSocket, which requires the page's own Origin. Keep HTTP routes for the agent.
- Verify a change to `web/` in a real browser with two tabs open: draw in one, watch the other.
- Text is measured only in a tab, with loaded fonts. Server sizes are estimates. Test a change to text or fonts with the font requests delayed by several seconds, then count texts whose content is wider than their box.
- Test layout and lint changes on a diagram of 50 or more elements with nested frames. Small diagrams hide the failures.
- Measure a change to rendering or page load with device pixel ratio 2 and the CPU slowed 4 times, at 100% zoom, on a board with labelled arrows over 2000 px long. A fast machine at fit-to-screen zoom hides the cost. [docs/architecture.md](docs/architecture.md) has the numbers to beat.
- `window.drawloop.api` on the board page is the Excalidraw API, for browser scripts.
