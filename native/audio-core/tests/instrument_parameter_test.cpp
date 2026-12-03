// Instrument automation lanes (Synth, Sampler, Granular): a parameter event for a declared target moves that value of the running
// instrument from its frame, through the instrument's slew, for every kind. One ctest per group (argv[1]), through the public C API.
// Each render group plays the same notes twice, with and without the lane event, so what the event changes is the whole difference.
#include "daw/audio_core.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr double kPi = 3.14159265358979323846;
constexpr uint32_t kBlock = 128;
int failures = 0;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) { check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK); }

struct Event {
  uint64_t node;
  uint32_t frame;
  uint32_t type;
  uint64_t note_id;
  uint32_t note;
  float value;
};

Event note_on(uint64_t node, uint32_t frame) { return {node, frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, 1, 60, 1.0F}; }
Event set(uint64_t node, uint32_t frame, uint32_t target, float value) {
  return {node, frame, DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER, 0, target, value};
}

struct Output {
  std::vector<float> left, right;
};

// One core with the instrument nodes 1..n (each of `kind`, declaring `targets`) into a master, and the asset a sampler or granular node reads.
struct Rig {
  daw_audio_core_handle core = 0;
  daw_audio_asset_handle asset = 0;
  std::vector<float> pcm;
  std::array<const float *, 2> planes{};
  uint32_t sequence = 0;
  uint32_t epoch = 1;

  Rig(uint32_t kind, uint32_t node_count, std::vector<uint32_t> targets, std::vector<float> sample = {}) : pcm(std::move(sample)) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = kBlock, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    std::vector<daw_audio_graph_node_descriptor> nodes;
    std::vector<daw_audio_graph_edge_descriptor> edges;
    for (uint32_t index = 0; index < node_count; ++index) {
      daw_audio_graph_node_descriptor node{.id = index + 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .instrument = {.kind = kind, .version = 1, .voice_capacity = 4,
          .parameter_count = static_cast<uint32_t>(targets.size())}};
      std::copy(targets.begin(), targets.end(), node.instrument.parameter_targets);
      nodes.push_back(node);
      edges.push_back({.id = index + 1, .from_node_id = index + 1, .to_node_id = node_count + 1, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER});
    }
    nodes.push_back({.id = node_count + 1, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO});
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1,
      .node_count = static_cast<uint32_t>(nodes.size()), .edge_count = static_cast<uint32_t>(edges.size()), .nodes = nodes.data(), .edges = edges.data()};
    const daw_audio_core_result prepared = daw_audio_core_prepare_graph(core, &request);
    prepare_result = prepared;
    if (prepared != DAW_AUDIO_CORE_OK) return;
    if (!pcm.empty()) {
      planes[0] = pcm.data();
      const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = pcm.size() * sizeof(float),
        .frame_count = static_cast<uint32_t>(pcm.size()), .sample_rate_hz = kRate, .channel_count = 1, .planes = planes.data()};
      expect_ok(daw_audio_core_create_asset(core, &descriptor, &asset), "asset");
    }
    for (uint32_t index = 0; index < node_count; ++index) configure(kind, index + 1);
    expect_ok(daw_audio_core_publish(core, 1), "publish");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  daw_audio_core_result prepare_result = DAW_AUDIO_CORE_OK;

  // Stop, seek or loop restart: a new transport epoch whose events count from one again.
  void restart(uint32_t next_epoch) {
    epoch = next_epoch;
    sequence = 0;
    const daw_audio_transport_state transport{.epoch = epoch, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "restart");
  }

  void configure(uint32_t kind, uint64_t node) {
    if (kind == DAW_AUDIO_INSTRUMENT_KIND_SYNTH) {
      const daw_audio_synth_state synth{.version = 1, .seed = 5,
        .oscillators = {{.enabled = 1, .waveform = DAW_AUDIO_SYNTH_WAVEFORM_SAWTOOTH, .level = 0.5F}},
        .filter_enabled = 1, .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, .filter_cutoff_hz = 8000.0F, .filter_sustain = 1.0F,
        .amp_sustain = 1.0F, .amp_release_ms = 1.0F, .lfo_rate_hz = 1.0F, .output_gain = 1.0F};
      expect_ok(daw_audio_core_configure_synth(core, node, &synth), "configure synth");
    } else if (kind == DAW_AUDIO_INSTRUMENT_KIND_SAMPLER) {
      const daw_audio_sample_zone zone{.asset = asset, .key_low = 0, .key_high = 127, .velocity_low = 1, .velocity_high = 127, .root_note = 60,
        .gain = 1.0F, .playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT, .start_frame = 0, .end_frame = static_cast<uint32_t>(pcm.size())};
      const daw_audio_sampler_state sampler{.version = 1, .zone_count = 1, .amp_sustain = 1.0F, .amp_release_ms = 5.0F, .filter_enabled = 1,
        .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS, .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .filter_sustain = 1.0F,
        .lfo_rate_hz = 1.0F, .interpolation = DAW_AUDIO_SAMPLE_INTERPOLATION_NORMAL};
      expect_ok(daw_audio_core_configure_sampler(core, node, &sampler, &zone), "configure sampler");
    } else {
      const daw_audio_granular_state granular{.version = 1, .asset = asset, .seed = 77, .max_grains = 32, .shape = 0.5F,
        .grain_size_ms = 50.0F, .density_hz = 40.0F, .position = 0.25F, .spray = 0.0F, .root_note = 60, .amp_sustain = 1.0F, .amp_release_ms = 5.0F,
        .key_follow = 1.0F, .velocity_to_volume = 0.0F};
      expect_ok(daw_audio_core_configure_granular(core, node, &granular), "configure granular");
    }
  }

  Output render(uint32_t frames, const std::vector<Event> &events) {
    Output out;
    for (uint32_t position = 0; position < frames; position += kBlock) {
      std::vector<daw_audio_instrument_event> block_events;
      for (const Event &event : events) {
        if (event.frame < position || event.frame >= position + kBlock) continue;
        block_events.push_back({.node_id = event.node, .note_id = event.note_id, .sequence = ++sequence, .epoch = epoch,
          .frame_offset = event.frame - position, .type = event.type, .note = event.note, .value = event.value});
      }
      std::array<float, kBlock> left{}, right{};
      float *outputs[]{left.data(), right.data()};
      const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2,
        .outputs = outputs, .graph_revision = 1, .transport_epoch = epoch, .instrument_event_count = static_cast<uint32_t>(block_events.size()),
        .instrument_events = block_events.empty() ? nullptr : block_events.data()};
      expect_ok(daw_audio_core_process(core, &block), "process");
      out.left.insert(out.left.end(), left.begin(), left.end());
      out.right.insert(out.right.end(), right.begin(), right.end());
    }
    return out;
  }
};

