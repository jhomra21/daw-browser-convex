// One effect between a source and the master, driven through the public C API of the core the way a host does:
// every group of the DSP harness that needs the whole product path (bypass, block size, rates, silence) builds one.
#pragma once

#include "daw/audio_core.h"
#include "dsp_harness.h"
#include "dsp_harness_states.h"
#include "../src/limiter_kernel.h"

#include <array>
#include <cstring>
#include <memory>
#include <vector>

namespace harness {

struct Event {
  uint32_t frame;
  uint32_t target;
  float value;
};

struct Edit {
  uint32_t frame;
  bool bypassed;
};

struct Planar {
  std::vector<float> left;
  std::vector<float> right;
};

inline void put_u32(std::vector<uint8_t> &bytes, size_t offset, uint32_t value) {
  for (uint32_t byte = 0; byte < 4; ++byte) bytes[offset + byte] = static_cast<uint8_t>(value >> (8U * byte));
}

inline void put_f32(std::vector<uint8_t> &bytes, size_t offset, float value) {
  uint32_t bits = 0;
  std::memcpy(&bits, &value, sizeof(bits));
  put_u32(bytes, offset, bits);
}

inline const HarnessEffectState &effect_named(const char *name) {
  for (const HarnessEffectState &effect : kHarnessEffectStates) if (std::strcmp(effect.name, name) == 0) return effect;
  std::fprintf(stderr, "no effect named %s\n", name);
  std::abort();
}

// The latency a descriptor must declare. The limiter's default lookahead is 3 ms, which is a different number of frames at each rate.
inline uint32_t declared_latency(const HarnessEffectState &effect, uint32_t rate) {
  if (std::strcmp(effect.name, "limiter") == 0) {
    float lookahead_ms = 0.0F;
    std::memcpy(&lookahead_ms, effect.bytes.data() + 12, sizeof(lookahead_ms));
    return daw::audio_core::LimiterKernel::latency_frames(lookahead_ms, static_cast<double>(rate));
  }
  return effect.latency_frames;
}

class Rig {
 public:
  Rig(const HarnessEffectState &effect, uint32_t rate, std::vector<uint32_t> targets = {}, std::vector<uint8_t> state = {}, bool bypassed = false)
      : effect_(effect), targets_(std::move(targets)), state_(state.empty() ? effect.bytes : std::move(state)),
        latency_(declared_latency(effect, rate)), bypassed_(bypassed) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 4096, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = rate};
    if (daw_audio_core_create(&config, &core_) != DAW_AUDIO_CORE_OK) std::abort();
    publish();
  }
  ~Rig() { daw_audio_core_destroy(core_); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  uint32_t latency() const { return latency_; }

  void set_bypassed(bool bypassed) {
    if (bypassed == bypassed_) return;
    bypassed_ = bypassed;
    publish();
  }

  void process(const float *left, const float *right, uint32_t frames, const std::vector<daw_audio_processor_event> &events, float *out_left, float *out_right) {
    const float *inputs[]{left, right};
    float *outputs[]{out_left, out_right};
    const daw_audio_core_process_block block{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = frames, .channel_count = 2,
      .input_bus_count = 1, .inputs = inputs, .outputs = outputs, .graph_revision = revision_,
      .event_count = static_cast<uint32_t>(events.size()), .events = events.empty() ? nullptr : events.data()};
    if (daw_audio_core_process(core_, &block) != DAW_AUDIO_CORE_OK) {
      std::fprintf(stderr, "process failed for %s\n", effect_.name);
      std::abort();
    }
  }

 private:
  void publish() {
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_SOURCE, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = 0, .latency_frames = 0},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .input_bus = 0, .latency_frames = latency_},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER, .sidechain = 0, .pdc_delay_frames = 0};
    const daw_audio_processor_descriptor processor{
      .node_id = 2, .instance_id = 1, .kind = effect_.kind, .state_version = effect_.schema_version,
      .state_size = static_cast<uint32_t>(state_.size()), .bypassed = bypassed_ ? 1U : 0U,
      .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .latency_frames = latency_, .tail_frames = 0, .parameter_count = static_cast<uint32_t>(targets_.size()),
      .parameter_targets = targets_.empty() ? nullptr : targets_.data(), .state = state_.data()};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = revision_ + 1,
      .node_count = 2, .edge_count = 1, .processor_count = 1, .nodes = nodes.data(), .edges = &edge, .processors = &processor};
    if (daw_audio_core_prepare_graph(core_, &request) != DAW_AUDIO_CORE_OK || daw_audio_core_publish(core_, revision_ + 1) != DAW_AUDIO_CORE_OK) {
      std::fprintf(stderr, "publish failed for %s\n", effect_.name);
      std::abort();
    }
    ++revision_;
  }

  const HarnessEffectState &effect_;
  std::vector<uint32_t> targets_;
  std::vector<uint8_t> state_;
  uint32_t latency_;
  bool bypassed_;
  uint32_t revision_ = 0;
  daw_audio_core_handle core_ = 0;
};

