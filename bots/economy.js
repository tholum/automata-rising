// Spend the opening on income, then advance behind armour.
function think(g) {
  if (g.tick % 5) return;
  g.mine();
  if (g.steamFree <= 3 && g.steamCap < 60)
    g.build("boiler", 1 + (g.steamCap - 10) / 8);
  g.train("tinker", 13);
  g.build("pump");
  g.build("barracks");
  if (g.time > 105)
    g.group("army").attack(g.time < 205 ? [0, 0] : g.weakestEnemy());
  if (g.count("works") === 0) { g.build("works"); return; }
  g.build("pump", 2);
  if (g.steamFree < 1) return;
  if (g.aether >= 70 && g.count("tank") <= g.count("walker")) g.train("tank", 7);
  else if (g.aether >= 60) g.train("walker", 8);
  if (g.brass > 190) g.train("rifleman", 16);
}
