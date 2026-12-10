#pragma once

#include <stdint.h>
#include "daw/graph_latency.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DAW_AUDIO_CORE_ABI_VERSION 6u
#define DAW_AUDIO_CORE_PAGED_ASSET_ABI_VERSION 2u
#define DAW_AUDIO_CORE_WASM_PAGED_PAGE_FRAMES 16384u
/* 128 stereo pages use 16 MiB of Float32 storage. This intentionally leaves
 * the fixed-memory Wasm artifact's 16 MiB eager-allocation headroom
 * intact; a 256-slot pool would consume 32 MiB. */
#define DAW_AUDIO_CORE_WASM_PAGED_PAGE_SLOTS 128u
#define DAW_AUDIO_CORE_WASM_PAGED_MAX_CHANNELS 2u
#define DAW_AUDIO_CORE_MAX_PAGED_PAGE_SLOTS 256u
#define DAW_AUDIO_CORE_MAX_PAGED_PREPARATIONS 64u
#define DAW_AUDIO_CORE_MAX_PAGED_PREPARATION_PAGES DAW_AUDIO_CORE_MAX_PAGED_PAGE_SLOTS
#define DAW_AUDIO_CORE_MAX_PROCESSORS_PER_NODE 32u
#define DAW_AUDIO_CORE_MAX_PROCESSOR_STATE_BYTES 512u
#define DAW_AUDIO_CORE_MAX_PROCESSOR_PARAMETERS 64u
#define DAW_AUDIO_CORE_MAX_PROCESSOR_PARAMETER_BLOCKS 512u
#define DAW_AUDIO_CORE_MAX_PROCESSOR_EVENTS 256u
#define DAW_AUDIO_CORE_MAX_INSTRUMENT_EVENTS 256u
#define DAW_AUDIO_CORE_MAX_INSTRUMENT_VOICES 32u
#define DAW_AUDIO_CORE_MAX_INSTRUMENT_PARAMETERS 32u

/* Version-one fixed-memory Wasm graph envelope. Every integer and float is
 * little-endian. It is intentionally byte-addressed rather than a packed C
 * struct so callers cannot depend on host pointer width or struct padding.
 *
 * graph: header (24 bytes), node records (28), edge records (48), then
 * processor records. A processor record is node_id (u64) followed by the
 * existing 40-byte processor-state envelope, state bytes, then parameter
 * target u32s. Parameter and event envelopes start with a u32 count; their
 * records are described by the exported process entry below. */
#define DAW_AUDIO_CORE_WASM_GRAPH_ENVELOPE_VERSION 3u
#define DAW_AUDIO_CORE_WASM_GRAPH_ENVELOPE_VERSION_LEGACY_2 2u
#define DAW_AUDIO_CORE_WASM_GRAPH_ENVELOPE_VERSION_LEGACY 1u
#define DAW_AUDIO_CORE_WASM_GRAPH_ENVELOPE_VERSION_EXTERNAL_LATENCY 4u
#define DAW_AUDIO_CORE_NATIVE_GRAPH_ENVELOPE_VERSION_KEEP_LATENCY 5u
#define DAW_AUDIO_CORE_WASM_GRAPH_HEADER_BYTES 24u
#define DAW_AUDIO_CORE_WASM_GRAPH_NODE_BYTES 28u
#define DAW_AUDIO_CORE_WASM_GRAPH_NODE_WITH_INSTRUMENT_BYTES 196u
#define DAW_AUDIO_CORE_WASM_GRAPH_EDGE_BYTES 48u
#define DAW_AUDIO_CORE_WASM_PROCESSOR_ENVELOPE_BYTES 40u

typedef uint64_t daw_audio_core_handle;
typedef uint64_t daw_audio_asset_handle;
typedef uint64_t daw_audio_event_handle;
typedef uint64_t daw_audio_diagnostic_handle;
typedef uint64_t daw_audio_paged_preparation_handle;

typedef enum daw_audio_core_result {
  DAW_AUDIO_CORE_OK = 0,
  DAW_AUDIO_CORE_INVALID_ARGUMENT = 1,
  DAW_AUDIO_CORE_UNSUPPORTED_VERSION = 2,
  DAW_AUDIO_CORE_CAPACITY_EXCEEDED = 3,
  DAW_AUDIO_CORE_INVALID_HANDLE = 4,
  DAW_AUDIO_CORE_STALE_REVISION = 5,
  DAW_AUDIO_CORE_NOT_PREPARED = 6,
  DAW_AUDIO_CORE_ASSET_IN_USE = 7,
  DAW_AUDIO_CORE_LATENCY_CHANGE_DEFERRED = 8,
  DAW_AUDIO_CORE_PROCESSOR_KIND_UNKNOWN = 9,
  DAW_AUDIO_CORE_PROCESSOR_IMPLEMENTATION_UNAVAILABLE = 10,
  DAW_AUDIO_CORE_PROCESSOR_STATE_INVALID = 11,
  DAW_AUDIO_CORE_NO_DATA = 12,
  DAW_AUDIO_CORE_GRAPH_COMPATIBILITY_REJECTED = 13,
  DAW_AUDIO_CORE_RETIREMENT_CAPACITY_EXCEEDED = 14,
  /* A staged processor patch has not been applied or cancelled yet. The callback
   * may still write the published plan, so preparing from it is refused. */
  DAW_AUDIO_CORE_PROCESSOR_PATCH_PENDING = 15,
  /* Publication remains refused until the callback's move-complete event for the
   * previous latency move. This is not a failed graph prepare. */
  DAW_AUDIO_CORE_LATENCY_MOVE_PENDING = 16
} daw_audio_core_result;

typedef enum daw_audio_core_graph_validation_code {
  DAW_AUDIO_CORE_GRAPH_VALIDATION_NONE = 0,
  DAW_AUDIO_CORE_GRAPH_VALIDATION_PDC_DELAY_EXCEEDS_RING_CAPACITY = 1,
  DAW_AUDIO_CORE_GRAPH_VALIDATION_PATH_LATENCY_EXCEEDS_PRODUCT_MAXIMUM = 2,
  DAW_AUDIO_CORE_GRAPH_VALIDATION_KEEP_LATENCY_DIVERGENT_MIXED_BUS = 3
} daw_audio_core_graph_validation_code;

typedef struct daw_audio_core_graph_validation_diagnostic {
  uint32_t code;
  uint32_t index;
  uint32_t actual;
  uint32_t limit;
} daw_audio_core_graph_validation_diagnostic;

#define DAW_AUDIO_RECORDING_CAPTURE_BLOCK_FRAMES 2048u
#define DAW_AUDIO_RECORDING_CAPTURE_MAX_CHANNELS 2u
#define DAW_AUDIO_RECORDING_CAPTURE_POOL_BLOCKS 32u

/* This capture tap is deliberately independent of the graph render core.
 * A host configures a session off its audio thread, feeds planar input into
 * process, and drains complete PCM blocks from the bounded pool. The core
 * neither opens devices nor owns browser MediaStreams. */
typedef struct daw_audio_recording_capture_config {
  uint32_t abi_version;
  uint32_t generation;
  uint64_t session_id;
  uint32_t channel_count;
  uint32_t input_channels[DAW_AUDIO_RECORDING_CAPTURE_MAX_CHANNELS];
  float gain;
  int32_t polarity;
  int64_t punch_start_frame;
  int64_t punch_end_frame; /* -1 means no punch-out boundary. */
} daw_audio_recording_capture_config;

typedef struct daw_audio_recording_capture_block {
  uint32_t generation;
  uint64_t session_id;
  uint64_t sequence;
  uint32_t block_id;
  uint32_t frame_count;
  uint32_t channel_count;
  const float *planes[DAW_AUDIO_RECORDING_CAPTURE_MAX_CHANNELS];
  float rms;
  float peak;
} daw_audio_recording_capture_block;

typedef struct daw_audio_recording_capture_diagnostics {
  uint32_t generation;
  uint64_t session_id;
  uint64_t captured_frames;
  uint64_t dropped_frames;
  uint32_t dropped_blocks;
  uint32_t available_blocks;
  uint32_t queued_blocks;
  float rms;
  float peak;
  uint32_t fatal;
  uint32_t active;
} daw_audio_recording_capture_diagnostics;

typedef struct daw_audio_core_config {
  uint32_t abi_version;
  uint32_t max_frames_per_block;
  uint32_t max_channels;
  uint32_t max_assets;
  uint32_t sample_rate_hz;
} daw_audio_core_config;

typedef struct daw_audio_core_prepare_request {
  uint32_t abi_version;
  uint32_t graph_revision;
  uint32_t reserved0;
  uint32_t reserved1;
} daw_audio_core_prepare_request;

typedef enum daw_audio_graph_layout {
  DAW_AUDIO_GRAPH_LAYOUT_MONO = 1,
  DAW_AUDIO_GRAPH_LAYOUT_STEREO = 2
} daw_audio_graph_layout;

typedef enum daw_audio_graph_node_kind {
  DAW_AUDIO_GRAPH_NODE_SOURCE = 1,
  DAW_AUDIO_GRAPH_NODE_UTILITY = 2,
  DAW_AUDIO_GRAPH_NODE_MIXER = 3,
  DAW_AUDIO_GRAPH_NODE_MASTER = 4,
  DAW_AUDIO_GRAPH_NODE_INSTRUMENT = 5
} daw_audio_graph_node_kind;

/* Source nodes with this input bus do not consume physical process input.
 * Explicit numeric buses, including bus zero, retain their normal behavior. */
#define DAW_AUDIO_GRAPH_INPUT_BUS_DISCONNECTED UINT32_MAX

typedef enum daw_audio_instrument_kind {
  DAW_AUDIO_INSTRUMENT_KIND_NONE = 0,
  DAW_AUDIO_INSTRUMENT_KIND_SYNTH = 1,
  DAW_AUDIO_INSTRUMENT_KIND_SAMPLER = 2,
  DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK = 3,
  DAW_AUDIO_INSTRUMENT_KIND_GRANULAR = 4
} daw_audio_instrument_kind;

/* Zone storage per instrument node: a Drum Rack holds one zone per pad, 128 pads. A Sampler keeps its own, lower limit. */
#define DAW_AUDIO_CORE_MAX_SAMPLE_ZONES 128u
#define DAW_AUDIO_CORE_MAX_SAMPLER_ZONES 32u
/* Asset slots per core: one per Drum Rack pad plus the project's clip assets. A slot is a few dozen bytes; the samples are not
 * counted here (they live where the caller registered them). */
#define DAW_AUDIO_CORE_MAX_ASSETS 256u
#define DAW_AUDIO_CORE_MAX_GRANULAR_GRAINS 128u

typedef enum daw_audio_sample_playback_mode {
  DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT = 0,
  DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP = 1,
  DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP = 2
} daw_audio_sample_playback_mode;

/* Gate releases a voice at its note-off. Trigger ignores note-off and plays the
 * region out; only a one-shot zone may be Trigger (a loop would never end). */
typedef enum daw_audio_sample_envelope_mode {
  DAW_AUDIO_SAMPLE_ENVELOPE_GATE = 0,
  DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER = 1
} daw_audio_sample_envelope_mode;

/* Sample zones are copied at configuration time. Their asset handles must
 * remain live until the configuration is replaced and all voices finish. */
