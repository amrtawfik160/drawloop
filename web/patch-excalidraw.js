// A build-time fix for Excalidraw 0.18's element cache.
//
// Excalidraw keeps one canvas per element. For an arrow with a label it also builds a second,
// square canvas as wide as the arrow is long, so the label gap survives a rotation. A labelled
// arrow 2700 px long is then a 5600 x 5600 canvas on a retina screen: 127 MB, rebuilt on every
// zoom step and drawn on every frame. Every other element gets an unused blank canvas too.
//
// Arrows are almost never rotated, since their points carry the direction. With this patch an
// unrotated arrow cuts the label gap into its own canvas and has no second one, and other
// elements have none either. A rotated labelled arrow keeps Excalidraw's code path.
const ID = "[\\w$]+";
const PATTERN = new RegExp(
  `(?<label>${ID})=document\\.createElement\\("canvas"\\),(?<ctx>${ID})=\\k<label>\\.getContext\\("2d"\\);` +
    `if\\((?<guard>${ID}\\((?<el>${ID})\\)&&${ID})\\)\\{` +
    `(?<bounds>let\\[[^\\]]+\\]=${ID}\\(\\k<el>,${ID}\\),${ID}=Math\\.max\\([^;]+\\);)` +
    `(?<square>\\k<label>\\.width=[^,]+,\\k<label>\\.height=[^,]+,` +
    `\\k<ctx>\\.translate\\(\\k<label>\\.width/2,\\k<label>\\.height/2\\),` +
    `\\k<ctx>\\.rotate\\(\\k<el>\\.angle\\),` +
    `\\k<ctx>\\.drawImage\\((?<canvas>${ID}),[^;]+\\));`,
);

/** The patched source of the Excalidraw chunk that holds the element cache. Throws when it no longer fits. */
export function patchElementCache(code) {
  const match = PATTERN.exec(code);
  if (!match) {
    throw new Error("drawloop: the Excalidraw element cache patch no longer matches. Read web/patch-excalidraw.js and update it for this Excalidraw version.");
  }
  const { label, ctx, guard, bounds, square, canvas } = match.groups;
  const patched =
    `${label}=${canvas},${ctx}=${canvas}.getContext("2d");` +
    `if(${guard}){${bounds}` +
    `if(${match.groups.el}.angle){${label}=document.createElement("canvas"),${ctx}=${label}.getContext("2d");${square}}` +
    `else{${ctx}.setTransform(1,0,0,1,0,0),${ctx}.translate(${label}.width/2,${label}.height/2)}`;
  return code.slice(0, match.index) + patched + code.slice(match.index + match[0].length);
}

/** Vite plugin: applies the patch to Excalidraw's production build. */
export function excalidrawPatch() {
  let applied = false;
  return {
    name: "drawloop-excalidraw-patch",
    apply: "build",
    transform(code, id) {
      if (!id.includes("@excalidraw/excalidraw/dist/prod/") || !code.includes("boundTextCanvas:")) return null;
      applied = true;
      return { code: patchElementCache(code), map: null };
    },
    buildEnd() {
      if (!applied) throw new Error("drawloop: the Excalidraw element cache was not found in the build, so it was not patched. See web/patch-excalidraw.js.");
    },
  };
}
