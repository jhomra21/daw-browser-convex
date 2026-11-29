import type { SamplerZone } from "@daw-browser/shared";

export type SimplerMarker = "start" | "end" | "loopStart" | "loopEnd";

// The core and the compiler refuse an empty range, so two markers stay at least two source frames apart.
const minGapSec = (zone: SamplerZone) => 2 / zone.sample.source.sampleRate;

const endOf = (zone: SamplerZone) => zone.endSec ?? zone.sample.source.durationSec;

export const isLooping = (zone: SamplerZone) => zone.playbackMode !== "one-shot";

// A loop zone with no stored loop markers loops its whole range.
export const loopStartOf = (zone: SamplerZone) => zone.loopStartSec ?? zone.startSec;

export const loopEndOf = (zone: SamplerZone) => zone.loopEndSec ?? endOf(zone);

// Fade is a crossfade, only a crossfade-loop carries one; the core refuses a fade longer than half the loop.
export const fadeOf = (zone: SamplerZone) => zone.playbackMode === "crossfade-loop" ? zone.crossfadeSec : 0;

export const maxFadeOf = (zone: SamplerZone) => Math.max(0, (loopEndOf(zone) - loopStartOf(zone)) / 2);

// A one-shot zone is "1-Shot" while it triggers; "Gate" is the one-shot that releases at note-off, which Classic with Loop off also is.
export const isOneShotMode = (zone: SamplerZone, oneShotChosen: boolean) => (
  zone.playbackMode === "one-shot" && (zone.envelopeMode === "trigger" || oneShotChosen)
);

export const markerRange = (zone: SamplerZone, marker: SimplerMarker): readonly [number, number] => {
  const gap = minGapSec(zone);
  const looped = isLooping(zone);
  const minLoop = Math.max(gap, 2 * fadeOf(zone));

  switch (marker) {
    case "start": return [0, looped ? loopEndOf(zone) - minLoop : endOf(zone) - gap];
    case "end": return [looped ? loopStartOf(zone) + minLoop : zone.startSec + gap, zone.sample.source.durationSec];
    case "loopStart": return [zone.startSec, loopEndOf(zone) - minLoop];
    case "loopEnd": return [loopStartOf(zone) + minLoop, endOf(zone)];
  }
};

export const markerValue = (zone: SamplerZone, marker: SimplerMarker) => ({
  start: zone.startSec,
  end: endOf(zone),
  loopStart: loopStartOf(zone),
  loopEnd: loopEndOf(zone),
})[marker];

export const clampMarker = (zone: SamplerZone, marker: SimplerMarker, sec: number) => {
  const [min, max] = markerRange(zone, marker);

  return Math.max(min, Math.min(max, sec));
};

// Start and End carry the loop markers they would otherwise cross; the ranges above keep a loop at least twice its Fade long.
export const moveMarker = (zone: SamplerZone, marker: SimplerMarker, sec: number): Partial<SamplerZone> => {
  const value = clampMarker(zone, marker, sec);

  switch (marker) {
    case "start": return isLooping(zone) ? { startSec: value, loopStartSec: Math.max(loopStartOf(zone), value) } : { startSec: value };
    case "end": return isLooping(zone) ? { endSec: value, loopEndSec: Math.min(loopEndOf(zone), value) } : { endSec: value };
    case "loopStart": return { loopStartSec: value };
    case "loopEnd": return { loopEndSec: value };
  }
};

// Fade 0 is a plain loop; any fade is a crossfade loop.
export const setFade = (zone: SamplerZone, fadeSec: number): Partial<SamplerZone> => {
  const crossfadeSec = Math.max(0, Math.min(maxFadeOf(zone), fadeSec));

  return { playbackMode: crossfadeSec > 0 ? "crossfade-loop" : "forward-loop", crossfadeSec };
};

// A loop always releases at note-off, so turning Loop on makes the zone Gate; turning it off leaves a releasing one-shot.
export const setLoop = (zone: SamplerZone, on: boolean): Partial<SamplerZone> => (
  on
    ? { playbackMode: "forward-loop", envelopeMode: "gate", loopStartSec: loopStartOf(zone), loopEndSec: loopEndOf(zone), crossfadeSec: 0 }
    : { playbackMode: "one-shot", envelopeMode: "gate" }
);

// 1-Shot plays the zone out once (the core refuses Trigger on a loop); Classic releases at note-off.
export const setOneShotMode = (zone: SamplerZone, oneShot: boolean): Partial<SamplerZone> => (
  oneShot ? { playbackMode: "one-shot", envelopeMode: "trigger" } : { envelopeMode: "gate" }
);

// tuneCents is one value; Transpose is its whole semitones and Detune the cents left over.
export const transposeOf = (zone: SamplerZone) => Math.round(zone.tuneCents / 100);

export const detuneOf = (zone: SamplerZone) => zone.tuneCents - transposeOf(zone) * 100;
