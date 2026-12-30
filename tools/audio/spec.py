"""What to generate. Names here are the names in web/public/audio/manifest.json."""

# name: (variants, seconds, prompt)
SFX = {
    "rifle": (3, 0.6, "single steam-powered rifle shot, sharp pneumatic crack with a short brass ring, dry close game sound effect, one shot only"),
    "gatling": (3, 0.8, "very short burst of a brass gatling gun, five fast heavy mechanical shots, dry, game sound effect"),
    "cannon": (3, 1.6, "single steam tank cannon shot, deep punchy boom with iron breech clank, short tail, game sound effect"),
    "whistle": (2, 1.6, "incoming artillery shell whistle, falling pitch, clean, no explosion"),
    "impact": (3, 1.4, "artillery shell impact, earthy thud explosion with stones and metal fragments, short"),
    "flame": (3, 1.0, "short flamethrower jet, roaring pressurised gas fire whoosh"),
    "tower": (3, 0.8, "single heavy fortress turret gun shot, hard metallic thump with bolt action clack, dry"),
    "gyro": (2, 3.0, "small steampunk gyrocopter rotor flying steadily, chopping blades and puttering steam engine, constant, no doppler, loopable"),
    "hammer": (3, 0.9, "two quick blacksmith hammer strikes on an iron plate, construction site, dry"),
    "steam": (3, 1.0, "short sharp steam valve release hiss"),
    "mining": (3, 0.6, "single pickaxe strike on ore rock, bright metallic clink with small pebbles"),
    "boiler": (2, 4.0, "low steady hum of a big iron steam boiler, gentle bubbling and rumble, constant, loopable, no hiss bursts"),
    "boom_small": (3, 1.3, "small clockwork machine exploding, pop of steam and scattering gears, short"),
    "boom_big": (3, 2.5, "large boiler explosion, huge deep blast with metal shrapnel and roaring steam"),
    "collapse": (2, 3.5, "brick and iron factory building collapsing, rumbling crumble, falling girders and debris"),
    "citadel_ko": (2, 6.0, "colossal iron fortress being destroyed, enormous earth-shaking explosion, groaning metal tower toppling, giant bell clanging down, long rumbling tail, cinematic"),
    "relay_cap": (2, 1.4, "brass telegraph mechanism engaging with gears locking and a bright rising two-note bell chime, positive"),
    "relay_lost": (2, 1.4, "brass mechanism disengaging with a descending two-note dull bell and clunk, negative"),
    "ready": (3, 0.8, "short cheerful small brass steam whistle toot, notification"),
    "horn": (2, 3.0, "one mighty brass war horn blast announcing the start of a fight, bold and triumphant"),
    "bell": (2, 3.0, "boxing ring bell struck three times fast, ding ding ding, bright brass bell, clear ringing"),
    "overtime": (2, 3.0, "urgent industrial alarm, hand-cranked brass siren with clanging warning bell, steampunk factory"),
    "click": (3, 0.5, "single small brass toggle switch click, crisp user interface sound"),
}

AMBIENCE = {
    "amb_foundry": (20, "open iron foundry yard ambience, distant furnaces roaring, far away hammering on metal, warm wind, constant, no music, seamless loop"),
    "amb_gearworks": (20, "inside a giant clockwork machine hall ambience, slow huge gears turning, ticking and chains, distant steam vents, constant, no music, seamless loop"),
    "amb_causeway": (20, "broken stone bridge over a deep chasm ambience, hollow howling wind, creaking iron cables, very distant water, constant, no music, seamless loop"),
}

# A warm British storyteller voice pushed into ringside delivery.
VOICE = {
    "id": "JBFqnCBsd6RMkjVDRZzb",  # "George"
    "model": "eleven_v3",
    "settings": {"stability": 0.0, "similarity_boost": 0.8},
}
_A = "[gruff boxing ring announcer, booming, theatrical] "
LINES = {"vo_" + k: _A + v for k, v in {
    "start_1": "Ladies and gentlemen... start your boilers!",
    "start_2": "Gears up, gloves off... FIGHT!",
    "start_3": "In this ring of brass and iron... let battle commence!",
    "first_blood_1": "First blood!",
    "first_blood_2": "And the first cog has fallen!",
    "relay_1": "The relay is taken!",
    "relay_2": "A relay changes hands!",
    "relay_3": "They've seized the wire!",
    "ko_1": "KNOCKOUT!",
    "ko_2": "Down goes the Citadel! KNOCKOUT!",
    "ko_3": "It's all over for them! KNOCKOUT!",
    "ko_4": "Great gears alive, what a KNOCKOUT!",
    "ko_5": "Lights out! KNOCKOUT!",
    "last_two_1": "And then there were two!",
    "last_two_2": "Two remain! And then there were two!",
    "overtime_1": "Overtime! The walls are crumbling!",
    "overtime_2": "Overtime! Every building takes double!",
    "final_1": "One minute left!",
    "final_2": "Final minute! Give it everything!",
    "bell_1": "There's the bell!",
    "bell_2": "That's the bell! Lay down your wrenches!",
    "win_ko_1": "Your winner, by knockout!",
    "win_ko_2": "Last Citadel standing! The winner, by KNOCKOUT!",
    "win_points_1": "And your winner... on points!",
    "win_points_2": "We go to the scorecards... a winner on points!",
    "comeback_1": "What a comeback!",
    "comeback_2": "Back from the scrap heap! Unbelievable!",
}.items()}

MUSIC = {
    "music_calm": (48000, "Instrumental only. Steampunk strategy game loop, calm and curious: clockwork percussion, ticking gears, pizzicato strings, warm clarinet, soft accordion. 90 bpm, D minor, steady groove from the first beat, no intro, no ending, no fade."),
    "music_battle": (48000, "Instrumental only. Steampunk battle loop: driving string ostinato, anvil and snare percussion, bold low brass, 120 bpm, D minor, constant energy from the first beat, no intro, no ending, no fade."),
    "music_final": (48000, "Instrumental only. Climactic steampunk showdown loop: frantic strings, thundering timpani and anvils, heroic brass fanfares, pipe organ, 140 bpm, D minor, maximum intensity from the first beat, no intro, no ending, no fade."),
}
