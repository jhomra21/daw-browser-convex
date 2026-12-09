#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <array>
#include <chrono>
#include <algorithm>
#include <bit>
#include <deque>
#include <atomic>
#include <vector>
#include <utility>

#include "daw/audio_core.h"
#include "daw/audio_host_protocol_generated.h"
#include "../../src/recording-spool.h"

namespace daw::audio_host_macos {

constexpr std::uint32_t kMaximumParkedNativeVsts = 4;
constexpr std::uint32_t kParkedNativeVstAgeMs = 60'000;

namespace detail {

inline constexpr std::size_t kRealtimeDurationHistogramBuckets = 32;

[[nodiscard]] inline constexpr std::size_t RealtimeDurationHistogramBucket(
  const std::uint64_t duration_nanoseconds
) noexcept {
  return duration_nanoseconds == 0
    ? 0
    : std::min<std::size_t>(
      kRealtimeDurationHistogramBuckets - 1,
      static_cast<std::size_t>(std::bit_width(duration_nanoseconds) - 1)
    );
}

// What the output callbacks cost since the previous Take. Average load is callback / buffer; peak is the
// worst single callback, in millionths of its own buffer time.
struct CpuLoadSample {
  std::uint64_t callback_nanoseconds = 0;
  std::uint64_t buffer_nanoseconds = 0;
  std::uint64_t peak_load_per_million = 0;
};

// Lock-free and allocation-free so the output callback can feed it. Take is read-and-reset: every field is
// exchanged on its own, so a callback that lands between two exchanges is counted whole in the next interval.
class CpuLoadAccumulator {
 public:
  void Record(
    const std::uint32_t frame_count,
    const std::uint32_t sample_rate_hz,
    const std::uint64_t duration_nanoseconds
  ) noexcept {
    if (frame_count == 0 || sample_rate_hz == 0) return;
    const std::uint64_t buffer_nanoseconds = static_cast<std::uint64_t>(frame_count) * 1'000'000'000ULL / sample_rate_hz;
    if (buffer_nanoseconds == 0) return;
    const std::uint64_t load = duration_nanoseconds * 1'000'000ULL / buffer_nanoseconds;
    callback_nanoseconds_.fetch_add(duration_nanoseconds, std::memory_order_relaxed);
    buffer_nanoseconds_.fetch_add(buffer_nanoseconds, std::memory_order_relaxed);
    auto peak = peak_load_per_million_.load(std::memory_order_relaxed);
    while (load > peak && !peak_load_per_million_.compare_exchange_weak(
      peak, load, std::memory_order_relaxed, std::memory_order_relaxed)) {}
  }

  [[nodiscard]] CpuLoadSample Take() noexcept {
    return {
      .callback_nanoseconds = callback_nanoseconds_.exchange(0, std::memory_order_relaxed),
      .buffer_nanoseconds = buffer_nanoseconds_.exchange(0, std::memory_order_relaxed),
      .peak_load_per_million = peak_load_per_million_.exchange(0, std::memory_order_relaxed),
    };
  }

