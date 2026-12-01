// Drum Rack with 128 pads (Instruments Phase 2, step 2c; PLAN.md "Owner decisions"): one zone and one asset per pad on notes 0..127, plus
// the project's clip assets, through the public C API. One ctest per group (argv[1]); "levels" prints what the harness compares with the wasm.
#include "daw/audio_core.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <new>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr uint32_t kPads = 128;
constexpr uint32_t kAssets = 256;
constexpr uint32_t kSamplerZones = 32;
constexpr uint32_t kSampleFrames = 480;
// The harness renders the same schedule through the wasm: one note per slot, read between these frames of its slot.
constexpr uint32_t kSlot = 1024;
constexpr uint32_t kReadFrom = 64;
constexpr uint32_t kReadTo = 400;
int failures = 0;

uint64_t g_allocations = 0;
bool g_counting = false;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) { check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK); }

}  // namespace

void *operator new(std::size_t size) {
  if (g_counting) ++g_allocations;
  if (void *memory = std::malloc(size == 0 ? 1 : size)) return memory;
  throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return operator new(size); }
void operator delete(void *memory) noexcept { std::free(memory); }
void operator delete[](void *memory) noexcept { std::free(memory); }
void operator delete(void *memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void *memory, std::size_t) noexcept { std::free(memory); }

namespace {

// Pad `note` holds a constant sample of (note + 1) / 256, so the level a note reaches says which pad answered.
float pad_value(uint32_t note) { return static_cast<float>(note + 1) / 256.0F; }

struct Rack {
  daw_audio_core_handle core = 0;
  // The core reads an asset's planes where they were registered.
  std::vector<std::vector<float>> samples;
  std::deque<std::array<const float *, 1>> plane_tables;
  std::vector<daw_audio_asset_handle> assets;
  std::vector<daw_audio_sample_zone> zones;
  uint32_t sequence = 0;
  uint32_t instrument_kind = DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK;

  explicit Rack(uint32_t first_pad = 0, uint32_t pad_count = kPads, uint32_t max_assets = kAssets, uint32_t kind = DAW_AUDIO_INSTRUMENT_KIND_DRUM_RACK) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2,
      .max_assets = max_assets, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    instrument_kind = kind;
    prepare(1);
    samples.reserve(pad_count + kAssets);
    for (uint32_t pad = first_pad; pad < first_pad + pad_count; ++pad) {
      samples.emplace_back(kSampleFrames, pad_value(pad));
      assets.push_back(create_asset(samples.back()));
      zones.push_back({.asset = assets.back(), .key_low = pad, .key_high = pad, .velocity_low = 1, .velocity_high = 127, .root_note = pad, .gain = 1.0F,
        .playback_mode = DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT, .start_frame = 0, .end_frame = kSampleFrames, .envelope_mode = DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER});
    }
  }
  ~Rack() { daw_audio_core_destroy(core); }

  void prepare(uint32_t revision) {
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .instrument = {.kind = instrument_kind, .version = 1, .voice_capacity = 32}},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = revision,
      .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
  }
  Rack(const Rack &) = delete;
  Rack &operator=(const Rack &) = delete;

  daw_audio_asset_handle create_asset(const std::vector<float> &sample, daw_audio_core_result *result = nullptr) {
    const float *const *planes = plane_tables.emplace_back(std::array<const float *, 1>{sample.data()}).data();
    const daw_audio_asset_descriptor descriptor{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .revision = 1, .byte_length = sample.size() * sizeof(float),
      .frame_count = static_cast<uint32_t>(sample.size()), .sample_rate_hz = kRate, .channel_count = 1, .planes = planes};
    daw_audio_asset_handle handle = 0;
    const daw_audio_core_result created = daw_audio_core_create_asset(core, &descriptor, &handle);
    if (result != nullptr) *result = created;
    else expect_ok(created, "asset");
    return handle;
  }

  daw_audio_sampler_state state(uint32_t zone_count) const {
    return {.version = 1, .zone_count = zone_count, .amp_sustain = 1.0F, .amp_release_ms = 6.0F, .filter_mode = DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS,
      .filter_cutoff_hz = 20000.0F, .filter_resonance = 0.7F, .lfo_rate_hz = 1.0F, .retrigger = 1,
      .interpolation = DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD};
  }

  daw_audio_core_result configure() {
    const daw_audio_sampler_state sampler = state(static_cast<uint32_t>(zones.size()));
    return daw_audio_core_configure_sampler(core, 1, &sampler, zones.data());
  }

  void start() {
    expect_ok(configure(), "configure the rack");
    expect_ok(daw_audio_core_publish(core, 1), "publish");
    const daw_audio_transport_state transport{.epoch = 1, .running = 1};
    expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
  }

  // One note per slot, in the order `notes` gives; returns the left output.
  std::vector<float> play(const std::vector<uint32_t> &notes) {
    std::vector<float> out;
    for (uint32_t position = 0; position < notes.size() * kSlot; position += 128) {
      std::vector<daw_audio_instrument_event> events;
      if (position % kSlot == 0) {
        const uint32_t index = position / kSlot;
        events.push_back({.node_id = 1, .note_id = index + 1, .sequence = ++sequence, .epoch = 1, .frame_offset = 0,
          .type = DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, .note = notes[index], .value = 1.0F});
      }
      std::array<float, 128> left{}, right{};
      float *outputs[]{left.data(), right.data()};
      const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = 128, .channel_count = 2, .outputs = outputs,
        .graph_revision = 1, .transport_epoch = 1, .instrument_event_count = static_cast<uint32_t>(events.size()),
        .instrument_events = events.empty() ? nullptr : events.data()};
      g_counting = true;
      const daw_audio_core_result processed = daw_audio_core_process(core, &request);
      g_counting = false;
      expect_ok(processed, "process");
      out.insert(out.end(), left.begin(), left.end());
    }
    return out;
  }
};