double rms(const std::vector<float> &signal, uint32_t from, uint32_t to) {
  double sum = 0.0;
  for (uint32_t index = from; index < to; ++index) sum += static_cast<double>(signal[index]) * signal[index];
  return std::sqrt(sum / (to - from));
}

std::vector<float> partials(uint32_t frames) {
  std::vector<float> signal(frames);
  for (uint32_t n = 0; n < frames; ++n) {
    const double t = static_cast<double>(n) / kRate;
    signal[n] = static_cast<float>(0.4 * std::sin(2 * kPi * 220 * t) + 0.3 * std::sin(2 * kPi * 733 * t + 1.0) + 0.2 * std::sin(2 * kPi * 1850 * t + 2.0));
  }
  return signal;
}

constexpr uint32_t kEventFrame = 9600;
constexpr uint32_t kFrames = 24000;

// The first frame at which the two renders differ.
uint32_t first_difference(const Output &with, const Output &without) {
  for (uint32_t index = 0; index < with.left.size(); ++index) {
    if (with.left[index] != without.left[index] || with.right[index] != without.right[index]) return index;
  }
  return static_cast<uint32_t>(with.left.size());
}

std::vector<uint32_t> synth_targets() {
  return {DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_PAN, DAW_AUDIO_SYNTH_PARAMETER_FILTER_CUTOFF_HZ,
    DAW_AUDIO_SYNTH_PARAMETER_OSC1_LEVEL, DAW_AUDIO_SYNTH_PARAMETER_LFO_AMPLITUDE};
}
std::vector<uint32_t> sampler_targets() {
  return {DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_PAN, DAW_AUDIO_SAMPLER_PARAMETER_FILTER_CUTOFF_HZ};
}
std::vector<uint32_t> granular_targets() {
  return {DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, DAW_AUDIO_GRANULAR_PARAMETER_POSITION};
}