 private:
  std::atomic<std::uint64_t> callback_nanoseconds_ = 0;
  std::atomic<std::uint64_t> buffer_nanoseconds_ = 0;
  std::atomic<std::uint64_t> peak_load_per_million_ = 0;
};

template <typename PublishTerminal, typename Stop>
bool PublishOfflineTerminalBeforeStop(PublishTerminal&& publish_terminal, Stop&& stop) {
  const auto published = publish_terminal();
  stop();
  return published;
}

constexpr bool NativeVstWatchdogShouldMiss(
  const bool realtime_started,
  const std::uint32_t sample_rate_hz,
  const std::uint32_t frame_count,
  std::uint64_t& missed_frames
) noexcept {
  // Callbacks are paced by wall time, so missed frames are elapsed time: a live plug-in that is late keeps
  // yielding silence and is only given up on after a quarter second (half a second before the first block).
  const auto limit_frames = realtime_started ? sample_rate_hz / 4 : sample_rate_hz / 2;
  missed_frames += frame_count;
  return missed_frames >= (limit_frames == 0 ? 1U : limit_frames);
}

// A block is queued for playback only if it completed within one block of its due callback. A later block is
// still worker progress (it frees its slot and restarts the watchdog) but would play up to the watchdog limit late.
constexpr bool NativeVstBlockIsPlayable(const std::uint64_t missed_frames, const std::uint64_t block_frames) noexcept {
  return missed_frames <= block_frames;
}

}  // namespace detail

struct ControlFrame {
  ControlType type;
  std::vector<std::uint8_t> payload;
};

std::optional<ControlFrame> DecodeControlFrame(std::span<const std::uint8_t> bytes);
std::vector<std::uint8_t> EncodeControlFrame(ControlType type, std::span<const std::uint8_t> payload);

// Every request that names an existing VST3 attachment carries its id as a little-endian length and the bytes.
bool ReadNativeInstanceId(std::span<const std::uint8_t> payload, std::size_t& offset, std::string& instance_id);

std::string CoreAudioDeviceId(std::string_view uid);
std::optional<std::string> CoreAudioDeviceUid(std::string_view device_id);

enum class CoreAudioDeviceRole {
  kOutput,
  kRecordingInput,
};

struct HostConfig {
  std::string device_uid;
  std::uint32_t sample_rate_hz;
  std::uint32_t max_frames_per_block;
  std::uint32_t channel_count;
  std::uint32_t revision;
};

enum class NativeVstRole : std::uint8_t {
  kEffect = 1,
  kInstrument = 2,
};

struct NativeVstWorkerTransportConfig {
  std::uint32_t slot_count = 0;
  std::uint32_t maximum_frames = 0;
  std::uint32_t input_channels = 0;
  std::uint32_t output_channels = 0;
  std::uint32_t maximum_events_per_block = 0;
};

struct NativeVstEditorStatus {
  bool success = false;
  bool owned = false;
  bool supported = false;
  bool open = false;
  std::uint32_t width = 0;
  std::uint32_t height = 0;
};

struct NativeVstEditorAnchor {
  std::int32_t x = 0;
  std::int32_t y = 0;
};

/* Native-control-only attachment data. It intentionally contains resolved
 * paths and never crosses project, Wasm, preload, or renderer boundaries. */
struct NativeVstAttachment {
  std::uint64_t graph_node_id = 0;
  std::uint32_t stage_index = 0;
  std::uint32_t source_index = 0;
  std::string instance_id;
  std::string class_id;
  std::string vendor_id;
  std::string canonical_bundle_path;
  std::string canonical_executable_path;
  std::uint8_t architecture = 0;
  std::array<std::uint8_t, 32> bundle_fingerprint{};
  std::array<std::uint8_t, 32> binary_fingerprint{};
  std::uint32_t scanner_catalog_version = 0;
  NativeVstRole role = NativeVstRole::kEffect;
  std::uint32_t input_layout = 0;
  std::uint32_t output_layout = 0;
  std::uint32_t declared_latency_frames = 0;
  std::optional<std::uint32_t> declared_tail_frames;
  bool infinite_tail = false;
  std::uint32_t transport_latency_frames = 0;
  bool playback_enabled = false;
  bool render_enabled = true;
  std::vector<std::uint8_t> initial_state;
  std::string initial_state_sha256;
  std::vector<std::uint32_t> parameter_ids;
  std::vector<std::pair<std::uint32_t, double>> initial_parameter_values;
  NativeVstWorkerTransportConfig transport{};
};

struct Diagnostics {
  struct DurationQuantiles {
    std::uint64_t p50_nanoseconds = 0;
    std::uint64_t p95_nanoseconds = 0;
    std::uint64_t p99_nanoseconds = 0;
    std::uint64_t maximum_nanoseconds = 0;
  };
  struct RealtimePerformance {
    std::uint32_t sample_rate_hz = 0;
    std::uint32_t frames_per_callback = 0;
    std::uint64_t observation_count = 0;
    DurationQuantiles processing;
    std::uint64_t deadline_misses = 0;
  };
  struct VstWorkerPerformance {
    std::uint32_t active_workers = 0;
    std::uint64_t observation_count = 0;
    DurationQuantiles processing;
    std::uint64_t deadline_misses = 0;
    std::uint64_t watchdog_misses = 0;
    std::uint64_t faults = 0;
    std::uint64_t restarts = 0;
  };
  struct WorkerAutomation {
    std::uint32_t accepted_points;
    std::uint32_t last_parameter_id;
    std::uint32_t transport_epoch;
    std::uint64_t sequence;
    std::string instance_id;
  };
  std::optional<WorkerAutomation> worker_automation;
  RealtimePerformance realtime_performance;
  VstWorkerPerformance vst_worker_performance;
  LifecycleState state;
  std::uint64_t callbacks;
  std::uint64_t split_blocks;
  std::uint64_t rejected_blocks;
  std::uint32_t active_revision;
  std::uint32_t prepared_revision;
  std::uint32_t retired_revision;
  std::uint32_t transport_epoch;
  std::uint64_t render_epoch;
  std::uint32_t installed_assets;
  std::int64_t transport_frame;
  RejectedBlockReason last_rejected_reason;
  std::uint64_t last_rejected_callback;
  std::uint64_t last_rejected_render_epoch;
  std::uint32_t last_rejected_transport_epoch;
  std::uint32_t last_rejected_core_result;
  std::uint32_t last_rejected_frame_count;
  std::uint32_t last_rejected_channel_count;
  std::uint32_t last_rejected_processor_event_count;
  std::uint32_t last_rejected_instrument_event_count;
  std::uint32_t last_rejected_graph_revision;
};

[[nodiscard]] inline std::optional<Diagnostics::WorkerAutomation> SelectWorkerAutomation(
  std::optional<Diagnostics::WorkerAutomation> selected,
  const Diagnostics::WorkerAutomation& candidate,
  const std::uint32_t epoch
) {
  if (candidate.transport_epoch == epoch
    && (!selected || candidate.sequence > selected->sequence
      || (candidate.sequence == selected->sequence && candidate.instance_id < selected->instance_id))) {
    return candidate;
  }
  return selected;
}

struct GraphRevisionStatus {
  GraphRevisionStatusCode code = GraphRevisionStatusCode::kInvalidRevision;
  GraphRevisionContinuity continuity = GraphRevisionContinuity::kNotEvaluated;
  std::uint32_t requested_revision = 0;
  std::uint32_t active_revision = 0;
  std::uint32_t prepared_revision = 0;
  std::uint32_t retired_revision = 0;
  std::uint64_t render_epoch = 0;
  std::int64_t publication_frame = 0;
  std::uint32_t diagnostic_code = 0;
  std::uint64_t requested_publication_frame = 0;
  std::uint64_t progress_frame = 0;
  std::uint32_t transport_epoch = 0;
};

enum class NativeVstWorkerHealth : std::uint32_t {
  kStarting = 0,
  kReady = 1,
  kStopping = 2,
  kStopped = 3,
  kFaulted = 4,
};

struct WorkerNotification {
  WorkerNotificationKind kind = WorkerNotificationKind::kFault;
  std::uint32_t graph_revision = 0;
  std::uint64_t graph_node_id = 0;
  std::string instance_id;
  std::uint32_t value = 0;
  std::uint32_t parameter_id = 0;
  double normalized_value = 0.0;
};

class WorkerNotificationQueue final {
 public:
  static constexpr std::size_t kCapacity = 64;

