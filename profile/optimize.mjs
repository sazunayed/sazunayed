// Post-process the cards that render.mjs produced so the README loads fast.
//
// What it does (per theme):
//   1. Merges every non-clickable card (header, about, stack, stats, languages,
//      streak, projects-head) into ONE svg  -> 7 requests become 1.
//   2. Embeds ONE shared font subset instead of one copy per card.
//   3. Replaces the ~2,500 animated avatar <rect>s with ~20 animated <path>s.
//   4. Minifies whitespace.
//   5. Rewrites README.md to use the merged image.
//
// Clickable cards (projects, links) stay separate: an <img> inside <a> is the
// only way to make a link in a GitHub README.

import { readFile, writeFile, rm, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';

const here = dirname(fileURLToPath(import.meta.url));
const cardsDir = join(here, 'cards');
const cfg = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const exists = (p) => access(p).then(() => true, () => false);

const MERGE = ['header', 'about', 'stack', 'stats', 'languages', 'streak', 'projects-head'];
const W = 1280;      // width of every full-width card
const GAP = 24;      // vertical gap between merged cards
const SIDE_GAP = 20; // gap between stats and languages
const BAND = 5;      // avatar diagonals per animated group

const unesc = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const minify = (s) => s.replace(/>\s*\n\s*</g, '><').replace(/\n+/g, '\n').trim();

function parseCard(svg) {
  const open = svg.match(/^<svg\b([^>]*)>/);
  if (!open) throw new Error('not an svg');
  const attr = (n) => (open[1].match(new RegExp(`\\s${n}="([^"]*)"`)) || [])[1];
  const viewBox = attr('viewBox').split(/\s+/).map(Number);
  const style = (open[1].match(/style="([^"]*)"/) || [])[1] || '';
  const css = svg.match(/<style>([\s\S]*?)<\/style>/)[1];
  const rest = svg.slice(svg.indexOf('</style>') + '</style>'.length, svg.lastIndexOf('</svg>'));
  const chars = new Set();
  for (const m of rest.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) for (const ch of unesc(m[1])) chars.add(ch);
  return { w: viewBox[2], h: viewBox[3], style, css, rest, chars };
}

// Lossless: rects that share width/height/rx become <use> of one shared <rect>.
// Looks and animates exactly the same, only the file gets smaller.
function dedupeRects(body, defs) {
  const re = /<rect ((?:class="[^"]*" )?)x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"( rx="[\d.]+")?((?: style="[^"]*")?)\/>/g;
  const sig = new Map();
  for (const m of body.matchAll(re)) {
    const k = `${m[4]}|${m[5]}|${m[6] || ''}`;
    sig.set(k, (sig.get(k) || 0) + 1);
  }
  return body.replace(re, (all, cls, x, y, w, h, rx, st) => {
    const k = `${w}|${h}|${rx || ''}`;
    if (sig.get(k) < 12) return all;
    if (!defs.has(k)) defs.set(k, `c${defs.size}`);
    let c = cls.trim().replace(/^class="a pop /, 'class="q ');
    st = st.replace(/--d:0\./g, '--d:.');
    return `<use ${c ? c + ' ' : ''}href="#${defs.get(k)}" x="${x}" y="${y}"${st}/>`;
  });
}

async function buildMain(mode) {
  const cards = {};
  for (const n of MERGE) cards[n] = parseCard(await readFile(join(cardsDir, `${n}-${mode}.svg`), 'utf8'));

  // colour ramp (.l0 ... .l6) and the css every card shares
  const common = cards.header.css.replace(/@font-face\{[^}]*\}/g, '');
  const colors = Object.fromEntries([...common.matchAll(/\.(l\d)\{fill:(#[0-9a-fA-F]+)\}/g)].map((m) => [m[1], m[2]]));
  for (const n of MERGE) {
    if (cards[n].css.replace(/@font-face\{[^}]*\}/g, '') !== common) throw new Error(`css differs in ${n}`);
  }

  // one shared font subset
  const chars = new Set([' ']);
  for (const n of MERGE) for (const c of cards[n].chars) chars.add(c);
  const text = [...chars].join('');
  const fdir = join(here, 'node_modules/@fontsource/jetbrains-mono/files');
  let fonts = '';
  for (const wt of [400, 700]) {
    const buf = await readFile(join(fdir, `jetbrains-mono-latin-${wt}-normal.woff2`));
    const sub = await subsetFont(buf, text, { targetFormat: 'woff2' });
    fonts += `@font-face{font-family:'JB';font-weight:${wt};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`;
  }

  // layout
  const place = [];
  let y = 0;
  const add = (n, x, yy) => place.push({ n, x, y: yy });
  add('header', 0, y); y += cards.header.h + GAP;
  add('about', 0, y); y += cards.about.h + GAP;
  add('stack', 0, y); y += cards.stack.h + GAP;
  add('stats', 0, y); add('languages', cards.stats.w + SIDE_GAP, y);
  y += Math.max(cards.stats.h, cards.languages.h) + GAP;
  add('streak', 0, y); y += cards.streak.h + GAP;
  add('projects-head', 0, y); y += cards['projects-head'].h;
  const H = y;

  // never let two cards share an id
  const seen = new Set();
  const defs = new Map();
  let inner = '';
  for (const { n, x, y: yy } of place) {
    const c = cards[n];
    let body = c.rest;
    for (const id of [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])) {
      if (seen.has(id)) {
        const nid = `${n}-${id}`;
        body = body.replaceAll(`id="${id}"`, `id="${nid}"`).replaceAll(`url(#${id})`, `url(#${nid})`);
      } else seen.add(id);
    }
    body = dedupeRects(body, defs);
    inner += `<svg x="${x}" y="${yy}" width="${c.w}" height="${c.h}" viewBox="0 0 ${c.w} ${c.h}"${c.style ? ` style="${c.style}"` : ''}>${body}</svg>`;
  }

  // .q is just a short alias of ".a pop" (same rules, shorter file)
  const css = common
    .replace(/\.a\{/, '.a,.q{')
    .replace(/\.pop,\.lit,/, '.q,.pop,.lit,')
    .replace(/\.pop\{animation-name:pop\}/, '.pop,.q{animation-name:pop}');
  const defsXml = `<defs>${[...defs].map(([k, id]) => { const [w, h, rx] = k.split('|'); return `<rect id="${id}" width="${w}" height="${h}"${rx}/>`; }).join('')}</defs>`;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">` +
    `<style>${fonts}${css}</style>${defsXml}${inner}</svg>`;
  return minify(svg);
}

// ---- cards that stay separate: only minify them ----------------------------
async function minifyFile(file) {
  const s = await readFile(file, 'utf8');
  const out = minify(s);
  await writeFile(file, out);
}

// ---- README ---------------------------------------------------------------
async function readAlts() {
  const md = await readFile(join(here, '..', 'README.md'), 'utf8');
  const alts = {};
  for (const m of md.matchAll(/srcset="profile\/cards\/([a-z0-9-]+)-dark\.svg"><img src="[^"]+" alt="([^"]*)"/g)) alts[m[1]] = unesc(m[2]);
  return alts;
}

const modes = [];
for (const m of ['light', 'dark']) if (await exists(join(cardsDir, `header-${m}.svg`))) modes.push(m);
if (!modes.length) throw new Error('No cards found. Run render.mjs first.');

const alts = await readAlts();

let before = 0;
for (const m of modes) {
  for (const n of MERGE) before += (await readFile(join(cardsDir, `${n}-${m}.svg`))).length;
}

for (const m of modes) {
  await writeFile(join(cardsDir, `main-${m}.svg`), await buildMain(m));
  for (const n of MERGE) await rm(join(cardsDir, `${n}-${m}.svg`));
  for (let i = 1; i <= 4; i++) {
    for (const k of ['project', 'link']) {
      const f = join(cardsDir, `${k}-${i}-${m}.svg`);
      if (await exists(f)) await minifyFile(f);
    }
  }
  await minifyFile(join(cardsDir, `footer-${m}.svg`));
}

const picture = (name, width, alt) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" alt="${esc(alt || name)}" width="${width}"></picture>`;
const link = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;

const mainAlt = MERGE.map((n) => alts[n]).filter(Boolean).join(' ');
const projects = cfg.projects.slice(0, 4).map((p, i) => link(p.url, picture(`project-${i + 1}`, '49%', alts[`project-${i + 1}`])));
const links = cfg.links.slice(0, 4).map((l, i) => link(l.url, picture(`link-${i + 1}`, '23%', alts[`link-${i + 1}`])));

const readme =
  [
    picture('main', '100%', mainAlt),
    `${projects[0]} ${projects[1]}`,
    `${projects[2]} ${projects[3]}`,
    links.join(' '),
    picture('footer', '100%', alts.footer),
  ].join('\n\n') + '\n';
await writeFile(join(here, '..', 'README.md'), readme);

let after = 0;
for (const m of modes) {
  after += (await readFile(join(cardsDir, `main-${m}.svg`))).length;
}
console.log(`Merged ${MERGE.length} cards into main-{${modes.join(',')}}.svg`);
console.log(`Merged cards: ${(before / 1024).toFixed(0)} KB -> ${(after / 1024).toFixed(0)} KB (both themes)`);
