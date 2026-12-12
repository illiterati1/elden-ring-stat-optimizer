# Elden Ring Stat Optimizer

Enter your current stats and the weapons you're considering to see where your next levels should
go. For patch 1.17.2.

Live site: https://elden-ring-stat-optimizer.pages.dev/

Weapon data and damage calculations are adapted from Tom Clark's
[Elden Ring Weapon Calculator](https://github.com/ThomasJClark/elden-ring-weapon-calculator).

See [known-issues.md](known-issues.md) for known inaccuracies.

## Development

```sh
npm install
npm start      # dev server
npm test       # tests
npm run build  # production build, in build/
npm run perf   # responsiveness check against scripts/perf-baseline.json (--update to re-record)
```

`git config core.hooksPath .githooks` runs `npm test` before every push (`.githooks/pre-push`).

The responsiveness check needs Playwright's Chromium (`npx playwright install chromium`). Its render
counts are exact; its timings are only comparable on the machine the baseline was recorded on.

The game data is built from the param CSVs in `data/` by the Python scripts in `scripts/`. After
changing any of the JSON in `data/game/`, run `npm run data:rkyv` to rebuild `public/game-data.rkyv`
(the Rust engine's copy; needs cargo). `npm test` fails while it's out of date.

## MCP server

Agents can use the calculator through a local MCP server (stdio), with the same tools the page
offers through WebMCP (but the display's) and a damage calculator for one weapon. It's the npm
package `elden-ring-stat-optimizer-mcp` ([mcp/README.md](mcp/README.md)):

```sh
claude mcp add elden-ring -- npx -y elden-ring-stat-optimizer-mcp
```

From the source instead:

```sh
npm run build:mcp   # builds mcp/dist/, with the game data
claude mcp add elden-ring -- node "$PWD/mcp/dist/server.js"
```

To publish a new version: raise `version` in `mcp/package.json`, then `npm publish ./mcp` (which
builds it first).

## License

MIT; see [LICENSE](LICENSE).
