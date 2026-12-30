# Win chance

How the weights in `web/src/arena/winChance.ts` were made. Refit them when the unit numbers or maps change.

1. `play.py` plays 560 matches between different bots with `ar match` and saves replays to `/tmp/ar-data`.
   Its bot list also names tuning variants in `/tmp/ar-var*`; replace them with any scripts you have.
2. `features.mjs <shard> <shards>` replays them in the browser build. Run it in a folder with `web/src/wasm/*` and a `package.json` saying `{"type":"module"}`.
3. `uv run fit.py` fits the weights and checks them on a quarter of the matches it did not learn from.

Last fit, on 140 unseen matches: favourites given 70-80% won 73%, 80-90% won 82%, 90% and up won 92%.
