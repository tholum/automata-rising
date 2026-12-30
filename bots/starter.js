function think(g) {
  g.mine();
  g.build("barracks");
  if (g.steamFree < 2) g.build("boiler", 7);
  g.train("rifleman", 60);
  g.group("army").attack([0, 0]);
}
