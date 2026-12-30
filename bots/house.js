function think(g) {
  if (!g.obey()) g.group("army").attack(g.nearestRelayNotMine() || g.weakestEnemy());
  if (g.tick % 5) return;
  g.mine();
  g.build("barracks");
  if (g.steamFree <= 3 && g.steamCap < 60) g.build("boiler", g.count("boiler")+1);
  g.train("tinker", 9);
  g.train("rifleman", 14);
}
