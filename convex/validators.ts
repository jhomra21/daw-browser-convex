import { v, type Infer } from "convex/values";

export const audioWarpValidator = v.object({
  enabled: v.boolean(),
  sourceBpm: v.optional(v.number()),
  sourceBeatOffset: v.optional(v.number()),
  markers: v.optional(v.array(v.object({
    id: v.string(),
    sourceBeat: v.number(),
    timelineBeat: v.number(),
  }))),
  mode: v.union(v.literal("repitch"), v.literal("stretch")),
});

export const clipFadesValidator = v.object({
  fadeInStartSec: v.optional(v.number()),
  fadeInSec: v.number(),
  fadeOutSec: v.number(),
  fadeOutEndSec: v.optional(v.number()),
  fadeInCurve: v.number(),
  fadeOutCurve: v.number(),
  fadeInCurvePosition: v.optional(v.number()),
  fadeOutCurvePosition: v.optional(v.number()),
})

export const midiValidator = v.object({
  wave: v.string(),
  gain: v.optional(v.number()),
  inputChannel: v.optional(v.number()),
  notes: v.array(v.object({
    id: v.optional(v.string()), beat: v.number(), length: v.number(), pitch: v.number(),
    velocity: v.optional(v.number()), channel: v.optional(v.number()),
  })),
  cc: v.optional(v.array(v.object({
    id: v.optional(v.string()), beat: v.number(), controller: v.number(), value: v.number(), channel: v.optional(v.number()),
  }))),
  pitchBends: v.optional(v.array(v.object({
    id: v.optional(v.string()), beat: v.number(), value: v.number(), channel: v.optional(v.number()),
  }))),
  channelPressure: v.optional(v.array(v.object({
    id: v.optional(v.string()), beat: v.number(), value: v.number(), channel: v.optional(v.number()),
  }))),
  polyPressure: v.optional(v.array(v.object({
    id: v.optional(v.string()), beat: v.number(), pitch: v.number(), value: v.number(), channel: v.optional(v.number()),
  }))),
  mappings: v.optional(v.array(v.object({
    id: v.string(),
    source: v.union(
      v.object({ kind: v.literal('cc'), controller: v.number(), channel: v.optional(v.number()) }),
      v.object({ kind: v.literal('pitch-bend'), channel: v.optional(v.number()) }),
      v.object({ kind: v.literal('channel-pressure'), channel: v.optional(v.number()) }),
      v.object({ kind: v.literal('poly-pressure'), channel: v.optional(v.number()), pitch: v.optional(v.number()) }),
    ),
    target: v.object({ parameterId: v.string(), effectInstanceId: v.optional(v.string()) }),
    outputMin: v.number(),
    outputMax: v.number(),
  }))),
})

export const projectMidiMappingSourceValidator = v.union(
  v.object({ kind: v.literal("cc"), controller: v.number(), channel: v.optional(v.number()) }),
  v.object({ kind: v.literal("pitch-bend"), channel: v.optional(v.number()) }),
  v.object({ kind: v.literal("channel-pressure"), channel: v.optional(v.number()) }),
  v.object({ kind: v.literal("poly-pressure"), channel: v.optional(v.number()), pitch: v.optional(v.number()) }),
  v.object({ kind: v.literal("note"), pitch: v.number(), channel: v.optional(v.number()) }),
);

export const projectMidiMappingTargetValidator = v.union(
  v.object({ trackId: v.string(), processorInstanceId: v.optional(v.string()), parameterId: v.string() }),
  v.object({ master: v.literal(true), processorInstanceId: v.optional(v.string()), parameterId: v.string() }),
);

// Validators are built at module load from plain values; the literal type of each member is the union of the values.
export const literalUnion = <Value extends string>(values: readonly Value[]) => v.union(...values.map((value) => v.literal(value)));

const synthWaveValidator = v.union(
  v.literal("sine"),
  v.literal("square"),
  v.literal("sawtooth"),
  v.literal("triangle"),
);

const synthEnvelopeValidator = v.object({
  attackSec: v.number(),
  decaySec: v.number(),
  sustain: v.number(),
  releaseSec: v.number(),
});