  bool Push(WorkerNotification notification);
  [[nodiscard]] bool Empty() const noexcept { return notifications_.empty(); }
  WorkerNotification Pop();

 private:
  static bool IsParameterEdit(const WorkerNotification& notification) noexcept {
    return notification.kind == WorkerNotificationKind::kParameterEdit;
  }
  static bool IsCritical(const WorkerNotification& notification) noexcept {
    return notification.kind == WorkerNotificationKind::kRestart
      || notification.kind == WorkerNotificationKind::kFault;
  }

  std::deque<WorkerNotification> notifications_;
};

WorkerNotification IdentifyWorkerNotification(
  const NativeVstAttachment& attachment,
  std::uint32_t graph_revision,
  WorkerNotificationKind kind,
  std::uint32_t value,
  std::uint32_t parameter_id = 0,
  double normalized_value = 0.0);

struct RecordingConfig {
  std::string device_uid;
  std::uint32_t generation = 0;
  std::uint64_t session_id = 0;
  std::uint32_t channel_count = 0;
  std::array<std::uint32_t, DAW_AUDIO_RECORDING_CAPTURE_MAX_CHANNELS> input_channels{};
  float gain = 1.0F;
  std::int32_t polarity = 1;
  std::int64_t punch_start_frame = 0;
  std::int64_t punch_end_frame = -1;
  bool monitoring = false;
  // The graph node the take records onto. 0 binds none.
  std::uint64_t target_node_id = 0;
};

struct RecordingBlock {
  std::uint32_t generation = 0;
  std::uint64_t session_id = 0;
  std::uint64_t sequence = 0;
  std::uint32_t frame_count = 0;
  std::uint32_t channel_count = 0;
  float rms = 0.0F;
  float peak = 0.0F;
  std::vector<float> samples;
};

struct RecordingStatus {
  std::uint32_t generation = 0;
  std::uint64_t session_id = 0;
  std::int64_t timeline_frame = 0;
  std::uint64_t captured_frames = 0;
  std::uint64_t dropped_frames = 0;
  std::uint32_t dropped_blocks = 0;
  std::uint32_t available_blocks = 0;
  std::uint32_t queued_blocks = 0;
  float rms = 0.0F;
  float peak = 0.0F;
  bool fatal = false;
  bool active = false;
  bool configured = false;
  SpoolSnapshot spool;
  std::uint64_t file_device = 0;
  std::uint64_t file_inode = 0;
  std::uint32_t sample_rate_hz = 0;
  std::uint32_t channel_count = 0;
};

struct RecordingMessage {
  std::optional<RecordingBlock> block;
  RecordingStatus status;
};
class RecordingStatusChannel {
 public:
  void Publish(RecordingStatus status);
  std::optional<RecordingStatus> Wait(std::uint64_t& revision, const std::atomic<bool>& running);
  void Wake();
 private:
  std::mutex mutex_;
  std::condition_variable changed_;
  std::uint64_t revision_ = 0;
  std::optional<RecordingStatus> latest_;
};

struct MeterEntry {
  std::uint64_t node_id = 0;
  float left_rms = 0.0F;
  float right_rms = 0.0F;
  float left_peak = 0.0F;
  float right_peak = 0.0F;
};

struct MeterBatch {
  std::uint32_t graph_revision = 0;
  std::uint32_t transport_epoch = 0;
  std::uint64_t sequence = 0;
  std::uint32_t entry_count = 0;
  std::array<MeterEntry, kMaximumMeterEntries> entries{};
};

enum class SpectrumChannel : std::uint32_t { kBoth = 0, kLeft = 1, kRight = 2 };

struct SpectrumSettings {
  std::uint32_t block_size = 2048;
  SpectrumChannel channel = SpectrumChannel::kBoth;
};

struct SpectrumFrame {
  std::uint32_t graph_revision = 0;
  std::uint32_t transport_epoch = 0;
  std::uint64_t sequence = 0;
  std::uint64_t node_id = 0;
  std::uint32_t sample_rate_hz = 0;
  std::uint32_t fft_size = 0;
  std::uint32_t bin_count = 0;
  std::array<float, kMaximumSpectrumBins> data{};
};

// The core's device tap block for the selected node, folded over the render blocks since the last frame: mean squares
// weighted by frame count, peaks and gain reduction at their maximum, every note struck, and the latest voices and playheads.
struct DeviceTapFrame {
  std::uint32_t graph_revision = 0;
  std::uint32_t transport_epoch = 0;
  std::uint64_t sequence = 0;
  daw_audio_device_tap_block block{};
};

struct ScheduleProgress {
  std::uint64_t admission_capacity_generation = 0;
  std::uint64_t latency_completion_generation = 0;
  std::uint32_t revision = 0;
  std::uint32_t epoch = 0;
  std::uint64_t progress_sequence = 0;
  std::uint64_t rendered_through_frame = 0;
  std::uint64_t accepted_through_frame = 0;
  std::uint64_t last_accepted_window_id = 0;
  std::uint64_t applied_transport_transition_id = 0;
  std::uint64_t applied_urgent_sequence = 0;
  std::uint64_t applied_processor_sequence = 0;
  bool running = false;
  bool schedule_complete = false;
  std::uint32_t instrument_credits = 0;
  std::uint32_t source_credits = 0;
  std::uint32_t automation_credits = 0;
  // The last claimed processor patch whose result was reported. Token 0 means none.
  std::uint64_t processor_patch_resolved_token = 0;
  std::uint32_t processor_patch_resolved_result = 0;
};

struct ProcessorPatchStatus {
  ProcessorPatchOutcome outcome = ProcessorPatchOutcome::kRefused;
  ProcessorPatchRefusal refusal = ProcessorPatchRefusal::kUnavailable;
  std::uint32_t core_result = 0;  // kStageFailed / kApplyFailed only
  std::uint64_t token = 0;        // kClaimed: the claim; kClaimPending: the blocking claim; otherwise 0
};

std::vector<std::uint8_t> EncodeScheduleProgress(const ScheduleProgress& progress);

class AudioHost;
#if defined(DAW_AUDIO_HOST_TEST_PATCH_CLAIM) && DAW_AUDIO_HOST_TEST_PATCH_CLAIM == 1
}  // namespace daw::audio_host_macos
namespace daw::plugin_host { struct WorkerDiagnostic; }
namespace daw::audio_core { struct NativeGraphNodeRender; }
namespace daw::audio_host_macos {
// Private test copy only: drives attached workers that run without a plug-in.
struct AudioHostTestAccess {
  enum class Ownership { kAbsent, kStaged, kActive, kParked, kRetired };
  static void SetParkedAge(AudioHost& host, std::chrono::milliseconds age);
  // Whether a processor patch request is posted and the callback has not taken it yet.
  static bool ProcessorPatchPosted(AudioHost& host);
  static Ownership AttachmentOwnership(AudioHost& host, std::string_view instance_id);
  static void UseNoPluginWorkers(bool use);
  static void UseWorkerExecutable(std::string path);
  static bool PublishWorkerDiagnostic(AudioHost& host, std::string_view instance_id,
    const daw::plugin_host::WorkerDiagnostic& diagnostic);
  static std::uint64_t WorkerGeneration(AudioHost& host, std::string_view instance_id);
  static int WorkerProcessGroup(AudioHost& host, std::string_view instance_id);
  // Runs one realtime callback block through the attachment, as the graph would.
  static void ProcessWorkerBlock(AudioHost& host, std::string_view instance_id,
    const daw::audio_core::NativeGraphNodeRender& render);
  static std::uint64_t WatchdogMisses(AudioHost& host, std::string_view instance_id);
  // Whether every block the attachment has submitted has been completed by its worker.
  static bool AllSubmittedBlocksCompleted(AudioHost& host, std::string_view instance_id);
};
#endif
class RecordingInputDevice {
 public:
  virtual ~RecordingInputDevice() = default;
  virtual bool Start(std::string_view uid, std::uint32_t rate, std::uint32_t channels, AudioHost* host, void** session);
  virtual void Stop(void* session);
  virtual std::uint32_t Rate(std::string_view uid);
};

class AudioHost {
 public:
  explicit AudioHost(RecordingSpoolService* spool = nullptr, RecordingInputDevice* recording_device = nullptr,
    std::shared_ptr<RecordingStatusChannel> recording_status = {}, const char* evidence_directory = nullptr);
  ~AudioHost();
  AudioHost(const AudioHost&) = delete;
  AudioHost& operator=(const AudioHost&) = delete;