typedef struct daw_audio_sample_zone {
  daw_audio_asset_handle asset;
  uint32_t key_low;
  uint32_t key_high;
  uint32_t velocity_low;
  uint32_t velocity_high;
  uint32_t root_note;
  float tune_cents;
  float gain;
  float pan;
  uint32_t round_robin_group;
  uint32_t round_robin_index;
  uint32_t playback_mode;
  uint32_t start_frame;
  uint32_t end_frame;
  uint32_t loop_start_frame;
  uint32_t loop_end_frame;
  uint32_t crossfade_frame_count;
  uint32_t choke_group;
  uint32_t envelope_mode;
  /* A Drum Rack pad's own envelope, used when `ahd` is 1 in place of the instrument's amp envelope: the level climbs over attack_ms
   * (at least 1 ms), holds for hold_ms (infinity holds to the end of the region, or to the release), then falls to silence over
   * decay_ms, which ends the voice. A Sampler zone leaves `ahd` 0. */
  float attack_ms;
  float hold_ms;
  float decay_ms;
  /* The share of the gain that does not follow velocity: 0 is a gain that follows it fully (velocity times gain), 1 a gain of
   * its own whatever the velocity (Live's Vel > Vol of 100% and 0%). */
  float velocity_floor;
  /* 1 plays the region backwards from its last frame; only a one-shot zone may. */
  uint32_t reverse;
  uint32_t ahd;
} daw_audio_sample_zone;

/* How a sampler or drum rack voice reads between source frames (Ableton's Interpolation). Normal is a
 * two-point linear read; Good and Best are windowed-sinc readers of 16 and 32 taps. */
typedef enum daw_audio_sample_interpolation {
  DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL = 0,
  DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD = 1,
  DAW_AUDIO_SAMPLE_INTERPOLATION_BEST = 2
} daw_audio_sample_interpolation;

typedef struct daw_audio_sampler_state {
  uint32_t version;
  uint32_t zone_count;
  float amp_attack_ms;
  float amp_decay_ms;
  float amp_sustain;
  float amp_release_ms;
  uint32_t filter_enabled;
  uint32_t filter_mode;
  float filter_cutoff_hz;
  float filter_resonance;
  float filter_envelope_amount;
  float filter_attack_ms;
  float filter_decay_ms;
  float filter_sustain;
  float filter_release_ms;
  uint32_t lfo_enabled;
  float lfo_rate_hz;
  float lfo_pitch_cents;
  float lfo_filter_hz;
  float lfo_amplitude;
  float lfo_pan;
  uint32_t retrigger;
  uint32_t interpolation;
} daw_audio_sampler_state;

/* Granular state is deliberately a fixed-size, asset-handle based ABI. The
 * asset is immutable after registration and all grain memory is owned by the
 * core; callers never provide render-time pointers. */
typedef struct daw_audio_granular_state {
  uint32_t version;
  daw_audio_asset_handle asset;
  uint32_t seed;
  uint32_t max_grains;
  /* The grain window, 0 to 1: 0 a sharp attack with an exponential decay, 0.5 a symmetric crossfade (Hann), 1 an exponential attack
   * with an abrupt end. */
  float shape;
  uint32_t freeze;
  float grain_size_ms;
  float density_hz;
  float position;
  float spray;
  float pitch_semitones;
  float reverse_probability;
  float stereo_spread;
  /* The zone's root note: the key a note's pitch is measured from. */
  uint32_t root_note;
  float volume_db;
  /* The amplitude envelope of a note: times in milliseconds, sustain 0 to 1. */
  float amp_attack_ms;
  float amp_decay_ms;
  float amp_sustain;
  float amp_release_ms;
  /* How much of a note's distance from the root moves the grains' pitch, and how much velocity moves the level, 0 to 1. */
  float key_follow;
  float velocity_to_volume;
  /* Spray is in seconds of the source, 0 to 2. Jitter is how far an onset may stray from the density's period, 0 to 1 of it. */
  float jitter;
  /* Scan moves the grains' start at `scan_speed` seconds of the source per second from the note-on, over `scan_distance` of the
   * source (0 to 1), wrapping when `scan_loop` is set and holding at the end when it is not. */
  uint32_t scan;
  float scan_speed;
  float scan_distance;
  uint32_t scan_loop;
  /* 1 band-limits a grain that reads faster than 7/6 of the source rate (a pitch up) with a windowed sinc; 0 reads it with the Hermite only. */
  uint32_t hi_quality;
} daw_audio_granular_state;

typedef enum daw_audio_synth_parameter {
  DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN = 1,
  DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_PAN = 2,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_CUTOFF_HZ = 3,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_RESONANCE = 4,
  DAW_AUDIO_SYNTH_PARAMETER_AMP_ATTACK_MS = 5,
  DAW_AUDIO_SYNTH_PARAMETER_AMP_DECAY_MS = 6,
  DAW_AUDIO_SYNTH_PARAMETER_AMP_SUSTAIN = 7,
  DAW_AUDIO_SYNTH_PARAMETER_AMP_RELEASE_MS = 8,
  /* 9 is retired. The rest are the synth's other automation lanes; each takes the unit and range of the state field it moves. */
  DAW_AUDIO_SYNTH_PARAMETER_OSC1_LEVEL = 10,
  DAW_AUDIO_SYNTH_PARAMETER_OSC1_DETUNE_CENTS = 11,
  DAW_AUDIO_SYNTH_PARAMETER_OSC2_LEVEL = 12,
  DAW_AUDIO_SYNTH_PARAMETER_OSC2_DETUNE_CENTS = 13,
  DAW_AUDIO_SYNTH_PARAMETER_NOISE_LEVEL = 14,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_ENVELOPE_AMOUNT_OCTAVES = 15,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_ATTACK_MS = 16,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_DECAY_MS = 17,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_SUSTAIN = 18,
  DAW_AUDIO_SYNTH_PARAMETER_FILTER_RELEASE_MS = 19,
  DAW_AUDIO_SYNTH_PARAMETER_LFO_RATE_HZ = 20,
  DAW_AUDIO_SYNTH_PARAMETER_LFO_PITCH_CENTS = 21,
  DAW_AUDIO_SYNTH_PARAMETER_LFO_FILTER_OCTAVES = 22,
  DAW_AUDIO_SYNTH_PARAMETER_LFO_AMPLITUDE = 23,
  DAW_AUDIO_SYNTH_PARAMETER_LFO_PAN = 24
} daw_audio_synth_parameter;

/* A sampler's automation lanes. Output gain multiplies every zone's gain and output pan is added to every zone's pan; neither is part of
 * the sampler state, so a publish returns them to 1 and 0. The resonance is the Q the state holds. */
typedef enum daw_audio_sampler_parameter {
  DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN = 1,
  DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_PAN = 2,
  DAW_AUDIO_SAMPLER_PARAMETER_AMP_ATTACK_MS = 3,
  DAW_AUDIO_SAMPLER_PARAMETER_AMP_DECAY_MS = 4,
  DAW_AUDIO_SAMPLER_PARAMETER_AMP_SUSTAIN = 5,
  DAW_AUDIO_SAMPLER_PARAMETER_AMP_RELEASE_MS = 6,
  DAW_AUDIO_SAMPLER_PARAMETER_FILTER_CUTOFF_HZ = 7,
  DAW_AUDIO_SAMPLER_PARAMETER_FILTER_RESONANCE = 8,
  DAW_AUDIO_SAMPLER_PARAMETER_FILTER_ENVELOPE_AMOUNT = 9,
  DAW_AUDIO_SAMPLER_PARAMETER_LFO_RATE_HZ = 10,
  DAW_AUDIO_SAMPLER_PARAMETER_LFO_PITCH_CENTS = 11,
  DAW_AUDIO_SAMPLER_PARAMETER_LFO_FILTER_HZ = 12,
  DAW_AUDIO_SAMPLER_PARAMETER_LFO_AMPLITUDE = 13,
  DAW_AUDIO_SAMPLER_PARAMETER_LFO_PAN = 14
} daw_audio_sampler_parameter;

/* A granular instrument's automation lanes: the continuous fields of its state, in its order. */
typedef enum daw_audio_granular_parameter {
  DAW_AUDIO_GRANULAR_PARAMETER_GRAIN_SIZE_MS = 1,
  DAW_AUDIO_GRANULAR_PARAMETER_DENSITY_HZ = 2,
  DAW_AUDIO_GRANULAR_PARAMETER_POSITION = 3,
  DAW_AUDIO_GRANULAR_PARAMETER_SPRAY = 4,
  DAW_AUDIO_GRANULAR_PARAMETER_PITCH_SEMITONES = 5,
  DAW_AUDIO_GRANULAR_PARAMETER_REVERSE_PROBABILITY = 6,
  DAW_AUDIO_GRANULAR_PARAMETER_STEREO_SPREAD = 7,
  DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB = 8,
  DAW_AUDIO_GRANULAR_PARAMETER_AMP_ATTACK_MS = 9,
  DAW_AUDIO_GRANULAR_PARAMETER_AMP_DECAY_MS = 10,
  DAW_AUDIO_GRANULAR_PARAMETER_AMP_SUSTAIN = 11,
  DAW_AUDIO_GRANULAR_PARAMETER_AMP_RELEASE_MS = 12,
  DAW_AUDIO_GRANULAR_PARAMETER_KEY_FOLLOW = 13,
  DAW_AUDIO_GRANULAR_PARAMETER_VELOCITY_TO_VOLUME = 14,
  DAW_AUDIO_GRANULAR_PARAMETER_JITTER = 15,
  DAW_AUDIO_GRANULAR_PARAMETER_SCAN_SPEED = 16,
  DAW_AUDIO_GRANULAR_PARAMETER_SCAN_DISTANCE = 17,
  DAW_AUDIO_GRANULAR_PARAMETER_SHAPE = 18
} daw_audio_granular_parameter;

typedef enum daw_audio_mixer_parameter {
  DAW_AUDIO_MIXER_PARAMETER_GAIN = 26,
  DAW_AUDIO_MIXER_PARAMETER_PAN = 27,
  DAW_AUDIO_MIXER_PARAMETER_MUTE = 28,
  DAW_AUDIO_MIXER_PARAMETER_SOLO = 29
} daw_audio_mixer_parameter;

/* Node fader state is copied at prepare time. Mixer events are sample-frame
 * commands: an event at offset N is applied before rendering sample N and
 * remains in effect, across blocks, until superseded. Equal-offset events are
 * last-wins. A publish that keeps the node, or a new transport epoch, returns
 * every value to the descriptor; a publish that changes what a kept node's
 * fader applies moves its gain there over the plan's fade. */
typedef struct daw_audio_mixer_state {
  uint64_t instance_id;
  float gain;
  float pan;
  uint32_t muted;
  uint32_t soloed;
} daw_audio_mixer_state;

typedef enum daw_audio_synth_waveform {
  DAW_AUDIO_SYNTH_WAVEFORM_SINE = 0,
  DAW_AUDIO_SYNTH_WAVEFORM_SQUARE = 1,
  DAW_AUDIO_SYNTH_WAVEFORM_SAWTOOTH = 2,
  DAW_AUDIO_SYNTH_WAVEFORM_TRIANGLE = 3
} daw_audio_synth_waveform;

typedef enum daw_audio_synth_filter_mode {
  DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS = 0,
  DAW_AUDIO_SYNTH_FILTER_MODE_HIGHPASS = 1,
  DAW_AUDIO_SYNTH_FILTER_MODE_BANDPASS = 2,
  DAW_AUDIO_SYNTH_FILTER_MODE_NOTCH = 3
} daw_audio_synth_filter_mode;

typedef enum daw_audio_synth_filter_slope {
  DAW_AUDIO_SYNTH_FILTER_SLOPE_12_DB = 0,
  DAW_AUDIO_SYNTH_FILTER_SLOPE_24_DB = 1
} daw_audio_synth_filter_slope;

