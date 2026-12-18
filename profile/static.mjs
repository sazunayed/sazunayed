// Post-processes the generated profile cards.
//
// render.mjs gives every element an entrance animation that repeats forever
// (infinite), and fades elements back to opacity 0 each cycle. That reads as
// flicker on the README. This script replaces it with a single entrance that
// plays once and then holds the final design. Users who ask for reduced motion
// get the final design with no animation.
//
// It also adds a content hash to each card URL in README.md, so a changed card
// gets a new URL and browsers and GitHub's image proxy never show a stale copy.
//
// Runs after render.mjs and optimize.mjs. Safe to run repeatedly.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cardsDir = join(here, 'cards');
const readmePath = join(here, '..', 'README.md');
const MARK = '/*static-cards*/';

const ENTRANCE = `${MARK}
@media (prefers-reduced-motion:no-preference){
.q,.pop,.lit,.drop,.flip,.fade,.grow{animation-duration:.7s;animation-iteration-count:1;animation-fill-mode:both;animation-delay:var(--d,0s);animation-timing-function:cubic-bezier(.2,.8,.2,1)}
.pop,.q{animation-name:pop}.lit{animation-name:lit}.drop{animation-name:drop}.flip{animation-name:flip}.fade{animation-name:fade}
.grow{animation-name:grow;transform-origin:50% 0}
@keyframes pop{0%{opacity:0;transform:scale(.2)}100%{opacity:1;transform:scale(1)}}
@keyframes lit{0%{fill:var(--f)}100%{fill:var(--t)}}
@keyframes drop{0%{opacity:0;transform:translateY(-46px)}100%{opacity:1;transform:translateY(0)}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}100%{opacity:1;transform:scaleX(1)}}
@keyframes fade{0%{opacity:0;transform:translateX(-14px)}100%{opacity:1;transform:translateX(0)}}
@keyframes grow{0%{opacity:1;transform:scaleY(0)}100%{opacity:1;transform:scaleY(1)}}
}
`;

// Remove the CSS block that starts at `start`. Brace depth handles nested
// keyframe blocks.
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

function rebuild(svg) {
  let css = svg;

  // Remove anything a previous run or render left behind: our own block, the
  // original keyframes, and the original reduced-motion animation block.
  let i;
  while ((i = css.indexOf(MARK)) !== -1) {
    css = css.slice(0, i) + css.slice(i + MARK.length);
    css = cutBlock(css, i);
  }
  while ((i = css.indexOf('@keyframes ')) !== -1) css = cutBlock(css, i);
  const media = css.match(/@media \(prefers-reduced-motion:\s*no-preference\)\s*\{/);
  if (media) css = cutBlock(css, media.index);

  // Keep the sweep highlight hidden, then add the single entrance block.
  css = css.replace(/\.sweep\{opacity:0\}/g, '').replace(/\n+/g, '\n');
  return css.replace('</style>', `${ENTRANCE}.sweep{opacity:0}</style>`);
}

const files = (await readdir(cardsDir)).filter((f) => f.endsWith('.svg'));
let changed = 0;
for (const f of files) {
  const path = join(cardsDir, f);
  const before = await readFile(path, 'utf8');
  const after = rebuild(before);
  if (after !== before) {
    await writeFile(path, after);
    changed++;
  }
}

// Cache-bust the README image URLs with a short hash of each card's content.
const hashOf = async (name) =>
  createHash('sha1').update(await readFile(join(cardsDir, name))).digest('hex').slice(0, 10);

const readme = await readFile(readmePath, 'utf8');
const names = [...new Set([...readme.matchAll(/profile\/cards\/([a-z0-9-]+\.svg)/g)].map((m) => m[1]))];
const hashes = new Map(await Promise.all(names.map(async (n) => [n, await hashOf(n)])));
const next = readme.replace(/profile\/cards\/([a-z0-9-]+\.svg)(\?v=[0-9a-f]+)?/g, (_, n) =>
  hashes.has(n) ? `profile/cards/${n}?v=${hashes.get(n)}` : `profile/cards/${n}`
);
if (next !== readme) await writeFile(readmePath, next);

console.log(`static: ${changed}/${files.length} cards updated, ${names.length} README image URLs versioned`);
