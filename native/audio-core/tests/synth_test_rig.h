// The rig the synth ctests share: one instrument node into a master, driven through the public C API of the core.
#pragma once
#include "daw/audio_core.h"
#include "daw/audio_core_instrument_wire.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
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

void expect_ok(daw_audio_core_result result, const char *what) {
  check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK);
}

daw_audio_synth_state base_synth() {
  return {
    .version = 1, .seed = 7,
    .oscillators = {{.enabled = 1, .waveform = DAW_AUDIO_SYNTH_WAVEFORM_SINE, .level = 1.0F}},
    .filter_cutoff_hz = 1000.0F, .filter_sustain = 0.5F,
    .amp_attack_ms = 1.0F, .amp_decay_ms = 1.0F, .amp_sustain = 0.8F, .amp_release_ms = 50.0F,
    .lfo_rate_hz = 1.0F, .output_gain = 1.0F,
  };
}

struct Pending {
  uint32_t frame;
  uint32_t type;
  uint64_t note_id;
  uint32_t note;
  float value;
};

// One instrument node into a master; notes are queued at absolute frames and delivered in the block that holds them.
struct Rig {
  daw_audio_core_handle core = 0;
  daw_audio_synth_state synth;
  uint32_t capacity;
  uint32_t block;
  uint32_t revision = 0;
  uint32_t sequence = 0;
  uint32_t position = 0;
  std::vector<Pending> pending;
  std::vector<float> left, right;

  Rig(const daw_audio_synth_state &state, uint32_t voices, uint32_t block_frames = 128) : synth(state), capacity(voices), block(block_frames) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 4096, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    commit();
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  void commit() {
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_SYNTH, .version = 1, .voice_capacity = capacity}},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = revision + 1,
      .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
    expect_ok(daw_audio_core_configure_synth(core, 1, &synth), "configure synth");
    expect_ok(daw_audio_core_publish(core, revision + 1), "publish");
    if (++revision == 1) {
      const daw_audio_transport_state transport{.epoch = 1, .running = 1};
      expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
    }
  }
  void set_tempo(double bpm) {
    const daw_audio_transport_state transport{.epoch = 1, .running = 1, .frame = position, .tempo_bpm = bpm};
    expect_ok(daw_audio_core_set_transport(core, &transport), "tempo");
  }
  void note_on(uint64_t id, uint32_t note, uint32_t frame, float velocity = 1.0F) {
    pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, id, note, velocity});
  }
  void note_off(uint64_t id, uint32_t note, uint32_t frame) { pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF, id, note, 0.0F}); }
  void run(uint32_t frames) {
    const uint32_t end = position + frames;
    while (position < end) {
      const uint32_t count = std::min(block, end - position);
      std::vector<Pending> due;
      for (const Pending &event : pending) if (event.frame >= position && event.frame < position + count) due.push_back(event);
      std::stable_sort(due.begin(), due.end(), [](const Pending &a, const Pending &b) { return a.frame < b.frame; });
      std::vector<daw_audio_instrument_event> events;
      for (const Pending &event : due) {
        events.push_back({.node_id = 1, .note_id = event.note_id, .sequence = ++sequence, .epoch = 1, .frame_offset = event.frame - position,
          .type = event.type, .note = event.note, .value = event.value});
      }
      std::vector<float> out_left(count), out_right(count);
      float *outputs[]{out_left.data(), out_right.data()};
      const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = count, .channel_count = 2,
        .outputs = outputs, .graph_revision = revision, .transport_epoch = 1,
        .instrument_event_count = static_cast<uint32_t>(events.size()), .instrument_events = events.empty() ? nullptr : events.data()};
      expect_ok(daw_audio_core_process(core, &request), "process");
      left.insert(left.end(), out_left.begin(), out_left.end());
      right.insert(right.end(), out_right.begin(), out_right.end());
      position += count;
    }
  }
};

double rms(const std::vector<float> &signal, size_t from, size_t count) {
  double sum = 0.0;
  for (size_t index = from; index < from + count; ++index) sum += static_cast<double>(signal[index]) * signal[index];
  return std::sqrt(sum / static_cast<double>(count));
}

double largest_difference(const std::vector<float> &a, const std::vector<float> &b, size_t from) {
  double largest = 0.0;
  for (size_t index = from; index < std::min(a.size(), b.size()); ++index) largest = std::max(largest, static_cast<double>(std::fabs(a[index] - b[index])));
  return largest;
}

double peak(const std::vector<float> &signal, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t index = from; index < to; ++index) largest = std::max(largest, static_cast<double>(std::fabs(signal[index])));
  return largest;
}

// Times (in seconds) of the upward zero crossings, by linear interpolation.
std::vector<double> upward_crossings(const std::vector<float> &signal, size_t from, size_t to) {
  std::vector<double> times;
  for (size_t index = std::max<size_t>(from, 1); index < to; ++index) {
    if (signal[index - 1] < 0.0F && signal[index] >= 0.0F) {
      const double fraction = -static_cast<double>(signal[index - 1]) / (static_cast<double>(signal[index]) - signal[index - 1]);
      times.push_back((static_cast<double>(index - 1) + fraction) / kRate);
    }
  }
  return times;
}

double cents(double frequency, double reference) { return 1200.0 * std::log2(frequency / reference); }
}  // namespace
