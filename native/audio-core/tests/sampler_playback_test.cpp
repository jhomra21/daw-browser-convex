// Sampler and Drum Rack playback (SMP-1, SMP-4, DRM-2 in acceptance-reports/instruments-research-2026-11-27/sampler-drum-rack.md): loop wrap,
// crossfade, velocity and round-robin selection, Trigger and Gate, and one voice per pad. One ctest per group (argv[1]), through the public C API.
#include "daw/audio_core.h"
#include "daw/audio_core_instrument_wire.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr double kPi = 3.14159265358979323846;
int failures = 0;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) { check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK); }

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
  std::array<const float *, 1> planes{};

  Rig(const std::vector<float> &sample, std::vector<daw_audio_sample_zone> zones, uint32_t kind_in = DAW_AUDIO_INSTRUMENT_KIND_SAMPLER,
    bool retrigger = false, uint32_t voices = 8)
    : kind(kind_in), capacity(voices), pcm(sample) {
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
    const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = pcm.size() * sizeof(float),
      .frame_count = static_cast<uint32_t>(pcm.size()), .sample_rate_hz = kRate, .channel_count = 1, .planes = planes.data()};
    daw_audio_asset_handle asset = 0;
    expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
    for (daw_audio_sample_zone &zone : zones) zone.asset = asset;
    const daw_audio_sampler_state state{.version = 1, .zone_count = static_cast<uint32_t>(zones.size()), .amp_sustain = 1.0F, .amp_release_ms = 5.0F,
      .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F,
      .retrigger = retrigger ? 1U : 0U};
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
      expect_ok(daw_audio_core_process(core, &request), "process");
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
