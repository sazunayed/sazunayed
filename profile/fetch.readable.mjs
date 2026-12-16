// Reads public data from the GitHub GraphQL API and saves profile/data/github.json.
// Without GITHUB_TOKEN it prints a message and exits cleanly (render.mjs then uses sample data).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log("No GITHUB_TOKEN set: skipping fetch. The cards will use sample data.");
  process.exit(0);
}
const { username } = JSON.parse(await readFile(join(here, "config.json"), "utf8"));

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "profile-cards" },
    body: JSON.stringify({ query, variables })
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
  return json.data;
}

const MAIN = `
query($login:String!){
  user(login:$login){
    followers{ totalCount }
    pullRequests{ totalCount }
    issues{ totalCount }
    contributionsCollection{
      totalCommitContributions
      contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } }
    }
  }
}`;
const REPOS = `
query($login:String!,$after:String){
  user(login:$login){
    repositories(ownerAffiliations:OWNER,privacy:PUBLIC,first:100,after:$after){
      totalCount
      pageInfo{ hasNextPage endCursor }
      nodes{ stargazerCount languages(first:10,orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name color } } } }
    }
  }
}`;

try {
  const main = (await gql(MAIN, { login: username })).user;
  let after = null, repoCount = 0, stars = 0;
  const langs = new Map();
  for (;;) {
    const r = (await gql(REPOS, { login: username, after })).user.repositories;
    repoCount = r.totalCount;
    for (const n of r.nodes) {
      stars += n.stargazerCount;
      for (const e of n.languages.edges) {
        const l = langs.get(e.node.name) || { name: e.node.name, color: e.node.color || "#8b949e", size: 0 };
        l.size += e.size;
        langs.set(e.node.name, l);
      }
    }
    if (!r.pageInfo.hasNextPage) break;
    after = r.pageInfo.endCursor;
  }
  const cal = main.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap(w => w.contributionDays.map(d => ({ date: d.date, count: d.contributionCount })));
  const out = {
    sample: false,
    fetchedAt: new Date().toISOString(),
    stats: {
      commits: main.contributionsCollection.totalCommitContributions,
      prs: main.pullRequests.totalCount,
      issues: main.issues.totalCount,
      stars,
      repos: repoCount
    },
    languages: [...langs.values()].sort((a, b) => b.size - a.size),
    totalContributions: cal.totalContributions,
    days
  };
  await mkdir(join(here, "data"), { recursive: true });
  await writeFile(join(here, "data", "github.json"), JSON.stringify(out));
  console.log(`Saved data for ${username}: ${out.stats.commits} commits, ${repoCount} repos, ${days.length} days.`);
} catch (err) {
  console.log("Fetch failed, the cards will keep sample data or the last saved data:", err.message);
}