// Renders the whole input in blocks of `block` frames. Events carry absolute frames and land at their offset in the block that holds them;
// a bypass edit starts a block at its frame.
inline Planar render(Rig &rig, const std::vector<float> &left, const std::vector<float> &right, uint32_t block,
  const std::vector<Event> &events = {}, const std::vector<Edit> &edits = {}) {
  const size_t frames = left.size();
  Planar out{std::vector<float>(frames), std::vector<float>(frames)};
  size_t position = 0;
  while (position < frames) {
    for (const Edit &edit : edits) if (edit.frame == position) rig.set_bypassed(edit.bypassed);
    size_t count = std::min<size_t>(block, frames - position);
    for (const Edit &edit : edits) if (edit.frame > position) count = std::min<size_t>(count, edit.frame - position);
    std::vector<daw_audio_processor_event> due;
    for (const Event &event : events) {
      if (event.frame >= position && event.frame < position + count) due.push_back({.processor_instance_id = 1, .parameter_target = event.target,
        .frame_offset = static_cast<uint32_t>(event.frame - position), .value = event.value});
    }
    rig.process(left.data() + position, right.data() + position, static_cast<uint32_t>(count), due, out.left.data() + position, out.right.data() + position);
    position += count;
  }
  return out;
}

// A parameter that moves the effect: its target id and a range inside the contract's.
struct Sweep {
  const char *effect;
  uint32_t target;
  float low;
  float high;
  size_t step = 64;  // frames between values: a gate only closes after its hold, which a faster staircase never outlasts
};

inline const std::array<Sweep, 17> kSweeps{{
  {"utility", 1, -12.0F, 6.0F}, {"saturator", 69, 0.0F, 24.0F}, {"eq", 45, 200.0F, 8000.0F}, {"chorus", 76, 0.3F, 3.0F},
  {"flanger", 80, 0.5F, 3.0F}, {"phaser", 86, 300.0F, 3000.0F}, {"tremolo", 93, 0.0F, 1.0F}, {"autopan", 97, 0.2F, 1.0F},
  {"ensemble", 104, 0.2F, 0.8F}, {"gate", 105, -20.0F, 0.0F, 2048}, {"compressor", 116, -40.0F, -10.0F}, {"limiter", 170, 0.0F, 12.0F},
  {"delay", 8, 200.0F, 6000.0F}, {"reverb", 10, 0.0F, 0.5F}, {"spectral", 25, 0.0F, 1.0F}, {"autofilter", 30, 200.0F, 8000.0F},
  {"lofi", 44, 0.0F, 1.0F},
}};

inline const Sweep &sweep_of(const char *effect) {
  for (const Sweep &sweep : kSweeps) if (std::strcmp(sweep.effect, effect) == 0) return sweep;
  std::abort();
}

// A value every `step` frames that jumps about inside the range, the roughest automation a host sends.
inline std::vector<Event> staircase(const Sweep &sweep, size_t frames) {
  std::vector<Event> events;
  for (size_t frame = 0, index = 0; frame < frames; frame += sweep.step, ++index) {
    const double unit = 0.5 + 0.5 * std::sin(0.9 * static_cast<double>(index));
    events.push_back({static_cast<uint32_t>(frame), sweep.target, static_cast<float>(sweep.low + (sweep.high - sweep.low) * unit)});
  }
  return events;
}

}  // namespace harness
