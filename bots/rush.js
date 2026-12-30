// Two production lines and a single early push.
function think(g) {
  if (g.tick % 5) return;
  g.mine();
  g.build("barracks");
  g.train("tinker", 9);
  if (g.steamFree <= 3 && g.steamCap < 60)
    g.build("boiler", 1 + (g.steamCap - 10) / 8);
  if (g.time > 40 && g.count("barracks") < 2) g.build("barracks", 2);
  if (g.brass >= 50 && g.steamFree > 0) g.train("rifleman", 50);
  if (g.time >= 75) g.group("army").attack(g.weakestEnemy());
}
