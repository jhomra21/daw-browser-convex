// Sampler and Drum Rack playback (SMP-1, SMP-4, DRM-2 in acceptance-reports/instruments-research-2026-11-27/sampler-drum-rack.md): loop wrap,
// crossfade, velocity and round-robin selection, Trigger and Gate, and one voice per pad. One ctest per group (argv[1]), through the public C API.
#include "daw/audio_core.h"
#include "daw/audio_core_instrument_wire.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <span>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr double kPi = 3.14159265358979323846;
int failures = 0;

// Allocations made while the core renders (the test's own buffers are not counted).
uint64_t g_process_allocations = 0;
bool g_counting = false;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) { check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK); }

}  // namespace

void *operator new(std::size_t size) {
  if (g_counting) ++g_process_allocations;
  if (void *memory = std::malloc(size == 0 ? 1 : size)) return memory;
  throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return operator new(size); }
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete[](void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void *memory, std::size_t) noexcept { std::free(memory); }

namespace {

struct Event {
  uint32_t frame;
  uint32_t type;
  uint64_t note_id;
  uint32_t note;
  float value;
};

// One sampler or drum rack over one asset, played at 48 kHz with an instant attack, full sustain and a 5 ms release.
struct Rig {
  daw_audio_core_handle core = 0;
  uint32_t kind;
  uint32_t capacity;
  uint32_t sequence = 0;
  std::vector<float> left, right;
  // The core reads an asset's planes where they were registered.
  std::vector<float> pcm;
  std::vector<float> pcm_right;
  std::array<const float *, 2> planes{};
  daw_audio_asset_handle asset = 0;

  // `asset_rate` is the sample's rate (the core runs at kRate); a `right` plane makes the asset stereo.
  Rig(const std::vector<float> &sample, std::vector<daw_audio_sample_zone> zones, uint32_t kind_in = DAW_AUDIO_INSTRUMENT_KIND_SAMPLER,
    bool retrigger = false, uint32_t voices = 8, uint32_t interpolation = DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL, uint32_t asset_rate = kRate,
    const std::vector<float> *right = nullptr, const daw_audio_sampler_state *state_override = nullptr)
    : kind(kind_in), capacity(voices), pcm(sample), pcm_right(right == nullptr ? std::vector<float>{} : *right) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .instrument = {.kind = kind, .version = 1, .voice_capacity = capacity}},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1,
      .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
    planes[0] = pcm.data();
    planes[1] = pcm_right.empty() ? nullptr : pcm_right.data();
    const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = (pcm.size() + pcm_right.size()) * sizeof(float),
      .frame_count = static_cast<uint32_t>(pcm.size()), .sample_rate_hz = asset_rate, .channel_count = pcm_right.empty() ? 1U : 2U, .planes = planes.data()};
    expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
    for (daw_audio_sample_zone &zone : zones) zone.asset = asset;
    daw_audio_sampler_state state{.version = 1, .zone_count = static_cast<uint32_t>(zones.size()), .amp_sustain = 1.0F, .amp_release_ms = 5.0F,
      .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F,
      .retrigger = retrigger ? 1U : 0U, .interpolation = interpolation};
    if (state_override != nullptr) {
      state = *state_override;
      state.zone_count = static_cast<uint32_t>(zones.size());
    }
    expect_ok(daw_audio_core_configure_sampler(core, 1, &state, zones.data()), "configure sampler");
    expect_ok(daw_audio_core_publish(core, 1), "publish");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  std::vector<Event> pending;
  void note_on(uint64_t id, uint32_t note, uint32_t frame, float velocity = 1.0F) { pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, id, note, velocity}); }
  void note_off(uint64_t id, uint32_t note, uint32_t frame) { pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF, id, note, 0.0F}); }
  void run(uint32_t frames) {
    for (uint32_t position = 0; position < frames; position += 128) {
      std::vector<daw_audio_instrument_event> events;
      for (const Event &event : pending) {
        if (event.frame >= position && event.frame < position + 128) {
          events.push_back({.node_id = 1, .note_id = event.note_id, .sequence = ++sequence, .epoch = 1, .frame_offset = event.frame - position,
            .type = event.type, .note = event.note, .value = event.value});
        }
      }
      std::array<float, 128> out_left{}, out_right{};
      float *outputs[]{out_left.data(), out_right.data()};
      const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = 128, .channel_count = 2, .outputs = outputs,
        .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = static_cast<uint32_t>(events.size()),
        .instrument_events = events.empty() ? nullptr : events.data()};
      g_counting = true;
      const daw_audio_core_result processed = daw_audio_core_process(core, &request);
      g_counting = false;
      expect_ok(processed, "process");
      left.insert(left.end(), out_left.begin(), out_left.end());
      right.insert(right.end(), out_right.begin(), out_right.end());
    }
  }
};

// A whole-sample one-shot zone on every key and velocity, rooted at C4.
daw_audio_sample_zone zone(uint32_t frames, uint32_t mode = DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT) {
  return {.key_low = 0, .key_high = 127, .velocity_low = 1, .velocity_high = 127, .root_note = 60, .gain = 1.0F, .playback_mode = mode,
    .start_frame = 0, .end_frame = frames};
}

double rms(const std::vector<float> &signal, size_t from, size_t to) {
  double sum = 0.0;
  for (size_t index = from; index < to; ++index) sum += static_cast<double>(signal[index]) * signal[index];
  return std::sqrt(sum / static_cast<double>(to - from));
}

double largest_step(const std::vector<float> &signal, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t index = from + 1; index < to; ++index) largest = std::max(largest, static_cast<double>(std::fabs(signal[index] - signal[index - 1])));
  return largest;
}

std::vector<float> partials(uint32_t frames) {
  std::vector<float> signal(frames);
  for (uint32_t n = 0; n < frames; ++n) {
    const double t = static_cast<double>(n) / kRate;
    signal[n] = static_cast<float>(0.4 * std::sin(2 * kPi * 220 * t) + 0.3 * std::sin(2 * kPi * 733 * t + 1.0) + 0.2 * std::sin(2 * kPi * 1850 * t + 2.0));
  }
  return signal;
}

// ---- SMP-1 ----------------------------------------------------------------------------------------------------------------------