typedef struct daw_audio_synth_oscillator_state {
  uint32_t enabled;
  uint32_t waveform;
  float level;
  int32_t octave;
  int32_t semitone;
  float detune_cents;
} daw_audio_synth_oscillator_state;

/* Version one is a deterministic, fixed-memory subtractive synth profile.
 * A zero version selects these defaults to preserve the descriptor's original
 * state-free form for callers that only need MIDI lifecycle validation. */
typedef struct daw_audio_synth_state {
  uint32_t version;
  uint32_t seed;
  daw_audio_synth_oscillator_state oscillators[2];
  uint32_t noise_enabled;
  float noise_level;
  uint32_t filter_enabled;
  uint32_t filter_mode;
  float filter_cutoff_hz;
  float filter_resonance;
  float filter_key_tracking;
  float filter_envelope_amount_octaves;
  float filter_attack_ms;
  float filter_decay_ms;
  float filter_sustain;
  float filter_release_ms;
  float amp_attack_ms;
  float amp_decay_ms;
  float amp_sustain;
  float amp_release_ms;
  uint32_t lfo_enabled;
  uint32_t lfo_waveform;
  float lfo_rate_hz;
  float lfo_pitch_cents;
  float lfo_filter_octaves;
  float lfo_amplitude;
  float lfo_pan;
  float output_gain;
  float output_pan;
  uint32_t filter_slope; /* daw_audio_synth_filter_slope */
  float filter_highpass_hz; /* a series 12 dB high-pass; 20 Hz and below (zero too) is off */
  /* The wasm host writes the wire bytes straight over this struct: these three words are its last twelve bytes. */
  float oscillator_shape[2]; /* 0 to 1 per oscillator; 0 is the classic wave (see dsp/synth_oscillator.h) */
  uint32_t hi_quality; /* 1 renders the oscillators at twice the sample rate */
  /* Voice modes (Ableton Drift). The wasm host writes the wire bytes straight over this struct: these eight words are its last 32 bytes. */
  uint32_t voice_mode; /* daw_audio_synth_voice_mode */
  uint32_t legato; /* 1: in Mono, a note played over a held one changes its pitch and keeps the envelopes */
  uint32_t free_running; /* 0: every oscillator starts at phase 0 with each note (Retrigger on); 1: at a phase taken from the seed and the note */
  float glide_ms; /* Mono: time a note takes to slide from the pitch of the one it overlaps; 0 is off */
  float thickness; /* 0 to 1, Mono: the level of the three extra voices of a note */
  float spread; /* 0 to 1, Stereo: how far the two voices of a note pan apart */
  float strength; /* 0 to 1, Unison: how far the four voices of a note detune apart (the outer pair sit +-50 ct at 1) */
  float drift; /* 0 to 1: how far each voice's pitch and filter cutoff wander (see DAW_AUDIO_SYNTH_DRIFT_MAX_CENTS) */
  /* LFO and modulation (Ableton Drift). The wasm host writes the wire bytes straight over this struct: these thirteen words are its last 52 bytes.
   * lfo_waveform (above) is a daw_audio_synth_lfo_waveform. */
  uint32_t lfo_sync; /* 1: the LFO runs at lfo_division of the transport tempo and lfo_rate_hz is ignored */
  uint32_t lfo_division; /* 0 to 15, from 2 bars to a triplet 1/32 (dsp/lfo.h) */
  uint32_t lfo_free_running; /* 0: the LFO restarts with each note (Retrigger on); 1: one LFO per instrument that runs on */
  float velocity_floor; /* 0 to 1: the part of a note's level that does not follow its velocity (1 - Vel>Vol); 0 is today's linear response */
  uint32_t mod_source[3]; /* daw_audio_synth_mod_source */
  uint32_t mod_destination[3]; /* daw_audio_synth_mod_destination */
  float mod_amount[3]; /* -1 to 1 */
  /* Pitch bend and transposition (Ableton Drift Global). pitch_bend_range is the semitones a full bend moves (0 to 48); note_pitch_bend 1 lets
   * per-note (MPE) bends move their note as well as the instrument-wide one; transpose_semitones shifts every note (-48 to 48). */
  float pitch_bend_range;
  uint32_t note_pitch_bend;
  float transpose_semitones;
} daw_audio_synth_state;

/* The first four keep the numbers of daw_audio_synth_waveform (a rising saw is Saw Up). */
typedef enum daw_audio_synth_lfo_waveform {
  DAW_AUDIO_SYNTH_LFO_SINE = 0,
  DAW_AUDIO_SYNTH_LFO_SQUARE = 1,
  DAW_AUDIO_SYNTH_LFO_SAW_UP = 2,
  DAW_AUDIO_SYNTH_LFO_TRIANGLE = 3,
  DAW_AUDIO_SYNTH_LFO_SAW_DOWN = 4,
  DAW_AUDIO_SYNTH_LFO_SAMPLE_HOLD = 5,
  DAW_AUDIO_SYNTH_LFO_WANDER = 6
} daw_audio_synth_lfo_waveform;

/* Sources are per voice: Env 2 is the filter envelope (0 to 1), LFO is -1 to 1, Key is (note - 60) / 60 clamped to -1 to 1, Velocity is 0 to 1.
 * Modwheel is the instrument's CC1 (0 to 1). Pressure and Slide (0 to 1) are the sum of the instrument-wide value and the value of the voice's own note
 * (MPE), clamped. All three are set by instrument events (DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, _PRESSURE, _SLIDE). */
typedef enum daw_audio_synth_mod_source {
  DAW_AUDIO_SYNTH_MOD_SOURCE_ENV2 = 0,
  DAW_AUDIO_SYNTH_MOD_SOURCE_LFO = 1,
  DAW_AUDIO_SYNTH_MOD_SOURCE_KEY = 2,
  DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY = 3,
  DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL = 4,
  DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE = 5,
  DAW_AUDIO_SYNTH_MOD_SOURCE_SLIDE = 6
} daw_audio_synth_mod_source;

/* What source x amount (-1 to 1) moves, summed over the slots that name it: the gains, Shape and Resonance add it to the knob's value
 * (0 to 1, clamped); Osc 2 Detune adds DAW_AUDIO_SYNTH_MOD_DETUNE_CENTS times it; LP and HP Frequency scale the cutoff by DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES
 * octaves times it, LFO Rate scales the rate by DAW_AUDIO_SYNTH_MOD_RATE_OCTAVES times it. Main Volume adds 1.5 times it to the output gain (0 to 1.5). */
typedef enum daw_audio_synth_mod_destination {
  DAW_AUDIO_SYNTH_MOD_DESTINATION_NONE = 0,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_GAIN = 1,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_SHAPE = 2,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_GAIN = 3,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_DETUNE = 4,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_NOISE_GAIN = 5,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY = 6,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_RESONANCE = 7,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_HP_FREQUENCY = 8,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_LFO_RATE = 9,
  DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME = 10
} daw_audio_synth_mod_destination;
#define DAW_AUDIO_SYNTH_MOD_DETUNE_CENTS 100.0f
#define DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES 5.0f
#define DAW_AUDIO_SYNTH_MOD_RATE_OCTAVES 4.0f

/* A note takes 1 (Poly), 4 (Mono), 2 (Stereo) or 4 (Unison) of the instrument's voices; the voice capacity counts those voices. */
typedef enum daw_audio_synth_voice_mode {
  DAW_AUDIO_SYNTH_VOICE_MODE_POLY = 0,
  DAW_AUDIO_SYNTH_VOICE_MODE_MONO = 1,
  DAW_AUDIO_SYNTH_VOICE_MODE_STEREO = 2,
  DAW_AUDIO_SYNTH_VOICE_MODE_UNISON = 3
} daw_audio_synth_voice_mode;

/* A voice at Drift 1 strays at most this far from its pitch, and its filter cutoff 0.25 octave from its own. */
#define DAW_AUDIO_SYNTH_DRIFT_MAX_CENTS 20.0f

/* This is copied by value into a prepared graph. It deliberately contains no
 * browser object, asset handle, native handle, or caller-owned memory. */
typedef struct daw_audio_instrument_state_descriptor {
  uint32_t kind;
  uint32_t version;
  uint32_t voice_capacity;
  uint32_t parameter_count;
  uint32_t parameter_targets[DAW_AUDIO_CORE_MAX_INSTRUMENT_PARAMETERS];
} daw_audio_instrument_state_descriptor;

typedef enum daw_audio_graph_edge_tap {
  DAW_AUDIO_GRAPH_EDGE_PRE_FX = 1,
  DAW_AUDIO_GRAPH_EDGE_PRE_FADER = 2,
  DAW_AUDIO_GRAPH_EDGE_POST_FADER = 3
} daw_audio_graph_edge_tap;

typedef enum daw_audio_processor_kind {
  DAW_AUDIO_PROCESSOR_KIND_UTILITY = 1,
  DAW_AUDIO_PROCESSOR_KIND_SATURATOR = 2,
  DAW_AUDIO_PROCESSOR_KIND_EQ = 3,
  DAW_AUDIO_PROCESSOR_KIND_CHORUS = 4,
  DAW_AUDIO_PROCESSOR_KIND_FLANGER = 5,
  DAW_AUDIO_PROCESSOR_KIND_PHASER = 6,
  DAW_AUDIO_PROCESSOR_KIND_TREMOLO = 7,
  DAW_AUDIO_PROCESSOR_KIND_AUTOPAN = 8,
  DAW_AUDIO_PROCESSOR_KIND_ENSEMBLE = 9,
  DAW_AUDIO_PROCESSOR_KIND_GATE = 10,
  DAW_AUDIO_PROCESSOR_KIND_COMPRESSOR = 11,
  DAW_AUDIO_PROCESSOR_KIND_LIMITER = 12,
  DAW_AUDIO_PROCESSOR_KIND_DELAY = 13,
  DAW_AUDIO_PROCESSOR_KIND_REVERB = 14,
  DAW_AUDIO_PROCESSOR_KIND_SPECTRAL = 15,
  DAW_AUDIO_PROCESSOR_KIND_AUTOFILTER = 16,
  DAW_AUDIO_PROCESSOR_KIND_LOFI = 17
} daw_audio_processor_kind;