  bool Configure(const HostConfig& config);
  bool PrepareAndPublishGraph(std::uint32_t revision, std::span<const std::uint8_t> snapshot);
  GraphRevisionStatus PrepareGraphRevision(std::uint32_t revision, std::span<const std::uint8_t> snapshot,
    std::uint64_t requested_frame = 0);
  bool ConfigureInstrumentStates(std::span<const std::uint8_t> payload);
  // Control-thread diagnostics. Locks are retained until safe asset release.
  std::uint64_t instrumentLockedBytes() const;
  std::uint64_t instrumentResidentBudgetBytes() const;
  std::string_view instrumentPreparationError() const;
  // Control thread. False until Configure builds a core: requests that need one are unavailable, not refused.
  bool HasAudioCore() const;
  GraphRevisionStatus PublishGraphRevision(std::uint32_t revision, std::uint64_t requested_frame = 0);
  GraphRevisionStatus InspectGraphRevision(std::uint32_t revision);
  GraphRevisionStatus RollbackGraphRevision(std::uint32_t revision);
  GraphRevisionStatus RetireGraphRevision(std::uint32_t revision);
  bool QueueParameterEvents(std::span<const std::uint8_t> payload);
  ProcessorPatchStatus QueueProcessorStatePatch(std::span<const std::uint8_t> payload);
  bool QueueInstrumentEvents(std::span<const std::uint8_t> payload);
  bool QueueSourceEvents(std::span<const std::uint8_t> payload);
  bool QueueNativeVstParameterEvents(std::span<const std::uint8_t> payload);
  bool QueueNativeVstMidiEvents(std::span<const std::uint8_t> payload);
  bool SetNativeVstState(std::span<const std::uint8_t> payload);
  std::optional<std::vector<std::uint8_t>> GetNativeVstState(std::span<const std::uint8_t> payload);
  void ProcessNativeVstControl();
  // Event-driven control-thread resource collection, never called by audio.
  int controlWakeDescriptor() const;
  void DrainControlWake();
  bool InstallAsset(
    std::uint32_t asset_id,
    std::uint32_t frame_count,
    std::uint32_t sample_rate_hz,
    std::uint32_t channel_count,
    std::uint64_t content_hash_prefix,
    std::span<const float> samples);
  bool CreateMappedAsset(
    std::uint32_t asset_id,
    std::uint64_t frame_count,
    std::uint32_t sample_rate_hz,
    std::uint32_t channel_count,
    std::uint64_t content_hash_prefix);
  bool WriteMappedAssetPage(
    std::uint32_t asset_id,
    std::uint64_t start_frame,
    std::uint32_t frame_count,
    std::span<const float> samples);
  bool PrepareMappedAssetRange(
    std::uint32_t asset_id,
    std::uint64_t start_frame,
    std::uint64_t frame_count);
  bool ReleaseAsset(std::uint32_t asset_id);
  std::string_view assetOperationError() const;
  // A positive-BPM command reusing the current running transition stages
  // musical context into an unpublished graph bank. Publication applies it at
  // the bank's seam; rollback discards it. It never locates the transport.
  bool SetTransport(
    std::uint32_t epoch,
    bool running,
    std::int64_t frame,
    double bpm = 0.0,
    std::uint32_t time_signature_numerator = 0,
    std::uint32_t time_signature_denominator = 0,
    bool cycle_active = false,
    double cycle_start_sec = 0.0,
    double cycle_end_sec = 0.0,
    std::uint64_t transition_id = 0
  );
  bool QueueScheduleWindow(std::span<const std::uint8_t> payload);
  std::string_view scheduleWindowError() const;
  bool ReenableVstScheduleAutomation(std::span<const std::uint8_t> payload);
  bool ConfigureRecording(const RecordingConfig& config, SpoolRequest request);
  RecordingStatus RecordingSnapshot() const;
  bool StartRecording();
  bool StopRecording(std::optional<std::int64_t> stop_frame);
  bool CancelRecording();
  void NotifyOutputDeviceLost();
  void NotifyRecordingDeviceLost();
  std::optional<RecordingMessage> WaitForRecordingMessage(
    std::uint64_t last_status_revision,
    const std::atomic<bool>* running);
  void WakeRecordingWait();
  std::optional<WorkerNotification> WaitForWorkerNotification(const std::atomic<bool>* running);
  bool WaitForMeterBatch(const std::atomic<bool>* running);
  std::optional<MeterBatch> DrainMeterBatch();
  bool SetSpectrumNode(std::uint64_t node_id, SpectrumSettings settings = {});
  bool WaitForSpectrumFrame(const std::atomic<bool>* running);
  std::optional<SpectrumFrame> DrainSpectrumFrame();
  // Selects the node whose chain and instrument the core measures; 0 stops. False when the node is not in the graph.
  bool SetDeviceTapNode(std::uint64_t node_id);
  bool WaitForDeviceTapFrame(const std::atomic<bool>* running);
  std::optional<DeviceTapFrame> DrainDeviceTapFrame();
  bool WaitForScheduleProgress(const std::atomic<bool>* running);
  std::optional<ScheduleProgress> DrainScheduleProgress();
  void WakeWorkerNotificationWait();
  void WakeMeterWait();
  void WakeSpectrumWait();
  void WakeDeviceTapWait();
  void WakeScheduleProgressWait();
  std::uint64_t recordingStatusRevision() const;
  std::uint64_t appliedUrgentSequence() const;
  bool AttachNativeVst(const NativeVstAttachment& attachment);
  std::optional<NativeVstWorkerHealth> NativeVstHealth(std::string_view instance_id) const;
  std::optional<NativeVstEditorStatus> ExecuteNativeVstEditorCommand(
    std::string_view instance_id,
    NativeVstEditorCommand command,
    std::uint32_t width = 0,
    std::uint32_t height = 0,
    std::optional<NativeVstEditorAnchor> anchor = std::nullopt);
  bool DetachVstReference(std::string_view instance_id);
  bool Start();
  bool StartOffline();
  bool StartDiagnosticMode();
  void Stop(const std::string& reason = "unspecified");
  void Teardown();
  bool Retire(std::uint32_t revision);
  bool ProcessPlanar(std::span<const float* const> input, std::span<float* const> output, std::uint32_t frame_count);
  bool ProcessRecordingPlanar(std::span<const float* const> input, std::uint32_t frame_count);
  void RecordOutputCallback(std::uint32_t frame_count, std::uint64_t duration_nanoseconds) noexcept;
  Diagnostics diagnostics() const;
  // Read-and-reset: covers the callbacks since the previous call, stopped transport included.
  detail::CpuLoadSample TakeCpuLoad() noexcept;
  LifecycleState lifecycleState() const;
  DeviceReadinessReason readinessReason() const;