double slot_level(const std::vector<float> &out, uint32_t index) {
  double sum = 0.0;
  for (uint32_t frame = kReadFrom; frame < kReadTo; ++frame) sum += out[index * kSlot + frame];
  return sum / (kReadTo - kReadFrom);
}

std::vector<uint32_t> all_notes() {
  std::vector<uint32_t> notes(kPads);
  for (uint32_t note = 0; note < kPads; ++note) notes[note] = note;
  return notes;
}

// Every note 0..127 answers with its own pad's sample: the level of note n is (n + 1) times the level of note 0.
void every_note_plays_its_pad() {
  Rack rack;
  rack.start();
  const std::vector<float> out = rack.play(all_notes());
  const double unit = slot_level(out, 0);
  check(unit > 0.0, "note 0 sounds", unit, 1.0);
  for (uint32_t note = 0; note < kPads; ++note) {
    const double ratio = slot_level(out, note) / std::max(unit, 1e-12);
    check(std::fabs(ratio - (note + 1)) < 0.01 * (note + 1), "note plays its own pad's sample", ratio, note + 1);
  }
}

// A 16-pad rack (notes 36 to 51) owns 16 zones and 16 assets: every other note is silent and no slot is spent on it.
void empty_pads_cost_nothing() {
  Rack rack(36, 16, 16);
  rack.start();
  check(rack.zones.size() == 16 && rack.assets.size() == 16, "16 pads hold 16 zones and 16 assets", rack.zones.size(), 16);
  const std::vector<float> out = rack.play(all_notes());
  for (uint32_t note = 0; note < kPads; ++note) {
    const bool pad = note >= 36 && note < 52;
    const double level = std::fabs(slot_level(out, note));
    check(pad ? level > 0.0 : level == 0.0, pad ? "a pad's note sounds" : "a note without a pad is silent", level, pad ? 1.0 : 0.0);
  }
}

// The zone limit is 128 for a drum rack and stays 32 for a sampler; the asset limit holds 128 pads plus 128 clip assets.
void limits() {
  {
    Rack rack;
    expect_ok(rack.configure(), "128 pads are accepted");
    std::vector<float> clip(kSampleFrames, 0.1F);
    for (uint32_t index = kPads; index < kAssets; ++index) rack.create_asset(clip);
    daw_audio_core_result overflow = DAW_AUDIO_CORE_OK;
    rack.create_asset(clip, &overflow);
    check(overflow == DAW_AUDIO_CORE_CAPACITY_EXCEEDED, "the 257th asset is refused", overflow, DAW_AUDIO_CORE_CAPACITY_EXCEEDED);
    rack.zones.push_back(rack.zones.back());
    check(rack.configure() != DAW_AUDIO_CORE_OK, "129 pads are refused");
  }
  {
    Rack sampler(0, kSamplerZones, kAssets, DAW_AUDIO_INSTRUMENT_KIND_SAMPLER);
    for (daw_audio_sample_zone &zone : sampler.zones) {
      zone.key_low = 0;
      zone.key_high = 127;
    }
    expect_ok(sampler.configure(), "32 sampler zones are accepted");
    sampler.zones.push_back(sampler.zones.back());
    check(sampler.configure() != DAW_AUDIO_CORE_OK, "33 sampler zones are refused");
  }
  const daw_audio_core_config too_many{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2,
    .max_assets = kAssets + 1, .sample_rate_hz = kRate};
  daw_audio_core_handle core = 0;
  check(daw_audio_core_create(&too_many, &core) != DAW_AUDIO_CORE_OK, "a core of 257 assets is refused");
}

// Zone and cursor storage is sized for 128: rendering the last pad and re-publishing a full rack allocate nothing.
void realtime() {
  Rack rack;
  rack.start();
  g_allocations = 0;
  rack.play(all_notes());
  check(g_allocations == 0, "rendering 128 pads allocates nothing", static_cast<double>(g_allocations), 0.0);
}

