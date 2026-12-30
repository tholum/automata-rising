// Commands persist until the commander sends "auto" for the group.
let next = 0;
function think(g) {
  const commanded = g.obey();
  if (g.tick < next) return;
  next = g.tick + 5;
  g.mine();
  if (!commanded) {
    const target = g.time < 170 ? [0,0] : g.nearestRelayNotMine() || g.weakestEnemy();
    g.group("army").attack(target);
  }
  if (g.steamFree <= 3 && g.steamCap < 60)
    g.build("boiler", 1 + (g.steamCap - 10) / 8);
  g.train("tinker", 11);
  g.build("pump");
  g.build("barracks");
  if (g.time > 80 && !g.count("works")) { g.build("works"); return; }
  if (g.time > 105) g.build("pump", 2);
  if (g.steamFree <= 0) return;
  if (g.count("works") && g.aether >= 60) {
    if (g.count("walker") > g.count("tank")) g.train("tank", 6);
    else g.train("walker", 7);
  }
  if (g.time < 80 || g.brass >= 210) {
    if (g.aether >= 20) g.train("furnace", 6);
    else g.train("rifleman", 14);
  }
}