typedef enum daw_audio_processor_parameter {
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_GAIN_DB = 1,
  /* 2 was the Utility pan; Balance is the only left/right control now and nothing is accepted at 2. */
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_PAN_RETIRED = 2,
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_BALANCE = 3,
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_WIDTH = 4,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_TIME_LEFT_MS = 5,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_FEEDBACK = 6,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_DRY_WET = 7,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_FILTER_HZ = 8,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_FILTER_WIDTH = 9,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_WET = 10,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_PRE_DELAY_MS = 11,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_LOW_CUT_HZ = 12,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_HIGH_CUT_HZ = 13,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_STEREO_WIDTH = 14,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_FREEZE = 15,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_GATE_THRESHOLD_DB = 16,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_GATE_ATTACK_MS = 17,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_GATE_RELEASE_MS = 18,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_MORPH = 19,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_BIN_SHIFT = 20,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_BLUR = 21,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_HARMONIC_PERCUSSIVE_BALANCE = 22,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_NOISE_REDUCTION = 23,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_PROFILE_LEARN = 24,
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_MIX = 25,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_FREQUENCY_HZ = 30,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_RESONANCE = 31,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_DRIVE_DB = 32,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_MIX = 33,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_ENVELOPE_AMOUNT_OCTAVES = 34,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_ENVELOPE_ATTACK_MS = 35,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_ENVELOPE_RELEASE_MS = 36,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_LFO_RATE_HZ = 37,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_LFO_DEPTH_OCTAVES = 38,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_LFO_PHASE_OFFSET = 39,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_LFO_STEREO_PHASE = 40,
  /* 41 was the Lo-Fi sample-rate ratio; the rate in Hz took id 209 and nothing is accepted at 41 any more. */
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_SAMPLE_RATE_RATIO_RETIRED = 41,
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_JITTER = 42,
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_NOISE_DB = 43,
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_MIX = 44,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_0_FREQUENCY_HZ = 45,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_0_GAIN_DB = 46,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_0_Q = 47,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_1_FREQUENCY_HZ = 48,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_1_GAIN_DB = 49,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_1_Q = 50,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_2_FREQUENCY_HZ = 51,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_2_GAIN_DB = 52,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_2_Q = 53,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_3_FREQUENCY_HZ = 54,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_3_GAIN_DB = 55,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_3_Q = 56,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_4_FREQUENCY_HZ = 57,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_4_GAIN_DB = 58,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_4_Q = 59,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_5_FREQUENCY_HZ = 60,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_5_GAIN_DB = 61,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_5_Q = 62,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_6_FREQUENCY_HZ = 63,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_6_GAIN_DB = 64,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_6_Q = 65,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_7_FREQUENCY_HZ = 66,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_7_GAIN_DB = 67,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_7_Q = 68,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_DRIVE_DB = 69,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_COLOR_FREQUENCY_HZ = 70,
  /* 71 was the Color amount; the Color shelves took ids 203..204 and nothing is accepted at 71 any more. */
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_COLOR_AMOUNT_RETIRED = 71,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_OUTPUT_DB = 72,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_DRY_WET = 73,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_DELAY_MS = 74,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_DEPTH_MS = 75,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_RATE_HZ = 76,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_FEEDBACK = 77,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_STEREO_PHASE = 78,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_MIX = 79,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_DELAY_MS = 80,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_DEPTH_MS = 81,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_RATE_HZ = 82,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_FEEDBACK = 83,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_STEREO_PHASE = 84,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_MIX = 85,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_CENTER_HZ = 86,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_DEPTH_OCTAVES = 87,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_RATE_HZ = 88,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_FEEDBACK = 89,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_STEREO_PHASE = 90,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_MIX = 91,
  DAW_AUDIO_PROCESSOR_PARAMETER_TREMOLO_RATE_HZ = 92,
  DAW_AUDIO_PROCESSOR_PARAMETER_TREMOLO_DEPTH = 93,
  DAW_AUDIO_PROCESSOR_PARAMETER_TREMOLO_SHAPE = 94,
  DAW_AUDIO_PROCESSOR_PARAMETER_TREMOLO_PHASE = 95,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOPAN_RATE_HZ = 96,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOPAN_DEPTH = 97,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOPAN_SHAPE = 98,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOPAN_PHASE = 99,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_DELAY_MS = 100,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_DEPTH_MS = 101,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_RATE_HZ = 102,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_SPREAD = 103,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_MIX = 104,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_THRESHOLD_DB = 105,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_RATIO = 106,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_ATTACK_MS = 107,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_HOLD_MS = 108,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_RELEASE_MS = 109,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_HYSTERESIS_DB = 110,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_RANGE_DB = 111,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_LINK = 113,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_SIDECHAIN_FREQUENCY_HZ = 114,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_SIDECHAIN_Q = 115,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_THRESHOLD_DB = 116,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_RATIO = 117,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_ATTACK_MS = 118,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_RELEASE_MS = 119,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_MAKEUP_DB = 120,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_OUTPUT_DB = 121,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_DRY_WET = 122,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_KNEE_DB = 123,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_SIDECHAIN_FREQUENCY_HZ = 125,
  DAW_AUDIO_PROCESSOR_PARAMETER_COMPRESSOR_SIDECHAIN_Q = 126,
  DAW_AUDIO_PROCESSOR_PARAMETER_LIMITER_CEILING = 127,
  DAW_AUDIO_PROCESSOR_PARAMETER_LIMITER_RELEASE = 128,
  DAW_AUDIO_PROCESSOR_PARAMETER_LIMITER_LINK = 130,
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_BIT_DEPTH = 131,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_DECAY_SEC = 132,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_REFLECTIONS = 133,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_REFLECTION_MOD_AMOUNT_MS = 134,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_REFLECTION_MOD_RATE_HZ = 135,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_REFLECTION_SHAPE = 136,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_DIFFUSE = 137,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_SIZE = 138,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_DIFFUSION = 139,
  /* 140 was the Reverb Density knob; Density is now a chooser that rebuilds the network. */
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_LOW_SHELF_HZ = 141,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_HIGH_SHELF_HZ = 142,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOFILTER_OUTPUT_DB = 143,
  /* Bands 8 to 15 (the second curve of the L/R and M/S modes) follow the same frequency, gain, Q order as bands 0 to 7. */
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_8_FREQUENCY_HZ = 144,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_15_Q = 167,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_SCALE = 168,
  DAW_AUDIO_PROCESSOR_PARAMETER_EQ_OUTPUT_DB = 169,
  DAW_AUDIO_PROCESSOR_PARAMETER_LIMITER_GAIN_DB = 170,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_SIDECHAIN_GAIN_DB = 171,
  DAW_AUDIO_PROCESSOR_PARAMETER_GATE_SIDECHAIN_MIX = 172,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_CHORUS_AMOUNT_MS = 173,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_CHORUS_RATE_HZ = 174,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_LOW_SHELF_DB = 175,
  DAW_AUDIO_PROCESSOR_PARAMETER_REVERB_HIGH_SHELF_DB = 176,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_SAFE_BASS_HZ = 177,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_WIDTH = 178,
  DAW_AUDIO_PROCESSOR_PARAMETER_CHORUS_OUTPUT_DB = 179,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_SAFE_BASS_HZ = 180,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_WIDTH = 181,
  DAW_AUDIO_PROCESSOR_PARAMETER_FLANGER_OUTPUT_DB = 182,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_SPREAD_OCTAVES = 183,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_BLEND = 184,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_SAFE_BASS_HZ = 185,
  DAW_AUDIO_PROCESSOR_PARAMETER_PHASER_OUTPUT_DB = 186,
  DAW_AUDIO_PROCESSOR_PARAMETER_TREMOLO_STEREO_PHASE = 187,
  DAW_AUDIO_PROCESSOR_PARAMETER_AUTOPAN_STEREO_PHASE = 188,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_FAST_DEPTH_MS = 189,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_FAST_RATE_HZ = 190,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_SAFE_BASS_HZ = 191,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_WIDTH = 192,
  DAW_AUDIO_PROCESSOR_PARAMETER_ENSEMBLE_OUTPUT_DB = 193,
  /* Delay targets 5..9 sit with the other early ids; the ones added by the rebuild start at 200 so they never meet another effect's. */
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_TIME_RIGHT_MS = 200,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_OFFSET_LEFT_PERCENT = 201,
  DAW_AUDIO_PROCESSOR_PARAMETER_DELAY_OFFSET_RIGHT_PERCENT = 202,
  /* 203..229 are shared by the Saturator, Lo-Fi and Utility rebuilds; the Saturator takes the low end. */
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_COLOR_HIGH_DB = 203,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_COLOR_LOW_DB = 204,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_COLOR_WIDTH = 205,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_BASS_THRESHOLD_DB = 206,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_WARP_DEPTH = 207,
  DAW_AUDIO_PROCESSOR_PARAMETER_SATURATOR_WARP_PERIOD = 208,
  DAW_AUDIO_PROCESSOR_PARAMETER_LOFI_SAMPLE_RATE_HZ = 209,
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_BASS_MONO_HZ = 210,
  DAW_AUDIO_PROCESSOR_PARAMETER_UTILITY_MID_SIDE = 211,
  /* Spectral targets 15..25 sit with the early ids; the ones added by the rebuild start at 230. */
  DAW_AUDIO_PROCESSOR_PARAMETER_SPECTRAL_NOISE_FLOOR_DB = 230
} daw_audio_processor_parameter;

#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_BASE DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_0_FREQUENCY_HZ
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_LAST DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_7_Q
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_STRIDE 3u
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_SECOND_BAND_TARGET_BASE DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_8_FREQUENCY_HZ
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_SECOND_BAND_TARGET_LAST DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_15_Q
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_FREQUENCY_HZ(band_index) \
  ((band_index) < 8u \
    ? DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_BASE + ((band_index) * DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_STRIDE) \
    : DAW_AUDIO_PROCESSOR_PARAMETER_EQ_SECOND_BAND_TARGET_BASE + (((band_index) - 8u) * DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_TARGET_STRIDE))
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_GAIN_DB(band_index) \
  (DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_FREQUENCY_HZ(band_index) + 1u)
#define DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_Q(band_index) \
  (DAW_AUDIO_PROCESSOR_PARAMETER_EQ_BAND_FREQUENCY_HZ(band_index) + 2u)

/* Graph descriptors are copied into an immutable prepared revision. Node and
 * edge ids are stable control-plane identifiers; process never dereferences
 * caller-owned graph memory. */
typedef struct daw_audio_graph_node_descriptor {
  uint64_t id;
  uint32_t kind;
  uint32_t input_layout;
  uint32_t output_layout;
  uint32_t input_bus;
  uint32_t latency_frames;
  uint32_t external_latency_frames;
  daw_audio_instrument_state_descriptor instrument;
  daw_audio_mixer_state mixer;
  /* Native Keep Latency: an armed or monitored source bypasses output PDC and
   * is excluded from the compensated budget. Recording clocks are unchanged. */
  uint32_t keep_latency;
} daw_audio_graph_node_descriptor;

/* A publish that keeps an edge's route (its source, target, and tap or keyed
 * processor) and changes its gain moves the gain there over the plan's fade. */
typedef struct daw_audio_graph_edge_descriptor {
  uint64_t id;
  uint64_t from_node_id;
  uint64_t to_node_id;
  uint64_t target_processor_id;
  float gain;
  uint32_t tap;
  uint32_t sidechain;
  uint32_t pdc_delay_frames;
} daw_audio_graph_edge_descriptor;

/* State bytes use the generated, little-endian processor protocol. They are
 * decoded field-by-field during prepare; callers must not pass packed structs. */
typedef struct daw_audio_processor_descriptor {
  uint64_t node_id;
  uint64_t instance_id;
  uint32_t kind;
  uint32_t state_version;
  uint32_t state_size;
  uint32_t bypassed;
  uint32_t input_layout;
  uint32_t output_layout;
  uint32_t latency_frames;
  uint32_t tail_frames;
  uint32_t parameter_count;
  const uint32_t *parameter_targets;
  const uint8_t *state;
} daw_audio_processor_descriptor;

typedef struct daw_audio_processor_state_patch {
  uint32_t graph_revision;
  uint64_t node_id;
  uint64_t instance_id;
  uint32_t kind;
  uint32_t state_version;
  uint32_t state_size;
  uint32_t bypassed;
  uint32_t input_layout;
  uint32_t output_layout;
  uint32_t parameter_count;
  uint32_t latency_frames;
  uint32_t tail_frames;
  const uint32_t *parameter_targets;
  const uint8_t *state;
} daw_audio_processor_state_patch;

typedef struct daw_audio_graph_prepare_request {
  uint32_t abi_version;
  uint32_t graph_revision;
  uint32_t node_count;
  uint32_t edge_count;
  uint32_t processor_count;
  uint32_t reserved0;
  const daw_audio_graph_node_descriptor *nodes;
  const daw_audio_graph_edge_descriptor *edges;
  const daw_audio_processor_descriptor *processors;
} daw_audio_graph_prepare_request;

/* A parameter block addresses one prepared processor and uses one scalar or
 * one a-rate value array per declared parameter target. Values are laid out
 * parameter-major: values[parameter * frame_count + frame]. */
