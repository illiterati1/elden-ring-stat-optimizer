# Elden Ring Stat Optimizer MCP server

The [Elden Ring Stat Optimizer](https://elden-ring-stat-optimizer.pages.dev/) as a local MCP server
(stdio), for AI agents: it finds where a character's levels should go for the weapons, affinities,
upgrade levels and attacks compared, against an enemy's defenses, and calculates a weapon's damage
with given stats. Patch 1.17.2, including Shadow of the Erdtree. Needs Node.js 22 or later.

```sh
claude mcp add elden-ring -- npx -y elden-ring-stat-optimizer-mcp
```

Other clients take the same command: `npx -y elden-ring-stat-optimizer-mcp`.

## Tools

- `get_state`, `set_scenario`: read and change the settings (class, stats, weapons, affinities,
  upgrade levels, grips, attacks, Ashes of War, buffs, enemy, limits and more), by name. They start
  from the page's defaults each time the server starts, and are kept in memory.
- `optimize`: the results, sorted like the page's table, with the stats that reach each.
- `explain_damage`: one result's damage broken down by damage type, with its stats or others.
- `calculate_damage`: one weapon's attack or skill with the stats given, not optimized.
- `list_weapons`, `list_enemies`, `list_buffs`: the names the settings take.

The optimizer runs on worker threads: one per CPU core but one, up to 8.

## License

MIT. The game data is from Elden Ring's parameters; the bundled dependencies' licenses are in
`dist/THIRD_PARTY_LICENSES.txt`.
