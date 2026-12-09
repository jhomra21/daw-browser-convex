#include "audio-host-internal.h"

namespace daw::audio_host_macos {

bool AudioHost::WaitForMeterBatch(const std::atomic<bool>* running) {
  std::unique_lock lock(impl_->meter_wait_mutex);
  impl_->meter_wait.wait(lock, [this, running] {
    return !impl_->meter_observer.Empty()
      || (running != nullptr && !running->load(std::memory_order_acquire));
  });
  return !impl_->meter_observer.Empty();
}

std::optional<MeterBatch> AudioHost::DrainMeterBatch() {
  MeterBatch batch{};
  bool has_context = false;
  NativeMeterObserver::Event event{};
  while (impl_->meter_observer.Pop(event)) {
    if (!has_context || event.graph_revision != batch.graph_revision || event.transport_epoch != batch.transport_epoch) {
      batch = {};
      batch.graph_revision = event.graph_revision;
      batch.transport_epoch = event.transport_epoch;
      has_context = true;
    }
    std::size_t entry_index = 0;
    while (entry_index < batch.entry_count && batch.entries[entry_index].node_id != event.node_id) ++entry_index;
    if (entry_index == batch.entry_count && batch.entry_count < kMaximumMeterEntries) {
      batch.entries[entry_index].node_id = event.node_id;
      ++batch.entry_count;
    }
    if (entry_index < batch.entry_count) {
      batch.entries[entry_index].left_rms = std::isfinite(event.left_rms) ? std::max(0.0F, event.left_rms) : 0.0F;
      batch.entries[entry_index].right_rms = std::isfinite(event.right_rms) ? std::max(0.0F, event.right_rms) : 0.0F;
      // RMS shows the latest block; the peak is the batch maximum so a clipped block is not hidden by a quieter one drained with it.
      batch.entries[entry_index].left_peak = std::max(batch.entries[entry_index].left_peak, event.left_peak);
      batch.entries[entry_index].right_peak = std::max(batch.entries[entry_index].right_peak, event.right_peak);
    }
  }
  if (!has_context) return std::nullopt;
  batch.sequence = ++impl_->meter_sequence;
  return batch;
}

bool AudioHost::SetSpectrumNode(const std::uint64_t node_id, const SpectrumSettings settings) {
  const auto block_size = settings.block_size;
  if ((block_size & (block_size - 1U)) != 0U || block_size < 2U || block_size > kMaximumSpectrumFftSize
    || settings.channel > SpectrumChannel::kRight) return false;
  // The drain thread rebuilds its analyzer when it next sees different settings.
  impl_->spectrum_block_size.store(block_size, std::memory_order_release);
  impl_->spectrum_channel.store(settings.channel, std::memory_order_release);
  if (node_id == impl_->spectrum_selected_node.load(std::memory_order_acquire)) return true;
  // Share publication's nonblocking ownership gate so a control-thread lookup
  // cannot bind a removed identity across the callback's graph switch.
  Impl::ControlSubmissionClaim claim{impl_->schedule_owner};
  if (!claim.acquired) return false;
  if (node_id == 0) {
    impl_->spectrum_selected_node.store(0, std::memory_order_release);
    impl_->spectrum_observer.Clear();
    impl_->spectrum_analyzer.Reset();
    impl_->spectrum_history_count = 0;
    return true;
  }
  if (!impl_->observation_lookups[impl_->active_observation_lookup.load(
    std::memory_order_acquire)].Contains(node_id)) return false;
  impl_->spectrum_observer.Clear();
  impl_->spectrum_analyzer.Reset();
  impl_->spectrum_history_count = 0;
  impl_->spectrum_selected_node.store(node_id, std::memory_order_release);
  return true;
}

bool AudioHost::WaitForSpectrumFrame(const std::atomic<bool>* running) {
  std::unique_lock lock(impl_->spectrum_wait_mutex);
  impl_->spectrum_wait.wait(lock, [this, running] {
    return !impl_->spectrum_observer.Empty()
      || (running != nullptr && !running->load(std::memory_order_acquire));
  });
  return !impl_->spectrum_observer.Empty();
}

std::optional<SpectrumFrame> AudioHost::DrainSpectrumFrame() {
  NativeSpectrumObserver::Event event{};
  NativeSpectrumObserver::Event latest{};
  bool has_event = false;
  std::uint64_t drained_frames = 0;
  while (impl_->spectrum_observer.Pop(event)) {
    latest = event;
    drained_frames += event.frame_count;
    has_event = true;
    const auto count = std::min<std::uint32_t>(event.frame_count, kSpectrumFftSize);
    const auto retained = std::min<std::uint32_t>(impl_->spectrum_history_count, kMaximumSpectrumFftSize - count);
    if (retained > 0) {
      std::copy(
        impl_->spectrum_history_left.begin() + (impl_->spectrum_history_count - retained),
        impl_->spectrum_history_left.begin() + impl_->spectrum_history_count,
        impl_->spectrum_history_left.begin());
      std::copy(
        impl_->spectrum_history_right.begin() + (impl_->spectrum_history_count - retained),
        impl_->spectrum_history_right.begin() + impl_->spectrum_history_count,
        impl_->spectrum_history_right.begin());
    }
    for (std::uint32_t frame = 0; frame < count; ++frame) {
      impl_->spectrum_history_left[retained + frame] = event.left[frame];
      impl_->spectrum_history_right[retained + frame] = event.right[frame];
    }
    impl_->spectrum_history_count = retained + count;
  }
  if (!has_event) return std::nullopt;
  const auto block_size = impl_->spectrum_block_size.load(std::memory_order_acquire);
  const auto channel = impl_->spectrum_channel.load(std::memory_order_acquire);
  if (block_size != impl_->spectrum_analyzer.FftSize() || channel != impl_->spectrum_analyzed_channel) {
    impl_->spectrum_analyzer = SpectrumAnalyzer(block_size);
    impl_->spectrum_analyzed_channel = channel;
  }
  // The newest block_size frames, zero-padded in front until the history has filled.
  std::vector<double> block(block_size, 0.0);
  const auto available = std::min(impl_->spectrum_history_count, block_size);
  const auto first = impl_->spectrum_history_count - available;
  for (std::uint32_t index = 0; index < available; ++index) {
    const double left = impl_->spectrum_history_left[first + index];
    const double right = impl_->spectrum_history_right[first + index];
    block[block_size - available + index] = channel == SpectrumChannel::kLeft ? left
      : channel == SpectrumChannel::kRight ? right : (left + right) * 0.5;
  }
  impl_->spectrum_analyzer.Analyze(block, static_cast<double>(drained_frames) / latest.sample_rate_hz);
  SpectrumFrame output{};
  output.graph_revision = latest.graph_revision;
  output.transport_epoch = latest.transport_epoch;
  output.sequence = ++impl_->spectrum_sequence;
  output.node_id = latest.node_id;
  output.sample_rate_hz = latest.sample_rate_hz;
  output.fft_size = block_size;
  output.bin_count = block_size / 2U;
  for (std::uint32_t bin = 0; bin < output.bin_count; ++bin) output.data[bin] = impl_->spectrum_analyzer.Level(bin);
  return output;
}

bool AudioHost::SetDeviceTapNode(const std::uint64_t node_id) {
  // The same nonblocking ownership gate as the spectrum selection, so the lookup cannot bind a removed identity.
  Impl::ControlSubmissionClaim claim{impl_->schedule_owner};
  if (!claim.acquired) return false;
  const daw_audio_core_handle core = impl_->active_core.load(std::memory_order_acquire);
  if (core == 0 || (node_id != 0 && !impl_->observation_lookups[impl_->active_observation_lookup.load(
    std::memory_order_acquire)].Contains(node_id))) return false;
  if (daw_audio_core_set_device_tap_node(core, node_id) != DAW_AUDIO_CORE_OK) return false;
  impl_->device_tap_selected_node.store(node_id, std::memory_order_release);
  return true;
}

bool AudioHost::WaitForDeviceTapFrame(const std::atomic<bool>* running) {
  std::unique_lock lock(impl_->device_tap_wait_mutex);
  impl_->device_tap_wait.wait(lock, [this, running] {
    return impl_->device_tap_observer.Ready()
      || (running != nullptr && !running->load(std::memory_order_acquire));
  });
  return !impl_->device_tap_observer.Empty();
}

std::optional<DeviceTapFrame> AudioHost::DrainDeviceTapFrame() {
  NativeDeviceTapObserver::Event event{};
  std::optional<DeviceTapFrame> frame;
  // Mean squares are summed weighted by frame count and divided once the blocks are all in.
  std::array<std::array<double, 4>, DAW_AUDIO_CORE_DEVICE_TAP_MAX_STAGES> squares{};
  std::uint64_t frames = 0;
  const auto selected_node = impl_->device_tap_selected_node.load(std::memory_order_acquire);
  while (impl_->device_tap_observer.Pop(event)) {
    const auto& block = event.block;
    if (block.node_id != selected_node) continue;
    const bool continues = frame && frame->block.node_id == block.node_id && frame->block.stage_count == block.stage_count
      && std::equal(block.stages, block.stages + block.stage_count, frame->block.stages,
        [](const auto& a, const auto& b) { return a.instance_id == b.instance_id && a.stage_index == b.stage_index; });
    if (!continues) {
      frame = DeviceTapFrame{.graph_revision = event.graph_revision, .transport_epoch = event.transport_epoch, .block = block};
      frames = 0;
      squares = {};
      frame->block.frame_count = 0;
      for (auto& stage : frame->block.stages) {
        stage.input_mean_square[0] = stage.input_mean_square[1] = stage.output_mean_square[0] = stage.output_mean_square[1] = 0.0F;
      }
    }
    frames += block.frame_count;
    for (std::uint32_t index = 0; index < block.stage_count; ++index) {
      const auto& stage = block.stages[index];
      auto& folded = frame->block.stages[index];
      const std::array<float, 4> mean_squares{
        stage.input_mean_square[0], stage.input_mean_square[1], stage.output_mean_square[0], stage.output_mean_square[1]};
      for (std::uint32_t channel = 0; channel < 4; ++channel) squares[index][channel] += static_cast<double>(mean_squares[channel]) * block.frame_count;
      for (std::uint32_t channel = 0; channel < 2; ++channel) {
        folded.input_peak[channel] = std::max(folded.input_peak[channel], stage.input_peak[channel]);
        folded.output_peak[channel] = std::max(folded.output_peak[channel], stage.output_peak[channel]);
      }
      folded.gain_reduction_db = std::max(folded.gain_reduction_db, stage.gain_reduction_db);
    }
    for (std::uint32_t word = 0; word < 4; ++word) frame->block.note_on_bits[word] |= block.note_on_bits[word];
    frame->block.active_voices = block.active_voices;
    frame->block.playhead_count = block.playhead_count;
    std::copy(std::begin(block.playheads), std::end(block.playheads), std::begin(frame->block.playheads));
    frame->graph_revision = event.graph_revision;
    frame->transport_epoch = event.transport_epoch;
  }
  if (!frame || frames == 0) return std::nullopt;
  frame->block.frame_count = static_cast<std::uint32_t>(std::min<std::uint64_t>(frames, UINT32_MAX));
  for (std::uint32_t index = 0; index < frame->block.stage_count; ++index) {
    auto& stage = frame->block.stages[index];
    for (std::uint32_t channel = 0; channel < 2; ++channel) {
      stage.input_mean_square[channel] = static_cast<float>(squares[index][channel] / static_cast<double>(frames));
      stage.output_mean_square[channel] = static_cast<float>(squares[index][2 + channel] / static_cast<double>(frames));
    }
  }
  frame->sequence = ++impl_->device_tap_sequence;
  return frame;
}

void AudioHost::WakeDeviceTapWait() {
  impl_->device_tap_wait.notify_all();
}

void AudioHost::WakeMeterWait() {
  impl_->meter_wait.notify_all();
}
void AudioHost::WakeSpectrumWait() {
  impl_->spectrum_wait.notify_all();
}

}  // namespace daw::audio_host_macos