typedef struct daw_audio_processor_parameter_block {
  uint64_t processor_instance_id;
  uint32_t frame_count;
  uint32_t parameter_count;
  const uint32_t *parameter_targets;
  const float *values;
} daw_audio_processor_parameter_block;

/* Events override the addressed parameter from frame_offset through the end
 * of the current block. Events must be ordered by nondecreasing offset. */
typedef struct daw_audio_processor_event {
  uint64_t processor_instance_id;
  uint32_t parameter_target;
  uint32_t frame_offset;
  float value;
} daw_audio_processor_event;

typedef struct daw_audio_core_process_block {
  uint32_t abi_version;
  uint32_t frame_count;
  uint32_t channel_count;
  uint32_t input_bus_count;
  const float *const *inputs;
  float *const *outputs;
  uint32_t graph_revision;
  uint32_t parameter_block_count;
  const daw_audio_processor_parameter_block *parameter_blocks;
  uint32_t event_count;
  const daw_audio_processor_event *events;
  uint32_t transport_epoch;
  uint32_t instrument_event_count;
  const struct daw_audio_instrument_event *instrument_events;
} daw_audio_core_process_block;

typedef enum daw_audio_utility_input_mode {
  DAW_AUDIO_UTILITY_INPUT_MODE_STEREO = 0,
  DAW_AUDIO_UTILITY_INPUT_MODE_MONO_SUM = 1
} daw_audio_utility_input_mode;

typedef enum daw_audio_utility_matrix {
  DAW_AUDIO_UTILITY_MATRIX_STEREO = 0,
  DAW_AUDIO_UTILITY_MATRIX_MID_SIDE_ENCODE = 1,
  DAW_AUDIO_UTILITY_MATRIX_MID_SIDE_DECODE = 2
} daw_audio_utility_matrix;

/* Both passes the channels, Left and Right play that channel on both outputs (and disable width), Swap exchanges them. */
typedef enum daw_audio_utility_channel_mode {
  DAW_AUDIO_UTILITY_CHANNEL_MODE_BOTH = 0,
  DAW_AUDIO_UTILITY_CHANNEL_MODE_LEFT = 1,
  DAW_AUDIO_UTILITY_CHANNEL_MODE_RIGHT = 2,
  DAW_AUDIO_UTILITY_CHANNEL_MODE_SWAP = 3
} daw_audio_utility_channel_mode;

/* Stereo scales the side by width; Mid/Side scales mid or side by mid_side (-1 is mono, 0 is as played, 1 is side only). */
typedef enum daw_audio_utility_width_mode {
  DAW_AUDIO_UTILITY_WIDTH_MODE_STEREO = 0,
  DAW_AUDIO_UTILITY_WIDTH_MODE_MID_SIDE = 1
} daw_audio_utility_width_mode;

/* The gain is minus infinity at or below DAW_AUDIO_CORE_UTILITY_GAIN_DB_MIN. bass_mono_hz is read only when bass_mono is on. */
typedef struct daw_audio_utility_state {
  uint32_t enabled;
  float gain_db;
  uint32_t phase_left;
  uint32_t phase_right;
  uint32_t input_mode;
  float balance;
  float width;
  uint32_t matrix;
  uint32_t channel_mode;
  uint32_t dc_block;
  uint32_t mute;
  uint32_t width_mode;
  float mid_side;
  uint32_t bass_mono;
  float bass_mono_hz;
  uint32_t bass_mono_audition;
} daw_audio_utility_state;

/* Every curve has slope one at the origin and an asymptote near one. Soft is tanh, Medium the cubic that reaches its rail with
 * zero slope, Hard an arctangent, Clip (Live's Digital Clip) a hard clamp at one, Analog a clamp with a rounded knee, Sine a
 * clamped sine, Bass a rounded knee whose threshold is a control, Fold a sine that folds past one and Warp a tanh with a
 * superimposed sine (Depth and Period). */
typedef enum daw_audio_saturator_curve {
  DAW_AUDIO_SATURATOR_CURVE_SOFT = 0,
  DAW_AUDIO_SATURATOR_CURVE_MEDIUM = 1,
  DAW_AUDIO_SATURATOR_CURVE_HARD = 2,
  DAW_AUDIO_SATURATOR_CURVE_CLIP = 3,
  DAW_AUDIO_SATURATOR_CURVE_ANALOG = 4,
  DAW_AUDIO_SATURATOR_CURVE_SINE = 5,
  DAW_AUDIO_SATURATOR_CURVE_BASS = 6,
  DAW_AUDIO_SATURATOR_CURVE_FOLD = 7,
  DAW_AUDIO_SATURATOR_CURVE_WARP = 8
} daw_audio_saturator_curve;

typedef enum daw_audio_saturator_post_clip {
  DAW_AUDIO_SATURATOR_POST_CLIP_OFF = 0,
  DAW_AUDIO_SATURATOR_POST_CLIP_SOFT = 1,
  DAW_AUDIO_SATURATOR_POST_CLIP_HARD = 2
} daw_audio_saturator_post_clip;

/* Color is a pre-EQ (a low and a high shelf around the frequency; width sets their Q) before the curve and its exact inverse after it. */
typedef struct daw_audio_saturator_state {
  uint32_t enabled;
  uint32_t hi_quality;
  uint32_t curve;
  uint32_t color;
  uint32_t post_clip;
  float drive_db;
  float output_db;
  float dry_wet;
  float color_frequency_hz;
  float color_width;
  float color_low_db;
  float color_high_db;
  float bass_threshold_db;
  float warp_depth;
  float warp_period;
} daw_audio_saturator_state;

typedef enum daw_audio_eq_band_type {
  DAW_AUDIO_EQ_BAND_LOWPASS = 0,
  DAW_AUDIO_EQ_BAND_HIGHPASS = 1,
  DAW_AUDIO_EQ_BAND_BANDPASS = 2,
  DAW_AUDIO_EQ_BAND_LOWSHELF = 3,
  DAW_AUDIO_EQ_BAND_HIGHSHELF = 4,
  DAW_AUDIO_EQ_BAND_PEAKING = 5,
  DAW_AUDIO_EQ_BAND_NOTCH = 6,
  DAW_AUDIO_EQ_BAND_ALLPASS = 7,
  /* 48 dB/oct (8th-order Butterworth) variants of the 12 dB/oct LOWPASS (High cut) and HIGHPASS (Low cut). */
  DAW_AUDIO_EQ_BAND_LOWPASS_48 = 8,
  DAW_AUDIO_EQ_BAND_HIGHPASS_48 = 9
} daw_audio_eq_band_type;

typedef enum daw_audio_eq_mode {
  DAW_AUDIO_EQ_MODE_STEREO = 0,
  /* Legacy "sum to mono": the sum of both channels through the first curve on both outputs. */
  DAW_AUDIO_EQ_MODE_MONO = 1,
  DAW_AUDIO_EQ_MODE_LEFT_RIGHT = 2,
  DAW_AUDIO_EQ_MODE_MID_SIDE = 3
} daw_audio_eq_mode;

#define DAW_AUDIO_CORE_EQ_BAND_COUNT 16u
#define DAW_AUDIO_CORE_EQ_BANDS_PER_CURVE 8u
/* Latency of the Hi-Quality half-band oversampler: the low-frequency group delay of its up + down round trip. */
#define DAW_AUDIO_CORE_EQ_HIGH_QUALITY_LATENCY_FRAMES 3u
#define DAW_AUDIO_CORE_EQ_SCALE_MAX 2.0F
#define DAW_AUDIO_CORE_EQ_OUTPUT_DB_MAX 12.0F

typedef struct daw_audio_eq_band_state {
  uint32_t enabled;
  uint32_t type;
  float frequency_hz;
  float gain_db;
  float q;
  uint32_t reserved;
} daw_audio_eq_band_state;

/* EQ Eight: two curves of eight bands. Bands 0 to 7 are the only curve in Stereo and Mono, the left (or mid) curve
 * in L/R (M/S); bands 8 to 15 are the right (or side) curve. Scale multiplies every band gain, output_db is the
 * final gain, adaptive_q widens or narrows Q with the band gain, high_quality runs the bands at twice the rate. */
typedef struct daw_audio_eq_state {
  uint32_t enabled;
  uint32_t mode;
  uint32_t adaptive_q;
  uint32_t high_quality;
  float scale;
  float output_db;
  daw_audio_eq_band_state bands[16];
} daw_audio_eq_state;

/* Chorus and Flanger. mode: Chorus 0 Chorus, 1 Vibrato, 2 Vintage; Flanger 0 Flanger, 1 Through-zero (declares
 * the dry-path delay as latency). waveform is a dsp::lfoShape index (0 sine ... 6 wander). */
typedef struct daw_audio_delay_modulation_state {
  uint32_t enabled;
  uint32_t mode;
  uint32_t waveform;
  uint32_t safe_bass;
  float delay_ms;
  float depth_ms;
  float rate_hz;
  float feedback;
  float stereo_phase;
  float mix;
  float safe_bass_hz;
  float width;
  float output_db;
} daw_audio_delay_modulation_state;

typedef struct daw_audio_phaser_state {
  uint32_t enabled;
  uint32_t stages;
  uint32_t waveform;
  uint32_t safe_bass;
  float center_hz;
  float depth_octaves;
  float rate_hz;
  float feedback;
  float stereo_phase;
  float mix;
  float spread_octaves;
  float blend;
  float safe_bass_hz;
  float output_db;
} daw_audio_phaser_state;

/* Tremolo and Auto Pan. phase offsets both channels' LFOs, stereo_phase the right one only. */
typedef struct daw_audio_amplitude_modulation_state {
  uint32_t enabled;
  uint32_t waveform;
  uint32_t sync;
  uint32_t division;
  uint32_t invert;
  float rate_hz;
  float depth;
  float shape;
  float phase;
  float stereo_phase;
} daw_audio_amplitude_modulation_state;

typedef struct daw_audio_ensemble_state {
  uint32_t enabled;
  uint32_t voices;
  uint32_t waveform;
  uint32_t safe_bass;
  float delay_ms;
  float depth_ms;
  float rate_hz;
  float spread;
  float mix;
  float fast_depth_ms;
  float fast_rate_hz;
  float safe_bass_hz;
  float width;
  float output_db;
} daw_audio_ensemble_state;

typedef struct daw_audio_gate_state {
  uint32_t enabled;
  uint32_t mode;
  float threshold_db;
  float ratio;
  float attack_ms;
  float hold_ms;
  float release_ms;
  float hysteresis_db;
  float range_db;
  float lookahead_ms;
  uint32_t detector;
  float link;
  uint32_t sidechain_enabled;
  float sidechain_frequency_hz;
  float sidechain_q;
  uint32_t flip;
  uint32_t sidechain_filter_type;
  float sidechain_gain_db;
  float sidechain_mix;
} daw_audio_gate_state;

typedef struct daw_audio_compressor_state {
  uint32_t enabled;
  float threshold_db;
  float ratio;
  float attack_ms;
  float release_ms;
  uint32_t auto_release;
  float makeup_db;
  float output_db;
  float dry_wet;
  float knee_db;
  float lookahead_ms;
  uint32_t detector_mode;
  uint32_t dynamics_mode;
  uint32_t envelope_curve;
  uint32_t sidechain_enabled;
  uint32_t sidechain_filter_type;
  float sidechain_frequency_hz;
  float sidechain_q;
  uint32_t auto_makeup;
} daw_audio_compressor_state;