// A loop that ends before the region does wraps at the loop end: on a ramp the output drops by the loop length there.
void loop_wraps_at_loop_end() {
  std::vector<float> ramp(4000);
  for (uint32_t n = 0; n < ramp.size(); ++n) ramp[n] = static_cast<float>(n) / 4000.0F;
  daw_audio_sample_zone looped = zone(4000, DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP);
  looped.loop_start_frame = 1000;
  looped.loop_end_frame = 2000;
  Rig rig(ramp, {looped});
  rig.note_on(1, 60, 0);
  rig.run(5000);
  uint32_t drop = 0;
  for (uint32_t n = 1; n < rig.left.size() && drop == 0; ++n) if (rig.left[n] - rig.left[n - 1] < -0.1F) drop = n;
  check(drop != 0 && std::abs(static_cast<int>(drop) - 2000) <= 1, "the first wrap is at the loop end (frame 2000)", drop, 2000);
}

// The two neighbours of a read at the loop end are the last loop frame and the loop start, not the frame after the loop.
void interpolation_wraps_at_the_loop() {
  std::vector<float> sample(800, 0.0F);
  sample[399] = 1.0F;
  sample[400] = -1.0F;
  daw_audio_sample_zone looped = zone(600, DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP);
  looped.loop_start_frame = 200;
  looped.loop_end_frame = 400;
  looped.tune_cents = -1200.0F;  // half a frame a frame: position 399.5 at frame 799
  Rig rig(sample, {looped});
  rig.note_on(1, 60, 0);
  rig.run(1000);
  check(std::fabs(rig.left[799] - 0.5F) < 1e-3F, "a read half way from the last loop frame to the loop start", rig.left[799], 0.5);
}

// The wrap of a crossfade loop is as smooth as the source, and the loop repeats every loop length minus the fade.
void crossfade_loop_is_continuous_and_periodic() {
  const std::vector<float> source = partials(24000);
  daw_audio_sample_zone looped = zone(24000, DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP);
  looped.loop_start_frame = 4800;
  looped.loop_end_frame = 19200;
  looped.crossfade_frame_count = 2400;
  Rig rig(source, {looped});
  rig.note_on(1, 60, 0);
  rig.run(48000);
  const double source_step = largest_step(source, 0, source.size());
  const double step = largest_step(rig.left, 200, 48000);
  check(step <= 1.5 * source_step, "the largest step over the wraps against the source's own", step / source_step, 1.5);
  const uint32_t period = 19200 - (4800 + 2400);
  double difference = 0.0;
  for (uint32_t n = 19200; n < 19200 + period; ++n) difference = std::max(difference, static_cast<double>(std::fabs(rig.left[n] - rig.left[n + period])));
  check(difference < 1e-3, "after the first wrap the loop repeats every loop length minus the fade", difference, 0.0);
}

// Constant power: uncorrelated material keeps its level through the fade (a linear fade dips by 1.8 dB on average).
void crossfade_loop_is_constant_power() {
  std::vector<float> noise(24000);
  uint32_t state = 12345;
  for (float &value : noise) {
    state = state * 1664525U + 1013904223U;
    value = static_cast<float>(state >> 8) / 8388608.0F - 1.0F;
  }
  daw_audio_sample_zone looped = zone(24000, DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP);
  looped.loop_start_frame = 4800;
  looped.loop_end_frame = 19200;
  looped.crossfade_frame_count = 2400;
  Rig rig(noise, {looped});
  rig.note_on(1, 60, 0);
  rig.run(24000);
  const double body = rms(rig.left, 8000, 16000);
  const double fade = rms(rig.left, 16800, 19200);
  check(std::fabs(20.0 * std::log10(fade / body)) < 1.0, "level through the fade against the body (dB)", 20.0 * std::log10(fade / body), 0.0);
}

// A velocity is a rounded integer: with zones 1-63 and 64-127 every velocity plays exactly one of them.
void velocity_zones_have_no_gaps() {
  const std::vector<float> constant(480, 0.5F);
  for (uint32_t step = 2; step <= 254; ++step) {
    daw_audio_sample_zone low = zone(480);
    low.velocity_high = 63;
    daw_audio_sample_zone high = zone(480);
    high.velocity_low = 64;
    high.gain = 2.0F;
    Rig rig(constant, {low, high});
    const float velocity = static_cast<float>(step) / 254.0F;
    rig.note_on(1, 60, 0, velocity);
    rig.run(300);
    const uint32_t rounded = static_cast<uint32_t>(std::lround(velocity * 127.0F));
    const double expected = 0.5 * velocity * (rounded >= 64 ? 2.0 : 1.0);
    char name[96];
    std::snprintf(name, sizeof(name), "velocity %.4f plays the zone of its rounded value %u", velocity, rounded);
    check(std::fabs(rig.left[250] - expected) < 1e-3, name, rig.left[250], expected);
  }
}

// Round-robin groups 1 and 33 each keep their own place.
void round_robin_groups_do_not_collide() {
  const std::vector<float> constant(400, 0.25F);
  std::vector<daw_audio_sample_zone> zones;
  for (const auto &[key, group, index, gain] : {std::array<float, 4>{60, 1, 0, 0.25F}, {60, 1, 1, 0.5F}, {61, 33, 0, 1.0F}, {61, 33, 1, 2.0F}}) {
    daw_audio_sample_zone entry = zone(400);
    entry.key_low = entry.key_high = static_cast<uint32_t>(key);
    entry.root_note = static_cast<uint32_t>(key);
    entry.round_robin_group = static_cast<uint32_t>(group);
    entry.round_robin_index = static_cast<uint32_t>(index);
    entry.gain = gain;
    zones.push_back(entry);
  }
  Rig rig(constant, zones);
  const std::array<std::array<uint32_t, 2>, 4> hits{{{60, 0}, {61, 1}, {60, 2}, {61, 3}}};
  for (const auto &[note, slot] : hits) rig.note_on(slot + 1, note, slot * 600);
  rig.run(2400);
  const std::array<double, 4> expected{0.25 * 0.25, 0.25 * 1.0, 0.25 * 0.5, 0.25 * 2.0};
  for (uint32_t slot = 0; slot < 4; ++slot) {
    check(std::fabs(rig.left[slot * 600 + 300] - expected[slot]) < 1e-3, "each group plays its zones in turn", rig.left[slot * 600 + 300], expected[slot]);
  }
}

// ---- DRM-2 ----------------------------------------------------------------------------------------------------------------------

// A pad hit again fades its previous hit: after the retrigger fade one voice's level remains, not the sum of the hits.
void a_pad_keeps_one_voice() {
  const std::vector<float> constant(96000, 0.25F);
  daw_audio_sample_zone pad = zone(96000);
  pad.key_low = pad.key_high = pad.root_note = 36;
  Rig rig(constant, {pad}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK, true);
  for (uint32_t hit = 0; hit < 8; ++hit) rig.note_on(hit + 1, 36, hit * 6000);
  rig.run(8 * 6000);
  for (uint32_t hit = 0; hit < 8; ++hit) {
    const double level = rig.left[hit * 6000 + 1000];
    check(std::fabs(level - 0.25) < 1e-3, "one hit's level 1000 frames after each hit", level, 0.25);
  }
}

