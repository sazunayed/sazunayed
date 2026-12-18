// Makes the generated profile cards render their final state immediately.
//
// render.mjs gives every element an entrance animation that loops forever
// (animation-iteration-count: infinite) and fades elements to opacity 0 near
// the end of each cycle. On a README that reads as constant flicker and a slow
// build-up on every load. This script removes the keyframes and the animation
// block, then pins the resting (visible) state, so the card paints once.
//
// Runs after render.mjs and optimize.mjs. Safe to run repeatedly.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cardsDir = join(here, 'cards');
const MARK = '/*static-cards*/';

// Remove the block that starts at `start` (a CSS at-rule with braces) and
// return the CSS with it cut out. Brace depth handles nested keyframe blocks.
function cutBlock(css, start) {
  const open = css.indexOf('{', start);
  if (open === -1) return css.slice(0, start);
  let depth = 0;
  for (let j = open; j < css.length; j++) {
    if (css[j] === '{') depth++;
    else if (css[j] === '}') {
      depth--;
      if (depth === 0) return css.slice(0, start) + css.slice(j + 1);
    }
  }
  return css.slice(0, start);
}

function staticify(svg) {
  let css = svg;

  // 1. Drop every @keyframes block.
  let i;
  while ((i = css.indexOf('@keyframes ')) !== -1) css = cutBlock(css, i);

  // 2. Drop the reduced-motion-gated animation block that applies them.
  const media = css.match(/@media \(prefers-reduced-motion:\s*no-preference\)\s*\{/);
  if (media) css = cutBlock(css, media.index);

  // 3. Pin the resting state. Only these classes ever set opacity to 0 at
  //    rest, and their keyframes end at the identity transform, so removing
  //    the animation leaves the correct transform by default. .sweep stays
  //    hidden (its base rule already sets opacity 0).
  if (!css.includes(MARK)) {
    const rule = `${MARK}.pop,.q,.drop,.flip,.fade,.grow{opacity:1}`;
    css = css.replace('</style>', `${rule}</style>`);
  }

  return css;
}

const files = (await readdir(cardsDir)).filter((f) => f.endsWith('.svg'));
let changed = 0;
for (const f of files) {
  const path = join(cardsDir, f);
  const before = await readFile(path, 'utf8');
  const after = staticify(before);
  if (after !== before) {
    await writeFile(path, after);
    changed++;
  }
}
console.log(`static: ${changed}/${files.length} cards updated (no looping animation)`);
