# Credits

drawloop is new code. Its design comes from two MIT-licensed projects, and it runs on a third.

- [lavish-axi](https://github.com/kunchenguid/lavish-axi) by Kun Chen. Publishing a page to ht-ml.app follows the request format its `share` command documents. The chat panel beside the work, notes attached to the thing they are about, the long poll that hands feedback to the agent, agent presence, delivery receipts, and the rule that only a deliberate send reaches the agent.
- [mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw) by yctimlin. A live Excalidraw canvas an agent edits element by element over MCP and a CLI, arrows bound by element id, a text description of the scene, and Mermaid conversion in the browser tab. The font preload in `web/src/sync.js` and the Excalidraw share-link format in `src/server/share.js` follow its approach.
- [Excalidraw](https://github.com/excalidraw/excalidraw). The canvas itself, including the `iframe` element that HTML cards use.