// ---- SMP-4 ----------------------------------------------------------------------------------------------------------------------

daw_audio_sample_zone one_shot(uint32_t frames, uint32_t envelope_mode) {
  daw_audio_sample_zone entry = zone(frames);
  entry.envelope_mode = envelope_mode;
  return entry;
}

// Trigger plays the region out after a note-off; Gate releases at it.
void trigger_and_gate() {
  const std::vector<float> constant(24000, 0.25F);
  for (const uint32_t mode : {DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER, DAW_AUDIO_SAMPLE_ENVELOPE_GATE}) {
    Rig rig(constant, {one_shot(24000, mode)});
    rig.note_on(1, 60, 0);
    rig.note_off(1, 60, 4800);
    rig.run(48000);
    const bool trigger = mode == DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER;
    check(std::fabs(rig.left[15000] - (trigger ? 0.25F : 0.0F)) < 1e-3, trigger ? "Trigger plays on after the note-off" : "Gate is silent after the note-off", rig.left[15000], trigger ? 0.25 : 0.0);
    check(std::fabs(rig.left[4700] - 0.25F) < 1e-3, "both sound until the note-off", rig.left[4700], 0.25);
    check(rms(rig.left, 30000, 48000) == 0.0, "the voice is gone after the region, with no note-off left to free it", rms(rig.left, 30000, 48000), 0.0);
  }
}

// A one-shot ends in a fade over its last 64 output frames, whatever the rate the source is read at. A pitch LFO that is two octaves up near
// the end of the region moves the source about 4 frames per output frame; a fade sized by the unmodulated rate would last 16.
void one_shot_end_fade_follows_the_pitch_modulation() {
  const std::vector<float> constant(12000, 0.5F);
  const daw_audio_sampler_state state{.version = 1, .amp_sustain = 1.0F, .amp_release_ms = 5.0F, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F,
    .lfo_enabled = 1, .lfo_rate_hz = 1.0F, .lfo_pitch_cents = 2400.0F};
  Rig rig(constant, {one_shot(12000, DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL, kRate, nullptr, &state);
  rig.note_on(1, 60, 0);
  rig.run(24000);
  size_t last = 0, flat_until = 0;
  for (size_t index = 0; index < rig.left.size(); ++index) {
    if (std::fabs(rig.left[index]) > 1e-6F) last = index;
    if (rig.left[index] > 0.4999F) flat_until = index;
  }
  const double frames = static_cast<double>(last - flat_until);
  check(std::fabs(frames - 64.0) <= 4.0, "the one-shot end fade lasts 64 output frames under pitch modulation", frames, 64.0);
}

// A choke fades a Trigger note over the retrigger fade: no step, and nothing of it after 6 ms.
void choke_fades_a_trigger_note() {
  const std::vector<float> constant(24000, 0.25F);
  daw_audio_sample_zone first = one_shot(24000, DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER);
  first.key_low = first.key_high = first.root_note = 60;
  first.choke_group = 1;
  daw_audio_sample_zone second = first;
  second.key_low = second.key_high = second.root_note = 61;
  second.gain = 2.0F;
  Rig rig(constant, {first, second});
  rig.note_on(1, 60, 0);
  rig.note_on(2, 61, 4800);
  rig.run(12000);
  check(std::fabs(rig.left[4800 + 600] - 0.5F) < 1e-3, "after the fade only the choking note sounds", rig.left[4800 + 600], 0.5);
  check(largest_step(rig.left, 4700, 5600) < 0.03, "the choked Trigger note fades without a step", largest_step(rig.left, 4700, 5600), 0.03);
}

// Trigger is for one-shot zones: a looping zone would never end.
void trigger_loops_are_refused() {
  const std::vector<float> constant(4800, 0.25F);
  daw_audio_sample_zone looped = one_shot(4800, DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER);
  looped.playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP;
  looped.loop_end_frame = 4800;
  daw_audio_core_handle core = 0;
  const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2, .max_assets = 1, .sample_rate_hz = kRate};
  expect_ok(daw_audio_core_create(&config, &core), "create");
  const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
    {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, .version = 1, .voice_capacity = 2}},
    {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
  }};
  const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
  const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
  expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
  const float *planes[]{constant.data()};
  const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = constant.size() * sizeof(float),
    .frame_count = 4800, .sample_rate_hz = kRate, .channel_count = 1, .planes = planes};
  daw_audio_asset_handle asset = 0;
  expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
  const daw_audio_sampler_state state{.version = 1, .zone_count = 1, .amp_sustain = 1.0F, .amp_release_ms = 5.0F, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F};
  looped.asset = asset;
  check(daw_audio_core_configure_sampler(core, 1, &state, &looped) != DAW_AUDIO_CORE_OK, "a Trigger loop zone is refused");
  looped.playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT;
  looped.loop_end_frame = 0;
  expect_ok(daw_audio_core_configure_sampler(core, 1, &state, &looped), "a Trigger one-shot zone is accepted");
  looped.envelope_mode = 2;
  check(daw_audio_core_configure_sampler(core, 1, &state, &looped) != DAW_AUDIO_CORE_OK, "an unknown envelope mode is refused");
  daw_audio_core_destroy(core);
}

// ---- SMP-3 ----------------------------------------------------------------------------------------------------------------------

constexpr uint32_t kNormal = DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL;
constexpr uint32_t kGood = DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD;
constexpr uint32_t kBest = DAW_AUDIO_SAMPLE_INTERPOLATION_BEST;

const char *quality_name(uint32_t interpolation) { return interpolation == kNormal ? "Normal" : interpolation == kGood ? "Good" : "Best"; }

std::vector<float> sine_source(uint32_t frames, double hz, double rate, double amplitude = 0.5) {
  std::vector<float> signal(frames);
  for (uint32_t n = 0; n < frames; ++n) signal[n] = static_cast<float>(amplitude * std::sin(2 * kPi * hz * static_cast<double>(n) / rate));
  return signal;
}