const synthOscillatorValidator = v.object({
  enabled: v.optional(v.boolean()),
  wave: synthWaveValidator,
  octave: v.number(),
  semitone: v.number(),
  detuneCents: v.number(),
  level: v.number(),
  morph: v.number(),
});

const synthModulationSlotValidator = v.object({
  source: v.union(v.literal("env2"), v.literal("lfo"), v.literal("key"), v.literal("velocity"), v.literal("modwheel"), v.literal("pressure"), v.literal("slide")),
  destination: v.union(
    v.literal("none"), v.literal("osc1Gain"), v.literal("osc1Shape"), v.literal("osc2Gain"), v.literal("osc2Detune"), v.literal("noiseGain"),
    v.literal("lpFrequency"), v.literal("lpResonance"), v.literal("hpFrequency"), v.literal("lfoRate"), v.literal("mainVolume"),
  ),
  amount: v.number(),
});

export const synthParamsValidator = v.object({
  version: v.literal(7),
  oscillators: v.array(synthOscillatorValidator),
  ampEnvelope: synthEnvelopeValidator,
  filter: v.object({
    enabled: v.boolean(),
    mode: v.union(v.literal("lowpass"), v.literal("highpass"), v.literal("bandpass"), v.literal("notch")),
    slope: v.union(v.literal(12), v.literal(24)),
    frequencyHz: v.number(),
    resonance: v.number(),
    highpassHz: v.number(),
    keyTracking: v.number(),
    envelopeAmountOctaves: v.number(),
    envelope: synthEnvelopeValidator,
  }),
  lfo: v.object({
    enabled: v.boolean(),
    wave: v.union(v.literal("sine"), v.literal("triangle"), v.literal("sawUp"), v.literal("sawDown"), v.literal("square"), v.literal("sampleHold"), v.literal("wander")),
    frequencyHz: v.number(),
    sync: v.boolean(),
    division: v.number(),
    retrigger: v.boolean(),
    pitchCents: v.number(),
    filterOctaves: v.number(),
    amp: v.number(),
    pan: v.number(),
  }),
  noise: v.optional(v.object({
    enabled: v.boolean(),
    level: v.number(),
  })),
  gain: v.number(),
  pan: v.number(),
  polyphony: v.number(),
  retrigger: v.boolean(),
  hiQuality: v.boolean(),
  voiceMode: v.union(v.literal("poly"), v.literal("mono"), v.literal("stereo"), v.literal("unison")),
  legato: v.boolean(),
  glideMs: v.number(),
  thickness: v.number(),
  spread: v.number(),
  strength: v.number(),
  drift: v.number(),
  modulation: v.array(synthModulationSlotValidator),
  velocityToVolume: v.number(),
  transpose: v.number(),
  notePitchBend: v.boolean(),
  pitchBendRange: v.number(),
});

export const legacySynthParamsValidator = v.object({
  wave1: synthWaveValidator,
  wave2: synthWaveValidator,
  gain: v.optional(v.number()),
  attackMs: v.optional(v.number()),
  releaseMs: v.optional(v.number()),
});

export const trackInstrumentValidator = v.union(
  v.object({ kind: v.literal("synth"), instanceId: v.string(), params: v.union(synthParamsValidator, legacySynthParamsValidator) }),
  v.object({ kind: v.literal("drum-rack"), instanceId: v.string(), params: v.any() }),
  v.object({ kind: v.literal("sampler"), instanceId: v.string(), params: v.any() }),
  v.object({ kind: v.literal("granular"), instanceId: v.string(), params: v.any() }),
);

const manifestEntityRowValidator = v.object({
  kind: v.string(),
  id: v.string(),
  value: v.any(),
  updatedAt: v.number(),
});

const manifestStateRowValidator = v.object({
  key: v.string(),
  value: v.any(),
  updatedAt: v.number(),
});

