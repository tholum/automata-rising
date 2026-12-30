// Rotate through the side relays, then contest the centre.
function think(g) {
  if (g.tick % 5) return;
  g.mine();
  g.build("barracks");
  g.train("tinker", 9);
  if (g.steamFree <= 3 && g.steamCap < 60)
    g.build("boiler", 1 + (g.steamCap - 10) / 8);
  if (g.time > 40) g.build("pump");
  if (g.steamFree > 0) {
    if (g.aether >= 20) g.train("furnace", 9);
    else g.train("rifleman", 20);
  }
  if (g.brass >= 200) g.build("barracks", 2);
  const side = g.relays.find(r => r.id && r.owner !== 0);
  // Bridges make a frontal approach risky. Keep to the outer route.
  const middle = g.map.map !== "causeway" && g.nearestRelayNotMine();
  g.group("army").attack(side || middle || g.weakestEnemy());
}