// Renders blocks of the rack at `revision`; a note-on at the first block when `note` is set.
std::vector<float> render(Rack &rack, uint32_t revision, uint32_t blocks, int32_t note, float velocity) {
  std::vector<float> out;
  for (uint32_t block = 0; block < blocks; ++block) {
    daw_audio_instrument_event event{.node_id = 1, .note_id = 1, .sequence = ++rack.sequence, .epoch = 1, .frame_offset = 0,
      .type = DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, .note = static_cast<uint32_t>(note), .value = velocity};
    const bool trigger = block == 0 && note >= 0;
    std::array<float, 128> left{}, right{};
    float *outputs[]{left.data(), right.data()};
    const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = 128, .channel_count = 2, .outputs = outputs,
      .graph_revision = revision, .transport_epoch = 1, .instrument_event_count = trigger ? 1u : 0u, .instrument_events = trigger ? &event : nullptr};
    expect_ok(daw_audio_core_process(rack.core, &request), "process");
    out.insert(out.end(), left.begin(), left.end());
  }
  return out;
}

// A one-pad rack over a rising ramp, its zone shaped by `shape`, played at velocity 0.5 for 100 ms.
void configure_pad(Rack &rack, void (*shape)(daw_audio_sample_zone &)) {
  constexpr uint32_t frames = 4800;
  rack.samples.emplace_back(frames);
  for (uint32_t frame = 0; frame < frames; ++frame) rack.samples.back()[frame] = 0.1F + 0.8F * static_cast<float>(frame) / frames;
  daw_audio_sample_zone &zone = rack.zones[0];
  zone.asset = rack.create_asset(rack.samples.back());
  zone.end_frame = frames;
  zone.ahd = 1;
  zone.attack_ms = 1.0F;
  zone.hold_ms = 10.0F;
  zone.decay_ms = 40.0F;
  shape(zone);
}

// A kept Drum Rack whose pad is edited in one field and republished must render what a rack built with that pad renders, and
// something other than the pad before the edit; every field of a zone has to reach the renderer.
void pad_edit(const char *what, void (*edit)(daw_audio_sample_zone &)) {
  const auto base = [](daw_audio_sample_zone &) {};
  Rack kept(0, 1, 4);
  configure_pad(kept, base);
  kept.start();
  const std::vector<float> before = render(kept, 1, 64, 0, 0.5F);
  edit(kept.zones[0]);
  kept.prepare(2);
  expect_ok(kept.configure(), "reconfigure the edited pad");
  expect_ok(daw_audio_core_publish(kept.core, 2), "republish");
  render(kept, 2, 64, -1, 0.0F);
  const std::vector<float> after = render(kept, 2, 64, 0, 0.5F);
  Rack fresh(0, 1, 4);
  configure_pad(fresh, edit);
  fresh.start();
  const std::vector<float> expected = render(fresh, 1, 64, 0, 0.5F);
  double edited = 0.0, wrong = 0.0;
  for (size_t index = 0; index < after.size(); ++index) {
    edited = std::max(edited, static_cast<double>(std::fabs(expected[index] - before[index])));
    wrong = std::max(wrong, static_cast<double>(std::fabs(after[index] - expected[index])));
  }
  check(edited > 0.01, what, edited, 0.01);
  check(wrong < 1e-4, what, wrong, 0.0);
}

void pad_fields_republish() {
  pad_edit("attack_ms reaches the renderer", [](daw_audio_sample_zone &zone) { zone.attack_ms = 30.0F; });
  pad_edit("hold_ms reaches the renderer", [](daw_audio_sample_zone &zone) { zone.hold_ms = 25.0F; });
  pad_edit("decay_ms reaches the renderer", [](daw_audio_sample_zone &zone) { zone.decay_ms = 15.0F; });
  pad_edit("velocity_floor reaches the renderer", [](daw_audio_sample_zone &zone) { zone.velocity_floor = 1.0F; });
  pad_edit("reverse reaches the renderer", [](daw_audio_sample_zone &zone) { zone.reverse = 1; });
  pad_edit("ahd reaches the renderer", [](daw_audio_sample_zone &zone) { zone.ahd = 0; });
  pad_edit("gain still edits in place", [](daw_audio_sample_zone &zone) { zone.gain = 0.5F; });
}

void print_levels() {
  Rack rack;
  rack.start();
  const std::vector<float> out = rack.play(all_notes());
  for (uint32_t note = 0; note < kPads; ++note) std::printf("%.6f\n", slot_level(out, note));
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  const auto is = [group](const char *name) { return std::strcmp(group, name) == 0; };
  if (is("every-note")) every_note_plays_its_pad();
  else if (is("empty-pads")) empty_pads_cost_nothing();
  else if (is("limits")) limits();
  else if (is("realtime")) realtime();
  else if (is("pad-fields-republish")) pad_fields_republish();
  else if (is("levels")) {
    print_levels();
    return 0;
  } else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
