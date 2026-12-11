#pragma once
#include "daw/audio_core.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>

// The output meter measures the post-fader level of every live node, so a host can draw track and master meters without
// tapping each node's audio. The callback measures each block once, with no allocation or lock, and only while a host has
// enabled it; a disabled core pays one relaxed load per block.
namespace daw::audio_core_internal {

struct MeterTap {
  // Control thread writes, callback reads.
  std::atomic<uint32_t> enabled{0};
  daw_audio_meter_block block{};
};

inline void meter_begin(MeterTap &tap, uint32_t node_count, uint32_t frame_count) {
  tap.block.frame_count = frame_count;
  tap.block.entry_count = node_count;
}

// Called once per live node with its output stage, so entry order is the graph's node order.
inline void meter_measure(MeterTap &tap, uint32_t node_index, uint64_t node_id, const float *left, const float *right, uint32_t frame_count) {
  double left_square = 0.0;
  double right_square = 0.0;
  float left_peak = 0.0F;
  float right_peak = 0.0F;
  for (uint32_t frame = 0; frame < frame_count; ++frame) {
    left_square += static_cast<double>(left[frame]) * left[frame];
    right_square += static_cast<double>(right[frame]) * right[frame];
    left_peak = std::max(left_peak, std::abs(left[frame]));
    right_peak = std::max(right_peak, std::abs(right[frame]));
  }
  const double frames = frame_count == 0 ? 1.0 : static_cast<double>(frame_count);
  daw_audio_meter_entry &entry = tap.block.entries[node_index];
  entry.node_id = node_id;
  entry.mean_square[0] = static_cast<float>(left_square / frames);
  entry.mean_square[1] = static_cast<float>(right_square / frames);
  entry.peak[0] = left_peak;
  entry.peak[1] = right_peak;
}

}  // namespace daw::audio_core_internal
