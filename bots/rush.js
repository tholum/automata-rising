// Open with two production lines. Send a wave as soon as it's ready.
function think(g) {
  if (g.tick % 5) return;
  g.mine();
  g.build("barracks");
  g.train("tinker", 9);
  if (g.steamFree <= 3 && g.steamCap < 60)
    g.build("boiler", 1 + (g.steamCap - 10) / 8);
  if (g.map.map === "foundry") g.build("pump");
  if (g.time > 40) g.build("barracks", 2);
  if (g.steamFree > 0) {
    if (g.aether >= 20) g.train("furnace", 12);
    else if (g.brass >= 50) g.train("rifleman", 40);
  }
  if (g.time >= 70) g.group("army").attack(g.weakestEnemy());
}
