// Copies Excalidraw's fonts next to the built web app so the board works offline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const to = path.join(root, "dist/web/fonts");
fs.cpSync(from, to, { recursive: true });
console.log(`fonts copied to ${path.relative(root, to)}`);