// Power spectrum of `size` frames (a power of two) under a four-term Blackman-Harris window: sidelobes below -92 dB.
std::vector<double> power_spectrum(const std::vector<float> &signal, size_t from, size_t size) {
  std::vector<std::complex<double>> x(size);
  for (size_t n = 0; n < size; ++n) {
    const double phase = 2 * kPi * static_cast<double>(n) / static_cast<double>(size);
    x[n] = signal[from + n] * (0.35875 - 0.48829 * std::cos(phase) + 0.14128 * std::cos(2 * phase) - 0.01168 * std::cos(3 * phase));
  }
  for (size_t i = 1, j = 0; i < size; ++i) {
    size_t bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) std::swap(x[i], x[j]);
  }
  for (size_t length = 2; length <= size; length <<= 1) {
    const std::complex<double> step = std::polar(1.0, -2 * kPi / static_cast<double>(length));
    for (size_t start = 0; start < size; start += length) {
      std::complex<double> twiddle = 1.0;
      for (size_t k = 0; k < length / 2; ++k, twiddle *= step) {
        const std::complex<double> low = x[start + k];
        const std::complex<double> high = x[start + k + length / 2] * twiddle;
        x[start + k] = low + high;
        x[start + k + length / 2] = low - high;
      }
    }
  }
  std::vector<double> power(size / 2);
  for (size_t bin = 0; bin < power.size(); ++bin) power[bin] = std::norm(x[bin]);
  return power;
}

// The strongest spectral line outside the main lobe of the tone, relative to the tone, in dB.
double worst_spur_db(const std::vector<float> &signal, double tone_hz, size_t from, size_t size) {
  const std::vector<double> power = power_spectrum(signal, from, size);
  const long tone_bin = std::lround(tone_hz * static_cast<double>(size) / kRate);
  double tone = 0.0;
  double spur = 0.0;
  for (long bin = 5; bin < static_cast<long>(power.size()); ++bin) {
    if (std::labs(bin - tone_bin) <= 4) tone = std::max(tone, power[bin]);
    else spur = std::max(spur, power[bin]);
  }
  return 10.0 * std::log10(spur / tone + 1e-30);
}

// Amplitude of the sine at `hz` in a stretch, by correlation.
double tone_amplitude(const std::vector<float> &signal, double hz, size_t from, size_t size) {
  double in_phase = 0.0;
  double quadrature = 0.0;
  for (size_t n = 0; n < size; ++n) {
    const double phase = 2 * kPi * hz * static_cast<double>(from + n) / kRate;
    in_phase += signal[from + n] * std::sin(phase);
    quadrature += signal[from + n] * std::cos(phase);
  }
  return 2.0 * std::sqrt(in_phase * in_phase + quadrature * quadrature) / static_cast<double>(size);
}

constexpr size_t kAnalysis = 16384;
constexpr size_t kSettle = 1024;