typedef struct daw_audio_limiter_state {
  uint32_t enabled;
  float ceiling_dbtp;
  float release_ms;
  float lookahead_ms;
  float link;
  uint32_t auto_release;
  float gain_db;
} daw_audio_limiter_state;

typedef enum daw_audio_delay_smoothing {
  DAW_AUDIO_DELAY_SMOOTHING_REPITCH = 0,
  DAW_AUDIO_DELAY_SMOOTHING_FADE = 1,
  DAW_AUDIO_DELAY_SMOOTHING_JUMP = 2
} daw_audio_delay_smoothing;

/* Each channel has its own time: a free time in milliseconds, or a sync division (0..5 = 1/32 .. 1/1) with a feel (0 straight,
 * 1 dotted, 2 triplet) and an offset in percent of the synced time. The core resolves sync against the transport tempo. With
 * link set the right channel follows the left channel's time. */
typedef struct daw_audio_delay_state {
  uint32_t enabled;
  uint32_t link;
  uint32_t ping_pong;
  uint32_t freeze;
  uint32_t filter_enabled;
  uint32_t smoothing;
  uint32_t sync_left;
  uint32_t sync_right;
  uint32_t division_left;
  uint32_t division_right;
  uint32_t feel_left;
  uint32_t feel_right;
  float time_left_ms;
  float time_right_ms;
  float offset_left_percent;
  float offset_right_percent;
  float feedback;
  float dry_wet;
  float filter_hz;
  float filter_width;
} daw_audio_delay_state;

typedef enum daw_audio_reverb_density {
  DAW_AUDIO_REVERB_DENSITY_SPARSE = 0,
  DAW_AUDIO_REVERB_DENSITY_LOW = 1,
  DAW_AUDIO_REVERB_DENSITY_MID = 2,
  DAW_AUDIO_REVERB_DENSITY_HIGH = 3
} daw_audio_reverb_density;

typedef enum daw_audio_reverb_smooth {
  DAW_AUDIO_REVERB_SMOOTH_NONE = 0,
  DAW_AUDIO_REVERB_SMOOTH_SLOW = 1,
  DAW_AUDIO_REVERB_SMOOTH_FAST = 2
} daw_audio_reverb_smooth;

/* Deterministic feedback-delay-network reverb shared by native, Wasm, and
 * browser AudioWorklet processing. stereo_width is the Stereo angle in degrees. */
typedef struct daw_audio_reverb_state {
  uint32_t enabled;
  float wet;
  float decay_sec;
  float pre_delay_ms;
  float reflections;
  uint32_t reflection_spin;
  float reflection_mod_amount_ms;
  float reflection_mod_rate_hz;
  float reflection_shape;
  float diffuse;
  float size;
  float diffusion;
  uint32_t density;
  float low_cut_hz;
  float high_cut_hz;
  float low_shelf_hz;
  float high_shelf_hz;
  float stereo_width;
  uint32_t smooth;
  uint32_t freeze;
  uint32_t flat;
  uint32_t cut;
  uint32_t chorus;
  float chorus_amount_ms;
  float chorus_rate_hz;
  uint32_t low_shelf_on;
  uint32_t high_shelf_on;
  float low_shelf_db;
  float high_shelf_db;
  uint32_t low_cut_on;
  uint32_t high_cut_on;
} daw_audio_reverb_state;

typedef enum daw_audio_spectral_mode {
  DAW_AUDIO_SPECTRAL_MODE_FREEZE = 0,
  DAW_AUDIO_SPECTRAL_MODE_GATE = 1,
  DAW_AUDIO_SPECTRAL_MODE_MORPH = 2,
  DAW_AUDIO_SPECTRAL_MODE_SHIFT_BLUR = 3,
  DAW_AUDIO_SPECTRAL_MODE_HPSS = 4,
  DAW_AUDIO_SPECTRAL_MODE_NOISE_REDUCE = 5
} daw_audio_spectral_mode;

typedef struct daw_audio_spectral_state {
  uint32_t enabled;
  uint32_t fft_size;
  uint32_t overlap;
  uint32_t mode;
  float freeze;
  float gate_threshold_db;
  float gate_attack_ms;
  float gate_release_ms;
  float morph;
  float bin_shift;
  float blur;
  float harmonic_percussive_balance;
  float noise_reduction;
  float profile_learn;
  float mix;
  float noise_floor_db;
} daw_audio_spectral_state;

typedef enum daw_audio_autofilter_mode {
  DAW_AUDIO_AUTOFILTER_MODE_LOWPASS = 0,
  DAW_AUDIO_AUTOFILTER_MODE_HIGHPASS = 1,
  DAW_AUDIO_AUTOFILTER_MODE_BANDPASS = 2,
  DAW_AUDIO_AUTOFILTER_MODE_NOTCH = 3,
  DAW_AUDIO_AUTOFILTER_MODE_PEAK = 4
} daw_audio_autofilter_mode;

/* Discrete settings are u32; the LFO waveform is 0 sine, 1 triangle, 2 saw down, 3 saw up, 4 square, 5 sample and hold;
 * lfo_stereo_mode is 0 phase offset, 1 rate spin; slope is 0 for 12 dB and 1 for 24 dB per octave; lfo_division indexes
 * the 16 tempo-sync lengths. hi_quality runs drive, filter and clip at twice the rate and adds 63 frames of latency. */
typedef struct daw_audio_autofilter_state {
  uint32_t enabled;
  uint32_t mode;
  uint32_t hi_quality;
  float frequency_hz;
  float resonance;
  float drive_db;
  float mix;
  float envelope_amount_octaves;
  float envelope_attack_ms;
  float envelope_release_ms;
  uint32_t lfo_waveform;
  float lfo_rate_hz;
  float lfo_depth_octaves;
  float lfo_phase_offset;
  float lfo_stereo_phase;
  uint32_t slope;
  float output_db;
  uint32_t clip;
  uint32_t envelope_hold;
  uint32_t envelope_link;
  uint32_t lfo_sync;
  uint32_t lfo_division;
  uint32_t lfo_stereo_mode;
} daw_audio_autofilter_state;

typedef enum daw_audio_lofi_quantization {
  DAW_AUDIO_LOFI_QUANTIZATION_ROUND = 0,
  DAW_AUDIO_LOFI_QUANTIZATION_FLOOR = 1,
  DAW_AUDIO_LOFI_QUANTIZATION_TRUNCATE = 2
} daw_audio_lofi_quantization;

typedef enum daw_audio_lofi_dither {
  DAW_AUDIO_LOFI_DITHER_OFF = 0,
  DAW_AUDIO_LOFI_DITHER_RECTANGULAR = 1,
  DAW_AUDIO_LOFI_DITHER_TRIANGULAR = 2
} daw_audio_lofi_dither;

/* The rate is in Hz, so the same setting sounds the same at every host rate; a rate at or above the host's passes every sample.
 * pre_filter band-limits the input to the reduced rate before it is held (no aliasing), post_filter smooths the held steps, and
 * dc_correction centres the Floor quantizer (its error averages minus half an LSB). sub_sample_clock holds the input as it was when the rate clock
 * fired, between two host frames. Clipping at one applies only when the bit depth is under 24 or the rate is reduced. */
typedef struct daw_audio_lofi_state {
  uint32_t enabled;
  uint32_t bit_depth;
  float sample_rate_hz;
  float jitter;
  float noise_db;
  uint32_t quantization;
  uint32_t dither;
  float mix;
  uint32_t seed;
  uint32_t pre_filter;
  uint32_t post_filter;
  uint32_t dc_correction;
  uint32_t sub_sample_clock;
} daw_audio_lofi_state;

typedef struct daw_audio_asset_descriptor {
  uint32_t abi_version;
  uint32_t revision;
  uint64_t byte_length;
  uint64_t content_hash_prefix;
  uint32_t frame_count;
  uint32_t sample_rate_hz;
  uint32_t channel_count;
  const float *const *planes;
} daw_audio_asset_descriptor;

/* File-backed assets use the same handle/lifetime rules as legacy assets but
 * retain their full source length in 64-bit frame arithmetic. The caller
 * owns the mapped storage and must keep all planes readable until release. */
typedef struct daw_audio_mapped_asset_descriptor {
  uint32_t abi_version;
  uint32_t revision;
  uint64_t byte_length;
  uint64_t content_hash_prefix;
  uint64_t frame_count;
  uint32_t sample_rate_hz;
  uint32_t channel_count;
  const float *const *planes;
} daw_audio_mapped_asset_descriptor;

/* Paged assets retain logical duration independently from resident storage.
 * The page pool is global to a core and is configured once on its control
 * thread. Published resident page contents are immutable until an unpinned
 * slot is replaced by another control-thread write. */
typedef struct daw_audio_paged_asset_config {
  uint32_t abi_version;
  uint32_t page_frames;
  uint32_t slot_count;
  uint32_t max_channels;
} daw_audio_paged_asset_config;

typedef struct daw_audio_paged_asset_descriptor {
  uint32_t abi_version;
  uint32_t revision;
  uint64_t byte_length;
  uint64_t content_hash_prefix;
  uint64_t frame_count;
  uint32_t sample_rate_hz;
  uint32_t channel_count;
} daw_audio_paged_asset_descriptor;

typedef struct daw_audio_paged_asset_page_write {
  uint32_t abi_version;
  daw_audio_asset_handle asset;
  uint64_t page_index;
  uint32_t valid_frames;
  uint32_t channel_count;
  const float *const *planes;
} daw_audio_paged_asset_page_write;

typedef struct daw_audio_paged_asset_prepare_request {
  uint32_t abi_version;
  daw_audio_asset_handle asset;
  uint64_t source_offset_frame;
  uint64_t source_frame_count;
  uint32_t interpolation_guard_frames;
  uint32_t reserved;
} daw_audio_paged_asset_prepare_request;

typedef struct daw_audio_paged_sample_source_event {
  uint32_t abi_version;
  uint32_t epoch;
  uint64_t sequence;
  uint64_t source_node_id;
  daw_audio_paged_preparation_handle preparation;
  int64_t start_frame;
  int64_t stop_frame;
  uint64_t source_offset_frame;
  uint64_t source_frame_count;
  float source_offset_fraction;
  float gain;
  int64_t fade_in_start_frame;
  int64_t fade_in_end_frame;
  int64_t fade_out_start_frame;
  int64_t fade_out_end_frame;
  float fade_in_curve;
  float fade_in_curve_position;
  float fade_out_curve;
  float fade_out_curve_position;
  /* Asset frames read per output frame, times the asset-to-session rate ratio. Re-Pitch warp plays a clip at
   * project tempo / source tempo; 1 plays the asset at its own speed. */
  double playback_rate;
} daw_audio_paged_sample_source_event;

typedef struct daw_audio_sample_source_replacement_event {
  uint32_t abi_version;
  uint32_t kind;
  uint32_t epoch;
  uint32_t reserved;
  uint64_t sequence;
  uint64_t source_node_id;
  daw_audio_asset_handle asset;
  daw_audio_paged_preparation_handle preparation;
  int64_t start_frame;
  int64_t stop_frame;
  uint64_t source_offset_frame;
  uint64_t source_frame_count;
  float gain;
  int64_t fade_in_start_frame;
  int64_t fade_in_end_frame;
  int64_t fade_out_start_frame;
  int64_t fade_out_end_frame;
  float source_offset_fraction;
  float fade_in_curve;
  float fade_in_curve_position;
  float fade_out_curve;
  float fade_out_curve_position;
  double playback_rate;
} daw_audio_sample_source_replacement_event;

typedef struct daw_audio_transport_state {
  uint32_t epoch;
  uint32_t running;
  int64_t frame;
  double tempo_bpm;
  uint32_t time_signature_numerator;
  uint32_t time_signature_denominator;
  uint32_t cycle_active;
  int64_t cycle_start_frame;
  int64_t cycle_end_frame;
} daw_audio_transport_state;