export const projectManifestValidator = v.object({
  schemaVersion: v.number(),
  projectId: v.string(),
  name: v.string(),
  mode: v.union(v.literal("backup"), v.literal("shared")),
  updatedAt: v.number(),
  entityCount: v.number(),
  assetCount: v.number(),
  entities: v.array(manifestEntityRowValidator),
  assets: v.array(v.object({
    id: v.string(),
    name: v.string(),
    mimeType: v.string(),
    sizeBytes: v.number(),
    storagePath: v.string(),
    folderId: v.optional(v.string()),
    missing: v.optional(v.boolean()),
    originalFileName: v.optional(v.string()),
    originalLastModified: v.optional(v.number()),
    contentHash: v.optional(v.string()),
    sourceKind: v.optional(v.union(v.literal("upload"), v.literal("url"), v.literal("recording"), v.literal("freeze"))),
    durationSec: v.optional(v.number()),
    sampleRate: v.optional(v.number()),
    channelCount: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    cloudKey: v.optional(v.string()),
  })),
  projectState: v.array(manifestStateRowValidator),
  syncState: v.array(manifestStateRowValidator),
  externalPluginArtifacts: v.optional(v.array(v.object({
    id: v.string(),
    sha256: v.string(),
    byteLength: v.number(),
    kind: v.union(v.literal("plugin-state"), v.literal("plugin-freeze")),
    ownerId: v.string(),
    acl: v.union(v.literal("owner"), v.literal("project-members")),
    bucket: v.union(v.literal("local"), v.literal("r2-plugin-artifacts")),
    location: v.string(),
  }))),
});

export const sendTapValidator = v.union(v.literal("pre-fx"), v.literal("pre-fader"), v.literal("post-fader"));

export const automationPointValidator = v.object({
  id: v.string(),
  timeSec: v.number(),
  value: v.number(),
  interpolation: v.union(v.literal("linear"), v.literal("hold")),
});

export const arpeggiatorParamsValidator = v.object({
  enabled: v.boolean(),
  pattern: v.union(v.literal("up"), v.literal("down"), v.literal("updown"), v.literal("downup"), v.literal("up-and-down"), v.literal("down-and-up"), v.literal("converge"), v.literal("diverge"), v.literal("con-and-diverge"), v.literal("pinky-up"), v.literal("pinky-updown"), v.literal("thumb-up"), v.literal("thumb-updown"), v.literal("play-order"), v.literal("chord-trigger"), v.literal("random"), v.literal("random-other"), v.literal("random-once")),
  rate: v.union(v.literal("1/1"), v.literal("1/1d"), v.literal("1/1t"), v.literal("1/2"), v.literal("1/2d"), v.literal("1/2t"), v.literal("1/4"), v.literal("1/4d"), v.literal("1/4t"), v.literal("1/8"), v.literal("1/8d"), v.literal("1/8t"), v.literal("1/16"), v.literal("1/16d"), v.literal("1/16t"), v.literal("1/32"), v.literal("1/32d"), v.literal("1/32t"), v.literal("1/64"), v.literal("1/64d"), v.literal("1/64t")),
  rateMode: v.optional(v.union(v.literal("sync"), v.literal("free"))),
  freeMs: v.optional(v.number()),
  distance: v.optional(v.number()),
  steps: v.optional(v.number()),
  patternOffset: v.optional(v.number()),
  gate: v.number(),
  hold: v.boolean(),
  retrigger: v.optional(v.union(v.literal("off"), v.literal("note"), v.literal("beat"))),
  interval: v.optional(v.number()),
  repeats: v.optional(v.union(v.number(), v.null())),
  velocityEnabled: v.optional(v.boolean()),
  velocityDecay: v.optional(v.number()),
  velocityTarget: v.optional(v.number()),
  octaves: v.optional(v.number()),
});

export const trackFreezeSegmentValidator = v.object({
  id: v.string(),
  assetKey: v.string(),
  startSec: v.number(),
  durationSec: v.number(),
  sampleRate: v.number(),
  channelCount: v.union(v.literal(1), v.literal(2)),
});

export const trackFreezeWindowValidator = v.object({
  id: v.string(),
  segmentId: v.string(),
  contentOriginFileSec: v.number(),
  bodyEndFileSec: v.number(),
  tailEndFileSec: v.number(),
});

export const trackFreezeRenderedWithValidator = v.object({
  runtime: v.union(v.literal("desktop"), v.literal("browser")),
  timeSignature: v.object({ numerator: v.number(), denominator: v.number() }),
  sampleRate: v.number(),
  tail: v.object({ thresholdDbfs: v.number(), holdSec: v.number(), maximumSec: v.number() }),
});

export type SendTap = Infer<typeof sendTapValidator>;