struct Compared {
  uint32_t first_change;
  double ratio;
  double before;
};

// Plays the same notes with and without `lane`. `first_change` is the first frame the renders differ; `ratio` is the level of the render
// with the lane over the one without it, 2400 frames from 4800 frames after the lane's frame (the slew has settled), on one channel;
// `before` is that ratio over the 2400 frames before the lane's frame (1 when nothing moved early).
Compared compare(uint32_t kind, std::vector<float> sample, uint32_t nodes, const std::vector<uint32_t> &targets, const std::vector<Event> &notes,
  const Event &lane, bool right_channel = false) {
  Rig reference(kind, nodes, targets, sample);
  Rig moved(kind, nodes, targets, sample);
  std::vector<Event> with = notes;
  with.push_back(lane);
  const Output plain = reference.render(kFrames, notes);
  const Output automated = moved.render(kFrames, with);
  const auto &a = right_channel ? automated.right : automated.left;
  const auto &b = right_channel ? plain.right : plain.left;
  return {first_difference(automated, plain), rms(a, lane.frame + 4800, lane.frame + 7200) / rms(b, lane.frame + 4800, lane.frame + 7200),
    rms(a, lane.frame - 2400, lane.frame) / rms(b, lane.frame - 2400, lane.frame)};
}

void report(const char *name, const Compared &result) {
  std::printf("%s: first change at frame %u, level after %.4f, level before %.4f\n", name, result.first_change, result.ratio, result.before);
}

void synth_lanes() {
  const std::vector<Event> notes{note_on(1, 0)};
  const Compared gain = compare(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, {}, 1, synth_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, 0.25F));
  report("synth output gain 1 -> 0.25", gain);
  check(gain.first_change >= kEventFrame && gain.first_change <= kEventFrame + 1, "the gain changes the render from its frame", gain.first_change, kEventFrame);
  check(std::fabs(gain.ratio - 0.25) < 0.01, "the gain settles at a quarter", gain.ratio, 0.25);
  check(gain.before == 1.0, "nothing moves before the event", gain.before, 1.0);
  const Compared cutoff = compare(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, {}, 1, synth_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SYNTH_PARAMETER_FILTER_CUTOFF_HZ, 300.0F));
  report("synth filter cutoff 8000 -> 300 Hz", cutoff);
  check(cutoff.first_change >= kEventFrame && cutoff.first_change <= kEventFrame + 1, "the cutoff changes the render from its frame", cutoff.first_change, kEventFrame);
  check(cutoff.ratio < 0.8 && cutoff.ratio > 0.4, "a 300 Hz low-pass keeps the sawtooth's fundamental and drops its harmonics", cutoff.ratio, 0.65);
  const Compared level = compare(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, {}, 1, synth_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SYNTH_PARAMETER_OSC1_LEVEL, 0.0F));
  report("synth oscillator 1 level 0.5 -> 0", level);
  check(level.ratio < 0.01, "the only oscillator at level 0 is silent", level.ratio, 0.0);
}

void sampler_lanes() {
  const std::vector<float> sample = partials(48000);
  const std::vector<Event> notes{note_on(1, 0)};
  const Compared gain = compare(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, sample, 1, sampler_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN, 0.5F));
  report("sampler output gain 1 -> 0.5", gain);
  check(gain.first_change >= kEventFrame && gain.first_change <= kEventFrame + 1, "the gain changes the render from its frame", gain.first_change, kEventFrame);
  check(std::fabs(gain.ratio - 0.5) < 0.01, "the gain settles at half", gain.ratio, 0.5);
  check(gain.before == 1.0, "nothing moves before the event", gain.before, 1.0);
  const Compared cutoff = compare(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, sample, 1, sampler_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SAMPLER_PARAMETER_FILTER_CUTOFF_HZ, 300.0F));
  report("sampler filter cutoff 20000 -> 300 Hz", cutoff);
  check(cutoff.ratio < 0.8 && cutoff.ratio > 0.2, "the low-pass keeps the 220 Hz partial and drops the others", cutoff.ratio, 0.5);
  const Compared pan = compare(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, sample, 1, sampler_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_PAN, 1.0F));
  report("sampler output pan 0 -> 1 (left)", pan);
  check(pan.ratio < 0.01, "a full-right pan silences the left channel", pan.ratio, 0.0);
  const Compared right = compare(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, sample, 1, sampler_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_PAN, 1.0F), true);
  report("sampler output pan 0 -> 1 (right)", right);
  check(right.ratio > 1.3, "and raises the right one", right.ratio, 1.41);
}