// A sine of `hz` played `semitones` above its root: the output tone is at hz * 2^(semitones / 12).
std::vector<float> pitched_sine(double hz, int semitones, uint32_t interpolation, uint32_t source_rate = kRate) {
  Rig rig(sine_source(120000, hz, source_rate), {zone(120000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, interpolation, source_rate);
  rig.note_on(1, static_cast<uint32_t>(60 + semitones), 0);
  rig.run(kSettle + kAnalysis + 128);
  return rig.left;
}

// SMP-3 (f): level within 0.3 dB and the worst spur under -60 dB (Good) and -70 dB (Best) over the passband, where the source tone and the output
// tone are both at most 18 kHz. A linear read fails these (it loses 1.4 dB and has spurs at -23 dB for 10 kHz one semitone up).
void sweep_level_and_spur() {
  struct Case { double hz; int semitones; };
  for (const Case &entry : {Case{1000, 12}, {5000, 7}, {10000, 1}, {12000, 1}, {9000, 12}, {16000, -12}, {17000, -12}, {18000, -8}, {3000, -5}}) {
    const double output_hz = entry.hz * std::pow(2.0, entry.semitones / 12.0);
    const double reference = tone_amplitude(pitched_sine(entry.hz, 0, kNormal), entry.hz, kSettle, kAnalysis);
    for (const uint32_t quality : {kGood, kBest}) {
      const std::vector<float> output = pitched_sine(entry.hz, entry.semitones, quality);
      const double spur = worst_spur_db(output, output_hz, kSettle, kAnalysis);
      const double level = 20.0 * std::log10(tone_amplitude(output, output_hz, kSettle, kAnalysis) / reference);
      char name[128];
      std::snprintf(name, sizeof(name), "%s, %.0f Hz %+d st: worst spur (dB)", quality_name(quality), entry.hz, entry.semitones);
      check(spur <= (quality == kGood ? -60.0 : -70.0), name, spur, quality == kGood ? -60.0 : -70.0);
      std::snprintf(name, sizeof(name), "%s, %.0f Hz %+d st: level against the unshifted render (dB)", quality_name(quality), entry.hz, entry.semitones);
      check(std::fabs(level) <= 0.3, name, level, 0.0);
    }
  }
}

// Reading faster than the source moves content above the output's Nyquist: the kernel is stretched, so a 16 kHz tone an octave up (32 kHz) is
// removed instead of folding to 16 kHz.
void pitching_up_removes_aliases() {
  const double full = 0.5;  // the source amplitude: a centred pan leaves it as it is
  for (const uint32_t quality : {kGood, kBest}) {
    const std::vector<float> output = pitched_sine(16000, 12, quality);
    const double alias = 20.0 * std::log10(tone_amplitude(output, 16000, kSettle, kAnalysis) / full + 1e-12);
    check(alias <= (quality == kGood ? -60.0 : -70.0), quality == kGood ? "Good: the 16 kHz alias of a 32 kHz tone (dB)" : "Best: the 16 kHz alias of a 32 kHz tone (dB)", alias, -60.0);
  }
}

// A constant keeps its level at every ratio and position: the kernel is normalised, so a stretched kernel does not change the gain.
void constant_keeps_its_level() {
  const std::vector<float> constant(40000, 0.5F);
  for (const uint32_t quality : {kGood, kBest}) {
    for (const int semitones : {-12, -5, 1, 7, 12, 19, 24}) {
      Rig rig(constant, {zone(40000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, quality);
      rig.note_on(1, static_cast<uint32_t>(60 + semitones), 0);
      rig.run(6000);
      double worst = 0.0;
      for (size_t n = 600; n < 5000; ++n) worst = std::max(worst, static_cast<double>(std::fabs(rig.left[n] - 0.5F)));
      char name[96];
      std::snprintf(name, sizeof(name), "%s, a constant %+d st: largest deviation from its level", quality_name(quality), semitones);
      check(worst < 2e-4, name, worst, 0.0);
    }
  }
}

// The read is centred on the playhead, so a pulse lands where the linear read puts it, and at ratio 1.0 the sample is read as it is.
void onset_matches_the_linear_read() {
  std::vector<float> pulse(12000, 0.0F);
  for (uint32_t n = 0; n < pulse.size(); ++n) pulse[n] = static_cast<float>(0.5 * std::exp(-0.5 * std::pow((static_cast<double>(n) - 4000.0) / 60.0, 2)));
  const auto centroid = [&pulse](uint32_t interpolation, uint32_t note) {
    Rig rig(pulse, {zone(12000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, interpolation);
    rig.note_on(1, note, 0);
    rig.run(8192);
    double weight = 0.0;
    double moment = 0.0;
    for (size_t n = 0; n < 8192; ++n) {
      weight += rig.left[n];
      moment += rig.left[n] * static_cast<double>(n);
    }
    return moment / weight;
  };
  const double expected = 4000.0 / std::pow(2.0, 5.0 / 12.0);
  const double linear = centroid(kNormal, 65);
  check(std::fabs(linear - expected) < 0.5, "the linear read puts the pulse where the ratio says", linear, expected);
  for (const uint32_t quality : {kGood, kBest}) {
    const double position = centroid(quality, 65);
    check(std::fabs(position - linear) <= 1.0, quality == kGood ? "Good: the pulse lands within a frame of the linear read" : "Best: the pulse lands within a frame of the linear read", position, linear);
  }
  std::vector<float> noise(6000);
  uint32_t state = 777;
  for (float &value : noise) {
    state = state * 1664525U + 1013904223U;
    value = static_cast<float>(state >> 8) / 8388608.0F - 1.0F;
  }
  Rig linear_rig(noise, {zone(6000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, kNormal);
  linear_rig.note_on(1, 60, 0);
  linear_rig.run(4096);
  for (const uint32_t quality : {kGood, kBest}) {
    Rig rig(noise, {zone(6000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, quality);
    rig.note_on(1, 60, 0);
    rig.run(4096);
    check(rig.left == linear_rig.left, quality == kGood ? "Good at ratio 1.0 is the direct read, bit for bit" : "Best at ratio 1.0 is the direct read, bit for bit");
  }
}

// Taps past the loop end come from the loop start and taps before it from the loop's tail, never from the audio around the loop: a looping sine
// whose cycles divide the loop plays as a steady tone through the wraps, with noise before and after the loop.
void loops_read_through_the_wrap() {
  std::vector<float> sample(12000);
  uint32_t state = 4242;
  for (uint32_t n = 0; n < sample.size(); ++n) {
    state = state * 1664525U + 1013904223U;
    const float noise = 0.3F * (static_cast<float>(state >> 8) / 8388608.0F - 1.0F);
    sample[n] = n >= 2000 && n < 6800 ? static_cast<float>(0.5 * std::sin(2 * kPi * 480.0 * static_cast<double>(n - 2000) / kRate)) : noise;
  }
  const double ratio = std::pow(2.0, 5.0 / 12.0);
  const double largest = 2 * kPi * 480.0 * ratio / kRate * 0.5;
  for (const uint32_t mode : {DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP, DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP}) {
    for (const uint32_t quality : {kGood, kBest}) {
      daw_audio_sample_zone looped = zone(12000, mode);
      looped.loop_start_frame = 2000;
      looped.loop_end_frame = 6800;
      looped.crossfade_frame_count = mode == DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP ? 480 : 0;
      Rig rig(sample, {looped}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, quality);
      rig.note_on(1, 65, 0);
      rig.run(20000);
      const double step = largest_step(rig.left, 2600, 20000);
      char name[128];
      std::snprintf(name, sizeof(name), "%s %s loop at +5 st: largest step through the wraps against the tone's", quality_name(quality),
        mode == DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP ? "forward" : "crossfade");
      // A forward loop of whole cycles is the same tone before and after the wrap; the crossfade of identical content adds nothing.
      check(step <= 1.15 * largest, name, step / largest, 1.15);
    }
  }
}

// Nothing outside the region is read: with the sample at full scale around a silent region the output is exactly silent, at both edges and
// in the loop wraps.
void reads_stay_inside_the_region() {
  std::vector<float> sample(8000, 1.0F);
  std::fill(sample.begin() + 1000, sample.begin() + 5000, 0.0F);
  for (const uint32_t quality : {kGood, kBest}) {
    for (const uint32_t mode : {DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT, DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP, DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP}) {
      for (const int semitones : {-7, 0, 3, 12}) {
        daw_audio_sample_zone region = zone(5000, mode);
        region.start_frame = 1000;
        region.loop_start_frame = 1200;
        region.loop_end_frame = 4800;
        region.crossfade_frame_count = mode == DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP ? 300 : 0;
        Rig rig(sample, {region}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, quality);
        rig.note_on(1, static_cast<uint32_t>(60 + semitones), 0);
        rig.run(12000);
        double peak = 0.0;
        for (const float value : rig.left) peak = std::max(peak, static_cast<double>(std::fabs(value)));
        char name[128];
        std::snprintf(name, sizeof(name), "%s, mode %u, %+d st: peak of a region whose neighbours are at full scale", quality_name(quality), mode, semitones);
        check(peak < 1e-6, name, peak, 0.0);
      }
    }
  }
}

// Both channels are read at the same positions with the same weights: a right channel at half the left stays at half, frame by frame.
void channels_share_one_read() {
  const std::vector<float> left = sine_source(60000, 3100, kRate, 0.5);
  std::vector<float> right = left;
  for (float &value : right) value *= 0.5F;
  for (const uint32_t quality : {kGood, kBest}) {
    Rig rig(left, {zone(60000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, quality, kRate, &right);
    rig.note_on(1, 63, 0);
    rig.run(20000);
    double worst = 0.0;
    for (size_t n = 200; n < 18000; ++n) worst = std::max(worst, static_cast<double>(std::fabs(rig.right[n] - 0.5F * rig.left[n])));
    check(worst < 1e-6, quality == kGood ? "Good: right channel against half the left" : "Best: right channel against half the left", worst, 0.0);
  }
}

// Real time: 32 Best voices across the pitch range make no allocation while rendering (the kernel table is built when the core is created), and
// a source of denormals never reaches the output as one.
void render_is_allocation_free_and_denormal_free() {
  for (const uint32_t quality : {kGood, kBest}) {
    Rig rig(sine_source(96000, 440, kRate), {zone(96000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 32, quality);
    for (uint32_t voice = 0; voice < 32; ++voice) rig.note_on(voice + 1, 36 + voice * 2, voice * 17);
    const uint64_t before = g_process_allocations;
    rig.run(4096);
    check(g_process_allocations == before, quality == kGood ? "Good: allocations while 32 voices render" : "Best: allocations while 32 voices render",
      static_cast<double>(g_process_allocations - before), 0.0);
  }
  const std::vector<float> tiny(20000, 1e-39F);
  Rig rig(tiny, {zone(20000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, kBest);
  rig.note_on(1, 66, 0);
  rig.run(8000);
  uint32_t denormals = 0;
  for (const float value : rig.left) if (value != 0.0F && std::fabs(value) < 1.17549435e-38F) ++denormals;
  check(denormals == 0, "no denormal reaches the output", denormals, 0);
}

// An interpolation the core does not know is refused.
void unknown_interpolation_is_refused() {
  const std::vector<float> constant(4800, 0.25F);
  Rig rig(constant, {zone(4800)});
  daw_audio_sampler_state state{.version = 1, .zone_count = 1, .amp_sustain = 1.0F, .amp_release_ms = 5.0F, .filter_cutoff_hz = 20000.0F,
    .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F, .interpolation = DAW_AUDIO_SAMPLE_INTERPOLATION_BEST};
  const daw_audio_sample_zone entry = [&rig] {
    daw_audio_sample_zone result = zone(4800);
    result.asset = rig.asset;
    return result;
  }();
  expect_ok(daw_audio_core_configure_sampler(rig.core, 1, &state, &entry), "Best is accepted");
  state.interpolation = 3;
  check(daw_audio_core_configure_sampler(rig.core, 1, &state, &entry) != DAW_AUDIO_CORE_OK, "an unknown interpolation is refused");
}

// ---- SMP-6: the voice filter is the TPT SVF, and a flat one is skipped -------------------------------------------------------------

// A sampler state with the voice filter on, as the compiler writes it: a low-pass at 20 kHz with Q 0.7 unless the patch says otherwise.
daw_audio_sampler_state filtered_state(uint32_t mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, float cutoff_hz = 20000.0F, float q = 0.7F) {
  return {.version = 1, .amp_sustain = 1.0F, .amp_release_ms = 5.0F, .filter_enabled = 1, .filter_mode = mode, .filter_cutoff_hz = cutoff_hz,
    .filter_resonance = q, .lfo_rate_hz = 1.0F};
}

// The level a stretch of the output has at `hz` for a source sine of `hz`, against the source's amplitude (0.5), in dB.
double filtered_gain_db(const daw_audio_sampler_state &state, double hz) {
  Rig rig(sine_source(48000, hz, kRate), {zone(48000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, kNormal, kRate, nullptr, &state);
  rig.note_on(1, 60, 0);
  rig.run(24000);
  return 20.0 * std::log10(tone_amplitude(rig.left, hz, 4800, 16384) / 0.5);
}

// The magnitude of the RBJ cookbook biquad at the same cutoff and Q, the response the voice filter had before: the TPT SVF is the same
// bilinear design, so both must agree to a few hundredths of a dB.
double analytic_gain_db(uint32_t mode, double cutoff_hz, double q, double hz) {
  const double w0 = 2 * kPi * cutoff_hz / kRate;
  const double alpha = std::sin(w0) / (2 * q);
  const double c = std::cos(w0);
  double b0 = 0.0, b1 = 0.0, b2 = 0.0;
  if (mode == DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS) { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else if (mode == DAW_AUDIO_SYNTH_FILTER_MODE_HIGHPASS) { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else if (mode == DAW_AUDIO_SYNTH_FILTER_MODE_BANDPASS) { b0 = alpha; b1 = 0; b2 = -alpha; }
  else { b0 = 1; b1 = -2 * c; b2 = 1; }
  const double a0 = 1 + alpha;
  const double a1 = -2 * c;
  const double a2 = 1 - alpha;
  const std::complex<double> z1 = std::polar(1.0, -2 * kPi * hz / kRate);
  const std::complex<double> z2 = z1 * z1;
  return 20.0 * std::log10(std::abs((b0 + b1 * z1 + b2 * z2) / (a0 + a1 * z1 + a2 * z2)));
}

// SMP-6 (f): the default voice (low-pass at 20 kHz, Q 0.7, nothing moving the cutoff) is within 0.1 dB of flat to 18 kHz. The RBJ filter
// at the 0.45 * rate clamp took about 0.75 dB off 18 kHz.
void default_filter_is_flat() {
  const daw_audio_sampler_state state = filtered_state();
  for (const double hz : {100.0, 1000.0, 5000.0, 10000.0, 15000.0, 18000.0}) {
    char name[96];
    std::snprintf(name, sizeof(name), "default low-pass: gain at %.0f Hz (dB)", hz);
    check(std::fabs(filtered_gain_db(state, hz)) <= 0.1, name, filtered_gain_db(state, hz), 0.0);
  }
}

// A resonant low-pass at the top of the range is not skipped: Q 30 at 20 kHz peaks about +29.5 dB there.
void resonant_top_cutoff_is_not_skipped() {
  const double peak_db = filtered_gain_db(filtered_state(DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, 20000.0F, 30.0F), 20000.0);
  check(peak_db > 20.0, "Q 30 at 20 kHz: gain at the cutoff (dB)", peak_db, 29.5);
}

// The SVF answers like the analytic response of the same design (the Synth's s4 rows do the same for its filter), in every mode.
void filter_matches_the_analytic_response() {
  struct Case { uint32_t mode; double cutoff; double q; };
  for (const Case &entry : {Case{DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, 1000, 0.7}, {DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, 4000, 3.0},
         {DAW_AUDIO_SYNTH_FILTER_MODE_HIGHPASS, 2000, 1.0}, {DAW_AUDIO_SYNTH_FILTER_MODE_BANDPASS, 1000, 2.0}, {DAW_AUDIO_SYNTH_FILTER_MODE_NOTCH, 3000, 1.0},
         {DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, 12000, 0.7}}) {
    const daw_audio_sampler_state state = filtered_state(entry.mode, static_cast<float>(entry.cutoff), static_cast<float>(entry.q));
    for (const double ratio : {0.25, 0.5, 0.9, 1.0, 1.1, 2.0, 4.0}) {
      const double hz = entry.cutoff * ratio;
      if (hz > 20000.0) continue;
      const double analytic = analytic_gain_db(entry.mode, entry.cutoff, entry.q, hz);
      if (analytic < -50.0) continue;
      char name[128];
      std::snprintf(name, sizeof(name), "mode %u, fc %.0f Hz, Q %.1f: gain at %.0f Hz against the analytic response (dB)", entry.mode, entry.cutoff, entry.q, hz);
      check(std::fabs(filtered_gain_db(state, hz) - analytic) <= 0.1, name, filtered_gain_db(state, hz), analytic);
    }
  }
}

// A filter envelope or an LFO that moves the cutoff keeps the filter on, even from the flat 20 kHz low-pass.
void moving_cutoff_is_not_skipped() {
  daw_audio_sampler_state envelope = filtered_state();
  envelope.filter_envelope_amount = -0.8F;
  envelope.filter_sustain = 1.0F;
  check(filtered_gain_db(envelope, 12000.0) < -6.0, "a filter envelope that pulls the cutoff to 4 kHz takes 12 kHz down", filtered_gain_db(envelope, 12000.0), -6.0);
  daw_audio_sampler_state lfo = filtered_state();
  lfo.lfo_enabled = 1;
  lfo.lfo_rate_hz = 4.0F;
  lfo.lfo_filter_hz = -18000.0F;
  const std::vector<float> tone = sine_source(48000, 12000, kRate);
  Rig rig(tone, {zone(48000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, kNormal, kRate, nullptr, &lfo);
  rig.note_on(1, 60, 0);
  rig.run(24000);
  double quietest = 1.0;
  for (size_t from = 2400; from + 480 < 24000; from += 480) quietest = std::min(quietest, rms(rig.left, from, from + 480));
  check(quietest < 0.5 * 0.7071 * 0.5, "an LFO on the cutoff dips the 12 kHz tone by more than 6 dB", quietest, 0.18);
}

// The filter switching on under a sounding note starts from the signal, so nothing steps: a constant source through a 4 kHz low-pass that
// replaces the flat one keeps its level.
void switching_the_filter_on_does_not_click() {
  const std::vector<float> constant(48000, 0.5F);
  const daw_audio_sampler_state flat = filtered_state();
  Rig rig(constant, {zone(48000)}, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, false, 1, kNormal, kRate, nullptr, &flat);
  rig.note_on(1, 60, 0);
  rig.run(9600);
  rig.pending.clear();
  daw_audio_sampler_state active = filtered_state(DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, 4000.0F);
  active.zone_count = 1;
  daw_audio_sample_zone entry = zone(48000);
  entry.asset = rig.asset;
  expect_ok(daw_audio_core_configure_sampler(rig.core, 1, &active, &entry), "reconfigure with the filter on");
  rig.run(9600);
  check(largest_step(rig.left, 9500, 19200) < 5e-3, "no step when the flat filter becomes a 4 kHz low-pass", largest_step(rig.left, 9500, 19200), 5e-3);
}

// ---- DRM-1: a pad's own envelope, reverse, and Vel > Vol -----------------------------------------------------------------------------

// A one-shot pad zone of a drum rack with its own AHD envelope (the compiler writes these).
daw_audio_sample_zone pad_zone(uint32_t frames, float attack_ms, float hold_ms, float decay_ms) {
  daw_audio_sample_zone entry = zone(frames);
  entry.key_low = entry.key_high = 60;
  entry.envelope_mode = DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER;
  entry.attack_ms = attack_ms;
  entry.hold_ms = hold_ms;
  entry.decay_ms = decay_ms;
  entry.ahd = 1;
  return entry;
}

size_t first_frame_at_least(const std::vector<float> &signal, float level) {
  for (size_t n = 0; n < signal.size(); ++n) if (signal[n] >= level) return n;
  return signal.size();
}

// DRM-1 (f): the level is at its peak within 1 ms of the Attack setting.
void pad_attack_time() {
  const std::vector<float> constant(4 * kRate, 0.5F);
  for (const float attack_ms : {5.0F, 40.0F, 250.0F}) {
    Rig rig(constant, {pad_zone(4 * kRate, attack_ms, INFINITY, 300.0F)}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK);
    rig.note_on(1, 60, 0);
    rig.run(kRate);
    const double reached_ms = 1000.0 * static_cast<double>(first_frame_at_least(rig.left, 0.5F * 0.99F)) / kRate;
    char name[96];
    std::snprintf(name, sizeof(name), "attack %.0f ms: time to 99%% of the peak (ms)", attack_ms);
    check(std::fabs(reached_ms - 0.99 * attack_ms) <= 1.0, name, reached_ms, 0.99 * attack_ms);
  }
}

// DRM-1 (f): after the Hold the level falls to -60 dB at the Decay setting, within 5%; an infinite Hold plays on at the peak.
void pad_hold_and_decay() {
  const std::vector<float> constant(4 * kRate, 0.5F);
  Rig rig(constant, {pad_zone(4 * kRate, 5.0F, 100.0F, 400.0F)}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK);
  rig.note_on(1, 60, 0);
  rig.run(kRate);
  check(std::fabs(rig.left[static_cast<size_t>(0.1 * kRate)] - 0.5F) < 1e-3F, "the level holds at the peak through the Hold", rig.left[static_cast<size_t>(0.1 * kRate)], 0.5);
  size_t silent = 0;
  for (size_t n = 4800; n < rig.left.size() && silent == 0; ++n) if (rig.left[n] < 0.5F * 0.001F) silent = n;
  const double decay_ms = 1000.0 * (static_cast<double>(silent) / kRate - 0.105);
  check(std::fabs(decay_ms - 400.0) <= 20.0, "decay: time from the end of the Hold to -60 dB (ms)", decay_ms, 400.0);
  Rig held(constant, {pad_zone(4 * kRate, 0.0F, INFINITY, 400.0F)}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK);
  held.note_on(1, 60, 0);
  held.run(3 * kRate);
  check(std::fabs(held.left[3 * kRate - 1] - 0.5F) < 1e-3F, "an infinite Hold plays on at the peak", held.left[3 * kRate - 1], 0.5);
}

// DRM-1 (f): Reverse plays the region from its last frame to its first, equal to the reversed source within -90 dB, and never reads outside the
// region; the Start and End trims bound it.
void pad_reverse() {
  std::vector<float> source(6000, 5.0F);
  uint32_t state = 99;
  for (uint32_t n = 300; n < 5500; ++n) {
    state = state * 1664525U + 1013904223U;
    source[n] = 0.5F * (static_cast<float>(state >> 8) / 8388608.0F - 1.0F);
  }
  for (const uint32_t quality : {kNormal, kGood}) {
    daw_audio_sample_zone entry = pad_zone(5500, 1.0F, INFINITY, 300.0F);
    entry.start_frame = 300;
    entry.reverse = 1;
    Rig rig(source, {entry}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK, true, 8, quality);
    rig.note_on(1, 60, 0);
    rig.run(6144);
    double error = 0.0;
    double energy = 0.0;
    for (size_t n = 100; n < 5200 - 100; ++n) {
      const double expected = source[5500 - 1 - n];
      error += (rig.left[n] - expected) * (rig.left[n] - expected);
      energy += expected * expected;
    }
    const double error_db = 10.0 * std::log10(error / energy + 1e-30);
    check(error_db <= -90.0, quality == kNormal ? "Normal: reversed output against the reversed source (dB)" : "Good: reversed output against the reversed source (dB)", error_db, -90.0);
    double peak = 0.0;
    for (const float value : rig.left) peak = std::max(peak, static_cast<double>(std::fabs(value)));
    check(peak < 1.0, "a reversed pad reads nothing outside its region", peak, 1.0);
    check(std::fabs(rig.left[5600]) < 1e-6F, "a reversed pad ends at its start frame", rig.left[5600], 0.0);
  }
}

// Vel > Vol: the gain follows velocity by the amount, once: 100% is velocity times gain, 0% a gain that ignores velocity.
void pad_velocity_to_volume() {
  const std::vector<float> constant(kRate, 0.5F);
  struct Case { float floor; float velocity; float expected; };
  for (const Case &entry : {Case{0.0F, 0.5F, 0.25F}, {1.0F, 0.5F, 0.5F}, {0.5F, 0.5F, 0.375F}, {0.0F, 1.0F, 0.5F}, {1.0F, 0.2F, 0.5F}}) {
    daw_audio_sample_zone pad = pad_zone(kRate, 0.0F, INFINITY, 300.0F);
    pad.velocity_floor = entry.floor;
    Rig rig(constant, {pad}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK);
    rig.note_on(1, 60, 0, entry.velocity);
    rig.run(4800);
    char name[96];
    std::snprintf(name, sizeof(name), "Vel > Vol floor %.1f at velocity %.1f: level", entry.floor, entry.velocity);
    check(std::fabs(rig.left[4000] - entry.expected) < 1e-3F, name, rig.left[4000], entry.expected);
  }
}

// What a pad may be set to: gain up to +24 dB (16), detune on top of a 48 semitone transpose, no loop that reverses, no NaN hold.
void pad_zone_validation() {
  const std::vector<float> constant(4800, 0.25F);
  Rig rig(constant, {pad_zone(4800, 0.0F, INFINITY, 300.0F)}, DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK);
  daw_audio_sampler_state state = filtered_state();
  state.zone_count = 1;
  const auto accepted = [&](const daw_audio_sample_zone &entry) {
    daw_audio_sample_zone checked = entry;
    checked.asset = rig.asset;
    return daw_audio_core_configure_sampler(rig.core, 1, &state, &checked) == DAW_AUDIO_CORE_OK;
  };
  daw_audio_sample_zone entry = pad_zone(4800, 0.0F, INFINITY, 300.0F);
  entry.gain = 15.85F;
  entry.tune_cents = 4850.0F;
  check(accepted(entry), "+24 dB of gain and 48 semitones plus 50 cents are accepted");
  entry.gain = 17.0F;
  check(!accepted(entry), "a gain over +24 dB is refused");
  entry.gain = 1.0F;
  entry.hold_ms = NAN;
  check(!accepted(entry), "a NaN hold is refused");
  entry.hold_ms = 0.0F;
  entry.velocity_floor = 1.5F;
  check(!accepted(entry), "a velocity floor over 1 is refused");
  entry.velocity_floor = 0.0F;
  entry.reverse = 2;
  check(!accepted(entry), "a reverse flag over 1 is refused");
  entry.reverse = 1;
  entry.playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_FORWARD_LOOP;
  entry.envelope_mode = DAW_AUDIO_SAMPLE_ENVELOPE_GATE;
  entry.loop_start_frame = 0;
  entry.loop_end_frame = 2400;
  check(!accepted(entry), "a reversed loop is refused");
}

// What the harness compares with the wasm render of the same scenario: the level (dBFS RMS) from 0.3 s to 1.1 s of a 2 s 440 Hz sample under a
// 0.1 s note, for Trigger then Gate.
void print_energy() {
  std::vector<float> sine(2 * kRate);
  for (uint32_t n = 0; n < sine.size(); ++n) sine[n] = static_cast<float>(0.5 * std::sin(2 * kPi * 440 * static_cast<double>(n) / kRate));
  for (const uint32_t mode : {DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER, DAW_AUDIO_SAMPLE_ENVELOPE_GATE}) {
    Rig rig(sine, {one_shot(2 * kRate, mode)});
    rig.note_on(1, 60, 0);
    rig.note_off(1, 60, kRate / 10);
    rig.run(kRate * 6 / 5);
    std::printf("%.4f\n", 20.0 * std::log10(std::max(rms(rig.left, kRate * 3 / 10, kRate * 11 / 10), 1e-9)));
  }
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  const auto is = [group](const char *name) { return std::strcmp(group, name) == 0; };
  if (is("loop-end")) loop_wraps_at_loop_end();
  else if (is("loop-interpolation")) interpolation_wraps_at_the_loop();
  else if (is("crossfade")) {
    crossfade_loop_is_continuous_and_periodic();
    crossfade_loop_is_constant_power();
  } else if (is("velocity")) velocity_zones_have_no_gaps();
  else if (is("round-robin")) round_robin_groups_do_not_collide();
  else if (is("pad")) a_pad_keeps_one_voice();
  else if (is("trigger-gate")) trigger_and_gate();
  else if (is("choke")) choke_fades_a_trigger_note();
  else if (is("validation")) trigger_loops_are_refused();
  else if (is("interpolation-sweep")) sweep_level_and_spur();
  else if (is("interpolation-alias")) pitching_up_removes_aliases();
  else if (is("interpolation-level")) constant_keeps_its_level();
  else if (is("interpolation-onset")) onset_matches_the_linear_read();
  else if (is("interpolation-loop")) loops_read_through_the_wrap();
  else if (is("interpolation-region")) reads_stay_inside_the_region();
  else if (is("interpolation-channels")) channels_share_one_read();
  else if (is("interpolation-realtime")) render_is_allocation_free_and_denormal_free();
  else if (is("interpolation-validation")) unknown_interpolation_is_refused();
  else if (is("smp4-end-fade")) one_shot_end_fade_follows_the_pitch_modulation();
  else if (is("smp6-flat")) default_filter_is_flat();
  else if (is("smp6-resonant")) resonant_top_cutoff_is_not_skipped();
  else if (is("smp6-response")) filter_matches_the_analytic_response();
  else if (is("smp6-moving")) moving_cutoff_is_not_skipped();
  else if (is("smp6-switch")) switching_the_filter_on_does_not_click();
  else if (is("drm1-attack")) pad_attack_time();
  else if (is("drm1-hold-decay")) pad_hold_and_decay();
  else if (is("drm1-reverse")) pad_reverse();
  else if (is("drm1-velocity")) pad_velocity_to_volume();
  else if (is("drm1-validation")) pad_zone_validation();
  else if (is("energy")) {
    print_energy();
    return 0;
  }
  else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