/* Fixed sample-frame commands. note_id is a control-plane identity, never a
 * runtime handle. Equal frame offsets retain the caller-provided sequence. */
typedef enum daw_audio_instrument_event_type {
  DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON = 1,
  DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF = 2,
  DAW_AUDIO_INSTRUMENT_EVENT_SUSTAIN = 3,
  DAW_AUDIO_INSTRUMENT_EVENT_EXPRESSION = 4,
  /* parameter_target uses the note field; this avoids widening the fixed
   * sample-frame command while retaining separate note IDs and targets. */
  DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER = 5,
  /* Expression for a synth. note_id 0 sets the instrument-wide value, any other note_id sets the value of the voices of that note (MPE; a
   * note that is not sounding ignores it). value: pitch bend -1 to 1 (a full bend moves pitch_bend_range semitones), the others 0 to 1.
   * Release and all-sound-off return all four to 0. */
  DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND = 6,
  DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL = 7,
  DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE = 8,
  DAW_AUDIO_INSTRUMENT_EVENT_SLIDE = 9
} daw_audio_instrument_event_type;

typedef struct daw_audio_instrument_event {
  uint64_t node_id;
  uint64_t note_id;
  uint64_t sequence;
  uint32_t epoch;
  uint32_t frame_offset;
  uint32_t type;
  uint32_t channel;
  uint32_t note;
  float value;
} daw_audio_instrument_event;

typedef struct daw_audio_sample_source_event {
  uint32_t abi_version;
  uint32_t epoch;
  uint64_t sequence;
  uint64_t source_node_id;
  daw_audio_asset_handle asset;
  int64_t start_frame;
  int64_t stop_frame;
  uint64_t source_offset_frame;
  uint64_t source_frame_count;
  float gain;
  int64_t fade_in_start_frame;
  int64_t fade_in_end_frame;
  int64_t fade_out_start_frame;
  int64_t fade_out_end_frame;
  float source_offset_fraction;
  float fade_in_curve;
  float fade_in_curve_position;
  float fade_out_curve;
  float fade_out_curve_position;
  /* Asset frames read per output frame, times the asset-to-session rate ratio. Re-Pitch warp plays a clip at
   * project tempo / source tempo; 1 plays the asset at its own speed. Within [1/16, 16]. */
  double playback_rate;
} daw_audio_sample_source_event;

uint32_t daw_audio_core_get_abi_version(void);

daw_audio_core_result daw_audio_core_create(
  const daw_audio_core_config *config,
  daw_audio_core_handle *out_core);
void daw_audio_core_destroy(daw_audio_core_handle core);

#define DAW_AUDIO_CORE_DEVICE_TAP_MAX_STAGES 16u
#define DAW_AUDIO_CORE_DEVICE_TAP_MAX_PLAYHEADS 8u

/* What the core measured of one chain stage in the last block of the selected node. Mean squares are over the block's
 * frames per channel. instance_id is the processor's instance, 0 for a stage the host renders (a plug-in); stage_index is the
 * stage's place in the node's chain. gain_reduction_db is the most a gate, compressor or limiter took off in the block
 * (0 or above), and 0 for every other stage. */
typedef struct daw_audio_device_stage_levels {
  uint64_t instance_id;
  uint32_t stage_index;
  uint32_t kind;
  float input_mean_square[2];
  float output_mean_square[2];
  float input_peak[2];
  float output_peak[2];
  float gain_reduction_db;
  uint32_t reserved;
} daw_audio_device_stage_levels;

/* One block of the selected node. node_id is 0 while nothing is selected or the selected node is not in the graph. An
 * instrument node also reports its sounding voices, the notes struck in the block (bit n of note_on_bits is note n) and, for
 * a sampler or drum rack, where each sounding voice stands in its sample as a fraction of the source. */
typedef struct daw_audio_device_tap_block {
  uint64_t node_id;
  uint32_t frame_count;
  uint32_t stage_count;
  daw_audio_device_stage_levels stages[DAW_AUDIO_CORE_DEVICE_TAP_MAX_STAGES];
  uint32_t active_voices;
  uint32_t note_on_bits[4];
  uint32_t playhead_count;
  float playheads[DAW_AUDIO_CORE_DEVICE_TAP_MAX_PLAYHEADS];
} daw_audio_device_tap_block;

/* Selects the node whose chain the core measures; 0 stops measuring. Control thread. */
daw_audio_core_result daw_audio_core_set_device_tap_node(daw_audio_core_handle core, uint64_t node_id);
/* The core's own block, rewritten by every process call. Read it from the thread that processes, after process returned. */
const daw_audio_device_tap_block *daw_audio_core_device_tap(daw_audio_core_handle core);

#define DAW_AUDIO_CORE_METER_MAX_NODES 64u

/* What the core measured of one live node's output (after its fader, mute and solo) in the last block. Mean square is over
 * the block's frames per channel; peak is the largest absolute sample. */
typedef struct daw_audio_meter_entry {
  uint64_t node_id;
  float mean_square[2];
  float peak[2];
} daw_audio_meter_entry;

/* One block of every live node of the published graph, the master included, in the graph's node order. entry_count is 0 while
 * meters are disabled or no graph renders. */
typedef struct daw_audio_meter_block {
  uint32_t frame_count;
  uint32_t entry_count;
  daw_audio_meter_entry entries[DAW_AUDIO_CORE_METER_MAX_NODES];
} daw_audio_meter_block;

/* Turns the output meter on or off; the first block rendered after off clears the block. Control thread. */
daw_audio_core_result daw_audio_core_set_meters_enabled(daw_audio_core_handle core, uint32_t enabled);
/* The core's own block, rewritten by every process call. Read it from the thread that processes, after process returned. */
const daw_audio_meter_block *daw_audio_core_meters(daw_audio_core_handle core);

daw_audio_core_result daw_audio_core_prepare(
  daw_audio_core_handle core,
  const daw_audio_core_prepare_request *request);
daw_audio_core_result daw_audio_core_prepare_graph(
  daw_audio_core_handle core,
  const daw_audio_graph_prepare_request *request);
/* Parses the same bounded portable graph envelope used by the Wasm bridge,
 * then prepares it on a native core. This is a control-thread API; process
 * never reads the caller-owned byte buffer. */
daw_audio_core_result daw_audio_core_prepare_graph_bytes(
  daw_audio_core_handle core,
  const uint8_t *graph_bytes,
  uint32_t graph_byte_count);
daw_audio_core_graph_validation_diagnostic daw_audio_core_get_graph_validation_diagnostic(
  daw_audio_core_handle core);
daw_audio_core_result daw_audio_core_publish(
  daw_audio_core_handle core,
  uint32_t expected_revision);

/* Discards an unpublished graph revision without changing the published
 * graph. This is required when a same-core preparation is rolled back. */
daw_audio_core_result daw_audio_core_cancel_prepared_graph(
  daw_audio_core_handle core,
  uint32_t expected_revision);
uint32_t daw_audio_core_prepared_graph_continuity(
  daw_audio_core_handle core);
daw_audio_core_result daw_audio_core_stage_processor_state_patch(
  daw_audio_core_handle core,
  const daw_audio_processor_state_patch *patch);
daw_audio_core_result daw_audio_core_apply_staged_processor_state_patch(
  daw_audio_core_handle core);
daw_audio_core_result daw_audio_core_cancel_staged_processor_state_patch(
  daw_audio_core_handle core);
/* Control thread. Makes the runtime slots of plans published over on this core
 * reusable once the render epoch they retired in has completed; each reused slot
 * gets a new generation, so a stale plan can never name it again. Returns the
 * number of slots made reusable. */
uint32_t daw_audio_core_reclaim_retired_runtime(
  daw_audio_core_handle core);
daw_audio_core_result daw_audio_core_configure_utility(
  daw_audio_core_handle core,
  const daw_audio_utility_state *state);
/* Admission checks immutable published graph metadata only. Does not inspect or
 * mutate live voices; call on the control thread while publication is stable. */
daw_audio_core_result daw_audio_core_validate_instrument_target(
  daw_audio_core_handle core,
  const daw_audio_instrument_event *event);
/* Render thread, immediately after process. UINT32_MAX means no individual
 * instrument rejection (for example, a retryable block/processor failure). */
uint32_t daw_audio_core_rejected_instrument_event_index(daw_audio_core_handle core);
daw_audio_core_result daw_audio_core_process(
  daw_audio_core_handle core,
  const daw_audio_core_process_block *block);
/* Render thread. One transactional validation pass excludes individually invalid
 * instrument events in order, then renders the accepted subset in this block.
 * rejected_events must hold MAX_INSTRUMENT_EVENTS bytes; each call clears it.
 * Inspect it only after OK; block-wide failures remain retryable. The strict
 * process entry point above retains its all-or-nothing contract. */
daw_audio_core_result daw_audio_core_process_valid_instrument_events(
  daw_audio_core_handle core,
  const daw_audio_core_process_block *block,
  uint8_t *rejected_events);
daw_audio_core_result daw_audio_core_set_transport(
  daw_audio_core_handle core,
  const daw_audio_transport_state *state);
daw_audio_core_result daw_audio_core_configure_synth(
  daw_audio_core_handle core,
  uint64_t node_id,
  const daw_audio_synth_state *state);
daw_audio_core_result daw_audio_core_configure_sampler(
  daw_audio_core_handle core,
  uint64_t node_id,
  const daw_audio_sampler_state *state,
  const daw_audio_sample_zone *zones);
daw_audio_core_result daw_audio_core_configure_granular(
  daw_audio_core_handle core,
  uint64_t node_id,
  const daw_audio_granular_state *state);
daw_audio_core_result daw_audio_core_schedule_sample_source(
  daw_audio_core_handle core,
  const daw_audio_sample_source_event *event);
daw_audio_core_result daw_audio_core_replace_sample_sources(
  daw_audio_core_handle core,
  uint32_t revision,
  uint32_t epoch,
  const daw_audio_sample_source_replacement_event *events,
  uint32_t event_count);
daw_audio_core_result daw_audio_core_configure_paged_assets(
  daw_audio_core_handle core,
  const daw_audio_paged_asset_config *config);