 private:
#if defined(DAW_AUDIO_HOST_TEST_PATCH_CLAIM) && DAW_AUDIO_HOST_TEST_PATCH_CLAIM == 1
  friend struct AudioHostTestAccess;
#endif
  void AdvanceRecording();
  struct Impl;
  Impl* impl_;
};

struct AudioDevice {
  std::string uid;
  std::string name;
  std::uint32_t input_channels;
  std::uint32_t output_channels;
  std::uint32_t nominal_sample_rate_hz;
  std::uint32_t maximum_frames_per_block;
  bool available;
};

std::vector<AudioDevice> EnumerateDevices();
std::optional<AudioDevice> SelectOutputDevice(std::optional<std::string_view> preferred_uid);
std::optional<AudioDevice> SelectInputDevice(std::optional<std::string_view> preferred_uid);
void NotifyCoreAudioDeviceLost(AudioHost& host, CoreAudioDeviceRole role);
bool StartCoreAudioDevice(
  std::string_view uid,
  std::uint32_t sample_rate_hz,
  std::uint32_t channel_count,
  AudioHost* host,
  void** session);
void StopCoreAudioDevice(void* session);
bool StartCoreAudioInputDevice(
  std::string_view uid,
  std::uint32_t sample_rate_hz,
  std::uint32_t channel_count,
  AudioHost* host,
  void** session);

}  // namespace daw::audio_host_macos
