# New tracks get the next palette colour

- before.png: origin/master (a3872d3b2). Five tracks and one audio clip: every track header is grey, the audio clip uses the theme's green token.
- after.png: this branch. Same steps (new project, add instrument/audio/instrument/audio/instrument tracks, an audio clip on track 1 and track 4, a MIDI clip on track 5). Track 1 pink, 2 yellow, 3 teal, 4 purple, 5 orange; each clip uses its track's colour.

Both served with `vite` dev servers (the production build needs the portable wasm artifacts, absent from a fresh worktree). Stopped afterwards.
