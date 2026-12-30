# Arena sound

Samples in `web/public/audio`, played by `ArenaSound` (WebAudio). Off until the viewer turns it on.

```ts
const sound = new ArenaSound();
sound.setMap('foundry');                       // picks the ambience
sound.toggle();                                // from a click; init() the first time
sound.update(state, state.fx, camera, speed);  // once per simulated tick
sound.seek();                                  // when the timeline jumps
sound.setVolume('music', 0.4);                 // master | sfx | music | ambience | voice, remembered
sound.setMuted(true);
sound.dispose();
```

`camera` needs `{x, y, zoom, yaw}`; a `CameraController` will do.

- `engine.ts` playback, mixing, ducking, per-sound limits (`SFX`) and the preload list
- `watch.ts` what the `Fx` list doesn't say: relays, overtime, winner, shells, mining, building
- `announcer.ts` / `limiter.ts` pure, tested
- `manifest.ts` written by `tools/audio/build.py`

Effects are muted above 2x. Everything stops while the tab is hidden. Lines queue and never overlap;
the same line isn't said twice in 30 s.

## Making the sounds again

Prompts and lines are in `tools/audio/spec.py`. The key comes from `$ELEVENLABS_API_KEY`.

```sh
cd tools/audio
python3 gen.py sfx|voice|music|ambience [name-prefix]   # raw/ (git-ignored); only missing files are fetched
python3 build.py    # trim, loudness-match, limit, cut loops, write the manifest (ffmpeg, numpy, scipy)
python3 verify.py   # loudness, true peak, loop seams, spectrograms in report/
python3 stt.py      # transcribe the voice lines against the script (--built for the finished files)
```

`raw/` isn't committed, so a fresh clone needs `gen.py` (which costs credits) before `build.py`.
Music and ambience are generated, so a new take differs and `build.py` picks new loop points.

Announcer: ElevenLabs "George", `eleven_v3`.
