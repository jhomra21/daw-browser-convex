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
        block_events.push_back({.node_id = event.node, .note_id = event.note_id, .sequence = ++sequence, .epoch = 1,
          .frame_offset = event.frame - position, .type = event.type, .note = event.note, .value = event.value});
      }
      std::array<float, kBlock> left{}, right{};
      float *outputs[]{left.data(), right.data()};
      const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = kBlock, .channel_count = 2,
        .outputs = outputs, .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = static_cast<uint32_t>(block_events.size()),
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
  else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
