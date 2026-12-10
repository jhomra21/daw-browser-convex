#pragma once
#include "daw/audio_core.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cstdint>

// The device tap measures one selected node: the level into and out of each stage of its chain, the gain a dynamics stage
// takes off, and what its instrument is doing. The callback fills it a block at a time with no allocation or lock, and only
// for the selected node, so a node nobody is looking at costs one compare.
namespace daw::audio_core_internal {

inline constexpr uint16_t kDeviceTapExternalStage = UINT16_MAX;

// What one stage has seen of the block being rendered: sums of squares and peaks over its frames.
struct DeviceTapAccumulator {
  std::array<double, 2> input_square{};
  std::array<double, 2> output_square{};
  std::array<float, 2> input_peak{};
  std::array<float, 2> output_peak{};
  float gain_reduction_db = 0.0F;
  // The plan's processor this stage renders; an external stage has none.
  uint16_t processor_index = kDeviceTapExternalStage;
  bool dynamics = false;
};

struct DeviceTap {
  // Control thread writes, callback reads.
  std::atomic<uint64_t> selected_node{0};
  // The selection the published block answers: a change clears the block once instead of every block.
  uint64_t applied_node = 0;
  // The selected node's index in the plan being rendered, or UINT32_MAX when it is not rendering.
  uint32_t node_index = UINT32_MAX;
  daw_audio_device_tap_block block{};
  std::array<DeviceTapAccumulator, DAW_AUDIO_CORE_DEVICE_TAP_MAX_STAGES> accumulators{};
};

inline void device_tap_begin(DeviceTap &tap, uint64_t node_id, uint32_t node_index, uint32_t frame_count) {
  tap.block = {};
  tap.block.node_id = node_id;
  tap.block.frame_count = frame_count;
  tap.accumulators = {};
  tap.node_index = node_index;
}

inline DeviceTapAccumulator *device_tap_add_stage(
  DeviceTap &tap, uint64_t instance_id, uint32_t stage_index, uint32_t kind, uint16_t processor_index, bool dynamics) {
  if (tap.block.stage_count >= DAW_AUDIO_CORE_DEVICE_TAP_MAX_STAGES) return nullptr;
  DeviceTapAccumulator &accumulator = tap.accumulators[tap.block.stage_count];
  daw_audio_device_stage_levels &stage = tap.block.stages[tap.block.stage_count++];
  stage.instance_id = instance_id;
  stage.stage_index = stage_index;
  stage.kind = kind;
  accumulator.processor_index = processor_index;
  accumulator.dynamics = dynamics;
  return &accumulator;
}

inline DeviceTapAccumulator *device_tap_find(DeviceTap &tap, uint16_t processor_index) {
  for (uint32_t index = 0; index < tap.block.stage_count; ++index) {
    if (tap.accumulators[index].processor_index == processor_index) return &tap.accumulators[index];
  }
  return nullptr;
}

inline void device_tap_accumulate(
  std::array<double, 2> &square, std::array<float, 2> &peak, float left, float right) {
  square[0] += static_cast<double>(left) * left;
  square[1] += static_cast<double>(right) * right;
  peak[0] = std::max(peak[0], std::abs(left));
  peak[1] = std::max(peak[1], std::abs(right));
}

inline void device_tap_note_on(DeviceTap &tap, uint32_t note) {
  if (note < 128u) tap.block.note_on_bits[note / 32u] |= 1u << (note % 32u);
}

inline void device_tap_finish(DeviceTap &tap) {
  const double frames = tap.block.frame_count == 0 ? 1.0 : static_cast<double>(tap.block.frame_count);
  for (uint32_t index = 0; index < tap.block.stage_count; ++index) {
    const DeviceTapAccumulator &accumulator = tap.accumulators[index];
    daw_audio_device_stage_levels &stage = tap.block.stages[index];
    for (uint32_t channel = 0; channel < 2; ++channel) {
      stage.input_mean_square[channel] = static_cast<float>(accumulator.input_square[channel] / frames);
      stage.output_mean_square[channel] = static_cast<float>(accumulator.output_square[channel] / frames);
      stage.input_peak[channel] = accumulator.input_peak[channel];
      stage.output_peak[channel] = accumulator.output_peak[channel];
    }
    stage.gain_reduction_db = accumulator.gain_reduction_db;
  }
  tap.node_index = UINT32_MAX;
}

}  // namespace daw::audio_core_internal
