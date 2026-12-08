# Import fixtures

One second of silence with a four-sample click at 0.5 s, generated with ffmpeg (`click(sr)` is
`aevalsrc='if(between(n,sr/2,sr/2+3),0.9,0)|if(between(n,sr/2,sr/2+3),0.9,0)':s=sr:d=1`):

- `mp3-cbr-44k.mp3`: `-c:a libmp3lame -b:a 128k` (Info/LAME tag)
- `mp3-vbr-48k.mp3`: 48 kHz, `-c:a libmp3lame -q:a 2` (Xing/LAME tag)
- `mp3-no-xing.mp3`: `-c:a libmp3lame -b:a 128k -write_xing 0` (no tag)
- `flac-44k.flac`: `-c:a flac`
- `ogg-vorbis-44k.ogg`: `-c:a vorbis -strict -2`
- `ogg-opus-48k.ogg`: 48 kHz, `-c:a libopus`