daw_audio_core_result daw_audio_core_create_paged_asset(
  daw_audio_core_handle core,
  const daw_audio_paged_asset_descriptor *descriptor,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_write_paged_asset_page(
  daw_audio_core_handle core,
  const daw_audio_paged_asset_page_write *write);
daw_audio_core_result daw_audio_core_prepare_paged_asset(
  daw_audio_core_handle core,
  const daw_audio_paged_asset_prepare_request *request,
  daw_audio_paged_preparation_handle *out_preparation,
  uint64_t *out_first_missing_page);
daw_audio_core_result daw_audio_core_schedule_prepared_sample_source(
  daw_audio_core_handle core,
  const daw_audio_paged_sample_source_event *event);
daw_audio_core_result daw_audio_core_release_paged_preparation(
  daw_audio_core_handle core,
  daw_audio_paged_preparation_handle preparation);
daw_audio_core_result daw_audio_core_trim_paged_asset(
  daw_audio_core_handle core,
  daw_audio_asset_handle asset,
  uint64_t first_page,
  uint32_t page_count);
uint32_t daw_audio_core_get_paged_sub_abi_version(void);

/* Bounded recording capture C ABI. pcm_block is channel-major and each
 * provided plane must contain frame_count samples. The caller retains input
 * ownership. A queued output block remains valid until release_block. */
daw_audio_core_result daw_audio_recording_capture_create(
  const daw_audio_recording_capture_config *config,
  daw_audio_core_handle *out_capture);
void daw_audio_recording_capture_destroy(daw_audio_core_handle capture);
daw_audio_core_result daw_audio_recording_capture_process(
  daw_audio_core_handle capture,
  const float *const *inputs,
  uint32_t input_channel_count,
  uint32_t frame_count,
  int64_t start_frame);
/* Optional monitoring output is the same mapped/gained/polarity-processed
 * signal written to capture. It is produced for every input frame, independent
 * of punch boundaries; capture ownership and overflow behavior are unchanged. */
daw_audio_core_result daw_audio_recording_capture_process_monitor(
  daw_audio_core_handle capture,
  const float *const *inputs,
  uint32_t input_channel_count,
  float *const *monitor_outputs,
  uint32_t monitor_channel_count,
  uint32_t frame_count,
  int64_t start_frame);
daw_audio_core_result daw_audio_recording_capture_dequeue(
  daw_audio_core_handle capture,
  daw_audio_recording_capture_block *out_block);
daw_audio_core_result daw_audio_recording_capture_release_block(
  daw_audio_core_handle capture,
  uint32_t block_id);
daw_audio_core_result daw_audio_recording_capture_finalize(
  daw_audio_core_handle capture,
  int64_t stop_frame);
daw_audio_core_result daw_audio_recording_capture_cancel(
  daw_audio_core_handle capture);
daw_audio_core_result daw_audio_recording_capture_get_diagnostics(
  daw_audio_core_handle capture,
  daw_audio_recording_capture_diagnostics *out_diagnostics);

/* Fixed-memory AudioWorklet bridge. Initialization happens outside process;
 * the process entry accepts planar Wasm-memory pointers and variable frames. */
daw_audio_core_result daw_audio_core_wasm_utility_initialize(
  uint32_t sample_rate_hz,
  uint32_t max_frames_per_block);
daw_audio_core_result daw_audio_core_wasm_utility_process(
  uint32_t frame_count,
  const float *left_input,
  const float *right_input,
  float *left_output,
  float *right_output,
  const daw_audio_utility_state *state);
daw_audio_core_result daw_audio_core_wasm_asset_initialize(
  uint32_t sample_rate_hz,
  uint32_t max_assets);
daw_audio_core_result daw_audio_core_wasm_register_pcm_asset(
  uint32_t frame_count,
  uint32_t sample_rate_hz,
  uint32_t channel_count,
  const float *const *planes,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_wasm_release_asset(
  daw_audio_asset_handle asset);

/* Fixed-memory graph bridge. These functions own one static portable core;
 * callers prepare/publish it off the render path, then invoke process using
 * preallocated Wasm-memory planar buffers. graph_bytes contains the bounded
 * envelope documented above. parameter_bytes contains:
 *   u32 count, then (u64 processor_id, u32 frame_count, u32 target_count,
 *   target_count*u32 targets, target_count*frame_count*f32 values).
 * event_bytes contains: u32 count, then (u64 processor_id, u32 target,
 * u32 frame_offset, f32 value). Passing a null pointer requires zero bytes. */
daw_audio_core_result daw_audio_core_wasm_graph_initialize(
  uint32_t sample_rate_hz,
  uint32_t max_frames_per_block,
  uint32_t max_assets);
/* Extended bridge setup retains the version-one entry point while declaring
 * the fixed planar input capacity consumed by the render entry below. */
daw_audio_core_result daw_audio_core_wasm_graph_initialize_planar(
  uint32_t sample_rate_hz,
  uint32_t max_frames_per_block,
  uint32_t max_input_buses,
  uint32_t max_channels,
  uint32_t max_assets);
daw_audio_core_result daw_audio_core_wasm_graph_prepare(
  const uint8_t *graph_bytes,
  uint32_t graph_byte_count);
daw_audio_core_result daw_audio_core_wasm_graph_publish(uint32_t expected_revision);
daw_audio_core_result daw_audio_core_wasm_graph_process(
  uint32_t frame_count,
  const float *left_input,
  const float *right_input,
  float *left_output,
  float *right_output,
  uint32_t graph_revision,
  const uint8_t *parameter_bytes,
  uint32_t parameter_byte_count,
  const uint8_t *event_bytes,
  uint32_t event_byte_count);
/* Fixed planar bridge for multi-bus graph input. inputs are ordered
 * bus-major, then channel; outputs contains channel_count planes. Instrument
 * events use a bounded little-endian envelope: u32 count followed by
 * (u64 node_id, u64 note_id, u64 sequence, u32 epoch, u32 frame_offset,
 *  u32 type, u32 channel, u32 note, f32 value). */
daw_audio_core_result daw_audio_core_wasm_graph_process_planar(
  uint32_t frame_count,
  uint32_t input_bus_count,
  uint32_t channel_count,
  const float *const *inputs,
  float *const *outputs,
  uint32_t graph_revision,
  const uint8_t *parameter_bytes,
  uint32_t parameter_byte_count,
  const uint8_t *event_bytes,
  uint32_t event_byte_count,
  const uint8_t *instrument_event_bytes,
  uint32_t instrument_event_byte_count);
/* The device tap of the wasm graph core: selects the measured node, and the block (daw_audio_device_tap_block) the last
 * process call wrote, which stays at this address for the core's life. */
daw_audio_core_result daw_audio_core_wasm_graph_set_device_tap_node(uint64_t node_id);
/* The output meter of the wasm graph core: enables measuring, and the block (daw_audio_meter_block) the last process measured. */
daw_audio_core_result daw_audio_core_wasm_graph_set_meters_enabled(uint32_t enabled);
const daw_audio_meter_block *daw_audio_core_wasm_graph_meters(void);
const daw_audio_device_tap_block *daw_audio_core_wasm_graph_device_tap(void);
daw_audio_core_result daw_audio_core_wasm_graph_set_transport(
  uint32_t epoch,
  uint32_t running,
  int64_t frame,
  double tempo_bpm);
daw_audio_core_result daw_audio_core_wasm_graph_schedule_sample_source(
  uint32_t epoch,
  uint64_t sequence,
  uint64_t source_node_id,
  daw_audio_asset_handle asset,
  int64_t start_frame,
  int64_t stop_frame,
  uint64_t source_offset_frame,
  uint64_t source_frame_count,
  float gain,
  int64_t fade_in_start_frame,
  int64_t fade_in_end_frame,
  int64_t fade_out_start_frame,
  int64_t fade_out_end_frame,
  float source_offset_fraction,
  float fade_in_curve,
  float fade_in_curve_position,
  float fade_out_curve,
  float fade_out_curve_position,
  double playback_rate);
daw_audio_core_result daw_audio_core_wasm_graph_replace_sample_sources(
  uint32_t revision,
  uint32_t epoch,
  const uint8_t *event_bytes,
  uint32_t event_byte_count);
daw_audio_core_result daw_audio_core_wasm_graph_reset_sample_sources(
  uint32_t revision,
  uint32_t epoch);
daw_audio_core_result daw_audio_core_wasm_graph_register_pcm_asset(
  uint32_t frame_count,
  uint32_t sample_rate_hz,
  uint32_t channel_count,
  const float *const *planes,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_wasm_graph_release_asset(
  daw_audio_asset_handle asset);
daw_audio_core_result daw_audio_core_wasm_graph_configure_synth(
  uint64_t node_id,
  const daw_audio_synth_state *state);
daw_audio_core_result daw_audio_core_wasm_graph_configure_sampler(
  uint64_t node_id,
  const daw_audio_sampler_state *state,
  const daw_audio_sample_zone *zones);
daw_audio_core_result daw_audio_core_wasm_graph_configure_granular(
  uint64_t node_id,
  const daw_audio_granular_state *state);
daw_audio_core_result daw_audio_core_wasm_graph_create_paged_asset(
  uint64_t frame_count,
  uint32_t sample_rate_hz,
  uint32_t channel_count,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_wasm_graph_write_paged_asset_page(
  daw_audio_asset_handle asset,
  uint64_t page_index,
  uint32_t valid_frames,
  uint32_t channel_count,
  const float *const *planes);
daw_audio_core_result daw_audio_core_wasm_graph_prepare_paged_asset(
  daw_audio_asset_handle asset,
  uint64_t source_offset_frame,
  uint64_t source_frame_count,
  uint32_t interpolation_guard_frames,
  daw_audio_paged_preparation_handle *out_preparation,
  uint64_t *out_first_missing_page);
daw_audio_core_result daw_audio_core_wasm_graph_schedule_prepared_sample_source(
  uint32_t epoch,
  uint64_t sequence,
  uint64_t source_node_id,
  daw_audio_paged_preparation_handle preparation,
  int64_t start_frame,
  int64_t stop_frame,
  uint64_t source_offset_frame,
  uint64_t source_frame_count,
  float source_offset_fraction,
  float gain,
  int64_t fade_in_start_frame,
  int64_t fade_in_end_frame,
  int64_t fade_out_start_frame,
  int64_t fade_out_end_frame,
  float fade_in_curve,
  float fade_in_curve_position,
  float fade_out_curve,
  float fade_out_curve_position,
  double playback_rate);
daw_audio_core_result daw_audio_core_wasm_graph_release_paged_preparation(
  daw_audio_paged_preparation_handle preparation);
daw_audio_core_result daw_audio_core_wasm_graph_trim_paged_asset(
  daw_audio_asset_handle asset,
  uint64_t first_page,
  uint32_t page_count);
uint32_t daw_audio_core_wasm_graph_paged_sub_abi_version(void);
uint32_t daw_audio_core_wasm_graph_paged_page_frames(void);
uint32_t daw_audio_core_wasm_graph_paged_slot_count(void);

/* The Wasm bridge owns one fixed capture tap. Calling initialize starts a new
 * generation; captured blocks are copied into caller-provided planar output
 * during dequeue and therefore need no Wasm-side release acknowledgement. */
daw_audio_core_result daw_audio_core_wasm_recording_capture_initialize(
  const daw_audio_recording_capture_config *config);
daw_audio_core_result daw_audio_core_wasm_recording_capture_process(
  const float *const *inputs,
  uint32_t input_channel_count,
  uint32_t frame_count,
  int64_t start_frame);
daw_audio_core_result daw_audio_core_wasm_recording_capture_process_monitor(
  const float *const *inputs,
  uint32_t input_channel_count,
  float *const *monitor_outputs,
  uint32_t monitor_channel_count,
  uint32_t frame_count,
  int64_t start_frame);
daw_audio_core_result daw_audio_core_wasm_recording_capture_dequeue(
  float *const *outputs,
  daw_audio_recording_capture_block *out_block);
daw_audio_core_result daw_audio_core_wasm_recording_capture_finalize(int64_t stop_frame);
daw_audio_core_result daw_audio_core_wasm_recording_capture_cancel(void);
daw_audio_core_result daw_audio_core_wasm_recording_capture_get_diagnostics(
  daw_audio_recording_capture_diagnostics *out_diagnostics);

daw_audio_core_result daw_audio_core_create_asset(
  daw_audio_core_handle core,
  const daw_audio_asset_descriptor *descriptor,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_create_mapped_asset(
  daw_audio_core_handle core,
  const daw_audio_mapped_asset_descriptor *descriptor,
  daw_audio_asset_handle *out_asset);
daw_audio_core_result daw_audio_core_get_asset_revision(
  daw_audio_core_handle core,
  daw_audio_asset_handle asset,
  uint32_t *out_revision);
daw_audio_core_result daw_audio_core_release_asset(
  daw_audio_core_handle core,
  daw_audio_asset_handle asset);

#ifdef __cplusplus
}
#endif