void granular_lanes() {
  const std::vector<float> sample = partials(48000);
  const std::vector<Event> notes{note_on(1, 0)};
  const Compared volume = compare(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, sample, 1, granular_targets(), notes, set(1, kEventFrame, DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, -12.0F));
  report("granular volume 0 -> -12 dB", volume);
  check(volume.first_change >= kEventFrame && volume.first_change <= kEventFrame + 1, "the volume changes the render from its frame", volume.first_change, kEventFrame);
  check(std::fabs(volume.ratio - std::pow(10.0, -12.0 / 20.0)) < 0.01, "the volume settles at -12 dB", volume.ratio, 0.2512);
  check(volume.before == 1.0, "nothing moves before the event", volume.before, 1.0);
  // Tone in the first half of the source, silence in the second: moving the position from 0.25 to 0.75 moves the grains from one to the other.
  std::vector<float> half = sample;
  std::fill(half.begin() + 24000, half.end(), 0.0F);
  const Compared position = compare(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, half, 1, granular_targets(), notes, set(1, kEventFrame, DAW_AUDIO_GRANULAR_PARAMETER_POSITION, 0.75F));
  report("granular position 0.25 -> 0.75", position);
  check(position.first_change > kEventFrame && position.first_change < kEventFrame + 4800, "a new position changes the grains started after it", position.first_change, kEventFrame);
  check(position.ratio < 0.01, "and the grains then read the silent half", position.ratio, 0.0);
}

// Two instances of one kind: an event for one leaves the other alone.
void instances_are_independent() {
  const std::vector<Event> notes{note_on(1, 0), note_on(2, 0)};
  const Compared gain = compare(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, {}, 2, synth_targets(), notes, set(1, kEventFrame, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, 0.0F));
  report("two synths, the first at gain 0", gain);
  check(std::fabs(gain.ratio - 0.5) < 0.01, "the second still sounds: the mix halves", gain.ratio, 0.5);
}

// After a transport restart every parameter a lane moved is back at its state value: the same note, played once the slew has settled,
// renders as it does on an instrument no lane ever touched. Run for every target of every kind.
uint32_t last_target(uint32_t kind) { return kind == DAW_AUDIO_INSTRUMENT_KIND_SYNTH ? 24 : kind == DAW_AUDIO_INSTRUMENT_KIND_SAMPLER ? 14 : 18; }

