#include "audio_core_internal.h"


extern "C" uint32_t daw_audio_core_get_abi_version(void) {
  return DAW_AUDIO_CORE_ABI_VERSION;
}

extern "C" daw_audio_core_result daw_audio_core_create(
  const daw_audio_core_config *config,
  daw_audio_core_handle *out_core) {
  if (config == nullptr || out_core == nullptr) return DAW_AUDIO_CORE_INVALID_ARGUMENT;
  if (!valid_abi(config->abi_version)) return DAW_AUDIO_CORE_UNSUPPORTED_VERSION;
  if (!valid_config(*config)) return DAW_AUDIO_CORE_CAPACITY_EXCEEDED;
  Core *core = new (std::nothrow) Core;
  if (core == nullptr) return DAW_AUDIO_CORE_CAPACITY_EXCEEDED;
  if (!initialize_core_storage(*core)) {
    delete core;
    return DAW_AUDIO_CORE_CAPACITY_EXCEEDED;
  }
  core->config = *config;
  if (!allocate_graph_stage_buffers(*core)) {
    delete core;
    return DAW_AUDIO_CORE_CAPACITY_EXCEEDED;
  }
  prepare_resampler();
  *out_core = to_handle(core);
  return DAW_AUDIO_CORE_OK;
}

extern "C" void daw_audio_core_destroy(daw_audio_core_handle core) {
  delete to_core(core);
}

static_assert(sizeof(daw_audio_device_stage_levels) == 56 && sizeof(daw_audio_device_tap_block) == 968,
  "the device tap block is read from Wasm memory and copied onto the native wire at these offsets");

extern "C" daw_audio_core_result daw_audio_core_set_device_tap_node(daw_audio_core_handle core, uint64_t node_id) {
  Core *target = to_core(core);
  if (target == nullptr) return DAW_AUDIO_CORE_INVALID_ARGUMENT;
  target->device_tap.selected_node.store(node_id, std::memory_order_release);
  return DAW_AUDIO_CORE_OK;
}

static_assert(sizeof(daw_audio_meter_entry) == 24 && sizeof(daw_audio_meter_block) == 8 + 24 * DAW_AUDIO_CORE_METER_MAX_NODES
    && DAW_AUDIO_CORE_METER_MAX_NODES == kMaximumLiveNodes,
  "the meter block is read from Wasm memory at these offsets, one entry for each live node");

extern "C" daw_audio_core_result daw_audio_core_set_meters_enabled(daw_audio_core_handle core, uint32_t enabled) {
  Core *target = to_core(core);
  if (target == nullptr) return DAW_AUDIO_CORE_INVALID_ARGUMENT;
  target->meter.enabled.store(enabled, std::memory_order_release);
  return DAW_AUDIO_CORE_OK;
}

extern "C" const daw_audio_meter_block *daw_audio_core_meters(daw_audio_core_handle core) {
  const Core *target = to_core(core);
  return target == nullptr ? nullptr : &target->meter.block;
}

extern "C" const daw_audio_device_tap_block *daw_audio_core_device_tap(daw_audio_core_handle core) {
  const Core *target = to_core(core);
  return target == nullptr ? nullptr : &target->device_tap.block;
}
