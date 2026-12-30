// Written by tools/audio/build.py. Do not edit.

export const AUDIO_VERSION = '49980438';

/** Sound name -> variant files in /audio (without .mp3). */
export const SOUNDS = {
  rifle: ['rifle_1', 'rifle_2', 'rifle_3'],
  gatling: ['gatling_1', 'gatling_2', 'gatling_3'],
  cannon: ['cannon_1', 'cannon_2', 'cannon_3'],
  whistle: ['whistle_1', 'whistle_2'],
  impact: ['impact_1', 'impact_2', 'impact_3'],
  flame: ['flame_1', 'flame_2', 'flame_3'],
  tower: ['tower_1', 'tower_2', 'tower_3'],
  gyro: ['gyro_1', 'gyro_2'],
  hammer: ['hammer_1', 'hammer_2', 'hammer_3'],
  steam: ['steam_1', 'steam_2', 'steam_3'],
  mining: ['mining_1', 'mining_2', 'mining_3'],
  boiler: ['boiler_1', 'boiler_2'],
  boom_small: ['boom_small_1', 'boom_small_2', 'boom_small_3'],
  boom_big: ['boom_big_1', 'boom_big_2', 'boom_big_3'],
  collapse: ['collapse_1', 'collapse_2'],
  citadel_ko: ['citadel_ko_1', 'citadel_ko_2'],
  relay_cap: ['relay_cap_1', 'relay_cap_2'],
  relay_lost: ['relay_lost_1', 'relay_lost_2'],
  ready: ['ready_1', 'ready_2', 'ready_3'],
  horn: ['horn_1', 'horn_2'],
  bell: ['bell_1', 'bell_2'],
  overtime: ['overtime_1', 'overtime_2'],
  click: ['click_1', 'click_2', 'click_3'],
  vo_start: ['vo_start_1', 'vo_start_2', 'vo_start_3'],
  vo_first_blood: ['vo_first_blood_1', 'vo_first_blood_2'],
  vo_relay: ['vo_relay_1', 'vo_relay_2', 'vo_relay_3'],
  vo_ko: ['vo_ko_1', 'vo_ko_2', 'vo_ko_3', 'vo_ko_4', 'vo_ko_5'],
  vo_last_two: ['vo_last_two_1', 'vo_last_two_2'],
  vo_overtime: ['vo_overtime_1', 'vo_overtime_2'],
  vo_final: ['vo_final_1', 'vo_final_2'],
  vo_bell: ['vo_bell_1', 'vo_bell_2'],
  vo_win_ko: ['vo_win_ko_1', 'vo_win_ko_2'],
  vo_win_points: ['vo_win_points_1', 'vo_win_points_2'],
  vo_comeback: ['vo_comeback_1', 'vo_comeback_2'],
  amb_foundry: ['amb_foundry'],
  amb_gearworks: ['amb_gearworks'],
  amb_causeway: ['amb_causeway'],
  music_calm: ['music_calm'],
  music_battle: ['music_battle'],
  music_final: ['music_final'],
} as const;

export type SoundName = keyof typeof SOUNDS;

/** Loop points in seconds; the files carry wrapped audio outside them. */
export const LOOPS: Record<string, readonly [number, number]> = {
  gyro_1: [0.3, 2.7],
  gyro_2: [0.3, 2.7],
  boiler_1: [0.3, 3.5],
  boiler_2: [0.3, 3.5],
  amb_foundry: [0.3, 17.3],
  amb_gearworks: [0.3, 17.3],
  amb_causeway: [0.3, 17.3],
  music_calm: [0.3, 37.638667],
  music_battle: [0.3, 40.31825],
  music_final: [0.3, 41.422167],
};