void restart_returns_to_the_state(uint32_t kind, const char *name) {
  std::vector<uint32_t> targets;
  for (uint32_t id = 1; id <= last_target(kind); ++id) if (kind != DAW_AUDIO_INSTRUMENT_KIND_SYNTH || id != 9) targets.push_back(id);
  const std::vector<float> sample = partials(48000);
  const std::array<float, 6> candidates{0.3F, 3.0F, 300.0F, -6.0F, 0.01F, 1.0F};
  uint32_t audible = 0, checked = 0;
  for (const uint32_t target : targets) {
    Rig probe(kind, 1, targets, sample);
    float value = 0.0F;
    bool found = false;
    for (const float candidate : candidates) {
      const daw_audio_instrument_event event{.node_id = 1, .sequence = 1, .epoch = 1, .type = DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER, .note = target, .value = candidate};
      if (daw_audio_core_validate_instrument_target(probe.core, &event) == DAW_AUDIO_CORE_OK) { value = candidate; found = true; break; }
    }
    check(found, "a value in range exists for the target", target, 0);
    if (!found) continue;
    Rig moved(kind, 1, targets, sample);
    Rig reference(kind, 1, targets, sample);
    const Output before = moved.render(4800, {note_on(1, 0), set(1, 0, target, value)});
    const Output plain = reference.render(4800, {note_on(1, 0)});
    moved.restart(2);
    reference.restart(2);
    const std::vector<Event> notes{note_on(1, 9600)};
    const Output after = moved.render(24000, notes);
    const Output expected = reference.render(24000, notes);
    double difference = 0.0;
    for (uint32_t index = 9600; index < 24000; ++index) difference += std::fabs(static_cast<double>(after.left[index]) - expected.left[index]) + std::fabs(static_cast<double>(after.right[index]) - expected.right[index]);
    const double level = rms(expected.left, 9600, 24000) + rms(expected.right, 9600, 24000);
    const double lane_effect = std::fabs(rms(before.left, 2400, 4800) - rms(plain.left, 2400, 4800)) + std::fabs(rms(before.right, 2400, 4800) - rms(plain.right, 2400, 4800));
    audible += lane_effect > 1e-4 * level ? 1 : 0;
    ++checked;
    check(difference / (14400.0 * 2.0) <= 1e-6 * (level > 0 ? level : 1.0), "after a restart the target renders as its state value", target, difference);
  }
  std::printf("%s: %u targets restored, %u of them audible before the restart\n", name, checked, audible);
  // The rest are inert in this configuration (LFO, modulation matrix and second oscillator are off); they still must come back.
  check(audible >= 4, "the targets that act on this configuration change the render before the restart", audible, 4);
}

void restart_synth() { restart_returns_to_the_state(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, "synth"); }
void restart_sampler() { restart_returns_to_the_state(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, "sampler"); }
void restart_granular() { restart_returns_to_the_state(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, "granular"); }

// Envelope times and the other values a note might be thought to capture at its start are read from the running instrument every frame: a lane
// that moved after a note began, and before it was released, sets how that note releases. The state's release is a few milliseconds; the lane
// sets 1000 ms at frame 4800, the note is released at 9600, and the render after the release is as long as the lane says.
void release_follows_the_lane(uint32_t kind, uint32_t target, const char *name) {
  const std::vector<float> sample = partials(48000);
  const std::vector<uint32_t> targets{target};
  const Event off{1, 9600, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF, 1, 60, 0.0F};
  Rig with_lane(kind, 1, targets, sample);
  Rig without(kind, 1, targets, sample);
  const Output moved = with_lane.render(24000, {note_on(1, 0), set(1, 4800, target, 1000.0F), off});
  const Output plain = without.render(24000, {note_on(1, 0), off});
  const double held = rms(moved.left, 7200, 9600) / rms(plain.left, 7200, 9600);
  const double tail_with = rms(moved.left, 12000, 14400);
  const double tail_without = rms(plain.left, 12000, 14400);
  std::printf("%s release: held level ratio %.4f, level 2400 frames after 12000 with lane %.4f, without %.6f\n", name, held, tail_with, tail_without);
  check(held > 0.99 && held < 1.01, "the held note is untouched by a release time", held, 1.0);
  check(tail_with > 0.05 && tail_without < 0.001, "the note released after the lane moved rings out for the lane's time", tail_with, tail_without);
}

void release_synth() { release_follows_the_lane(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, DAW_AUDIO_SYNTH_PARAMETER_AMP_RELEASE_MS, "synth amp"); }
void release_sampler() { release_follows_the_lane(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, DAW_AUDIO_SAMPLER_PARAMETER_AMP_RELEASE_MS, "sampler amp"); }
void release_granular() { release_follows_the_lane(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, DAW_AUDIO_GRANULAR_PARAMETER_AMP_RELEASE_MS, "granular amp"); }

// A value outside the state's range, an id the kind does not declare, and a descriptor naming an id the kind does not have are refused.
void validation() {
  const auto accepts = [](Rig &rig, uint32_t target, float value) {
    const daw_audio_instrument_event event{.node_id = 1, .sequence = 1, .epoch = 1, .type = DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER, .note = target, .value = value};
    return daw_audio_core_validate_instrument_target(rig.core, &event) == DAW_AUDIO_CORE_OK;
  };
  Rig synth(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, 1, synth_targets());
  check(accepts(synth, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, 1.5F), "the top of a range is accepted");
  check(!accepts(synth, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, 1.6F), "above a range is refused");
  check(!accepts(synth, DAW_AUDIO_SYNTH_PARAMETER_FILTER_CUTOFF_HZ, 19.0F), "below a range is refused");
  check(!accepts(synth, DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN, std::nanf("")), "a NaN is refused");
  check(!accepts(synth, DAW_AUDIO_SYNTH_PARAMETER_AMP_ATTACK_MS, 5.0F), "an id the node does not declare is refused");
  Rig sampler(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, 1, sampler_targets(), partials(4800));
  check(accepts(sampler, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN, 4.0F), "a sampler's gain of 4 is accepted");
  check(!accepts(sampler, DAW_AUDIO_SAMPLER_PARAMETER_OUTPUT_GAIN, 4.5F), "above 4 is refused");
  check(!accepts(sampler, DAW_AUDIO_SAMPLER_PARAMETER_LFO_PAN, 0.5F), "a sampler id it does not declare is refused");
  Rig granular(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, 1, granular_targets(), partials(4800));
  check(accepts(granular, DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, -60.0F), "granular volume at -60 dB is accepted");
  check(!accepts(granular, DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, -61.0F), "below -60 dB is refused");
  // A refused event refuses the block.
  const daw_audio_instrument_event bad{.node_id = 1, .sequence = 1, .epoch = 1, .type = DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER,
    .note = DAW_AUDIO_GRANULAR_PARAMETER_VOLUME_DB, .value = 40.0F};
  std::array<float, kBlock> left{}, right{};
  float *outputs[]{left.data(), right.data()};
  const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2, .outputs = outputs,
    .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = 1, .instrument_events = &bad};
  check(daw_audio_core_process(granular.core, &block) != DAW_AUDIO_CORE_OK, "a block with an out-of-range lane event is refused");
  // Descriptors: ids belong to their kind, a drum rack has none, none repeats.
  check(Rig(DAW_AUDIO_INSTRUMENT_KIND_SAMPLER, 1, {DAW_AUDIO_GRANULAR_PARAMETER_SHAPE}).prepare_result != DAW_AUDIO_CORE_OK, "a sampler cannot declare id 18");
  check(Rig(DAW_AUDIO_INSTRUMENT_KIND_GRANULAR, 1, {19}).prepare_result != DAW_AUDIO_CORE_OK, "a granular cannot declare id 19");
  check(Rig(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, 1, {9}).prepare_result != DAW_AUDIO_CORE_OK, "the retired synth id 9 is refused");
  check(Rig(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, 1, {DAW_AUDIO_SYNTH_PARAMETER_LFO_PAN, DAW_AUDIO_SYNTH_PARAMETER_LFO_PAN}).prepare_result != DAW_AUDIO_CORE_OK,
    "an id declared twice is refused");
  check(Rig(DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK, 1, {1}).prepare_result != DAW_AUDIO_CORE_OK, "a drum rack declares none");
  std::vector<uint32_t> every_synth_lane;
  for (uint32_t id = DAW_AUDIO_SYNTH_PARAMETER_OUTPUT_GAIN; id <= DAW_AUDIO_SYNTH_PARAMETER_LFO_PAN; ++id) if (id != 9) every_synth_lane.push_back(id);
  check(every_synth_lane.size() == 23 && Rig(DAW_AUDIO_INSTRUMENT_KIND_SYNTH, 1, every_synth_lane).prepare_result == DAW_AUDIO_CORE_OK,
    "a synth declares all 23 lanes", static_cast<double>(every_synth_lane.size()), 23.0);
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  const auto is = [group](const char *name) { return std::strcmp(group, name) == 0; };
  if (is("synth")) synth_lanes();
  else if (is("sampler")) sampler_lanes();
  else if (is("granular")) granular_lanes();
  else if (is("instances")) instances_are_independent();
  else if (is("validation")) validation();
  else if (is("release-synth")) release_synth();
  else if (is("release-sampler")) release_sampler();
  else if (is("release-granular")) release_granular();
  else if (is("restart-synth")) restart_synth();
  else if (is("restart-sampler")) restart_sampler();
  else if (is("restart-granular")) restart_granular();
  else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
