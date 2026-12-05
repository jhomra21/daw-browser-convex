/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as assetFolders from "../assetFolders.js";
import type * as assets from "../assets.js";
import type * as automation from "../automation.js";
import type * as automationRowValues from "../automationRowValues.js";
import type * as clipSectionEdit from "../clipSectionEdit.js";
import type * as clipWrites from "../clipWrites.js";
import type * as clips from "../clips.js";
import type * as cloudBackups from "../cloudBackups.js";
import type * as control from "../control.js";
import type * as controlEffectiveValues from "../controlEffectiveValues.js";
import type * as controlExecution from "../controlExecution.js";
import type * as controlPreflight from "../controlPreflight.js";
import type * as controlProjection from "../controlProjection.js";
import type * as controlRecovery from "../controlRecovery.js";
import type * as controlSnapshot from "../controlSnapshot.js";
import type * as controlTrackFreezes from "../controlTrackFreezes.js";
import type * as effectRowParams from "../effectRowParams.js";
import type * as effects from "../effects.js";
import type * as errors from "../errors.js";
import type * as exports from "../exports.js";
import type * as identity from "../identity.js";
import type * as locators from "../locators.js";
import type * as midiMappings from "../midiMappings.js";
import type * as midiMappingsMigration from "../midiMappingsMigration.js";
import type * as mixerChannels from "../mixerChannels.js";
import type * as ownerships from "../ownerships.js";
import type * as projectAccess from "../projectAccess.js";
import type * as projectCascade from "../projectCascade.js";
import type * as projectMembership from "../projectMembership.js";
import type * as projectMixerSettings from "../projectMixerSettings.js";
import type * as projectRows from "../projectRows.js";
import type * as projects from "../projects.js";
import type * as r2Deletes from "../r2Deletes.js";
import type * as resumableAssetUploads from "../resumableAssetUploads.js";
import type * as resumableUploadLifecycle from "../resumableUploadLifecycle.js";
import type * as retention from "../retention.js";
import type * as sampleRows from "../sampleRows.js";
import type * as samples from "../samples.js";
import type * as shareInvites from "../shareInvites.js";
import type * as sharedChat from "../sharedChat.js";
import type * as sharedOperationResults from "../sharedOperationResults.js";
import type * as timeline from "../timeline.js";
import type * as trackFlatten from "../trackFlatten.js";
import type * as trackFreezeFingerprints from "../trackFreezeFingerprints.js";
import type * as trackFreezeGuards from "../trackFreezeGuards.js";
import type * as trackFreezes from "../trackFreezes.js";
import type * as trackRouting from "../trackRouting.js";
import type * as trackWrites from "../trackWrites.js";
import type * as tracks from "../tracks.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  assetFolders: typeof assetFolders;
  assets: typeof assets;
  automation: typeof automation;
  automationRowValues: typeof automationRowValues;
  clipSectionEdit: typeof clipSectionEdit;
  clipWrites: typeof clipWrites;
  clips: typeof clips;
  cloudBackups: typeof cloudBackups;
  control: typeof control;
  controlEffectiveValues: typeof controlEffectiveValues;
  controlExecution: typeof controlExecution;
  controlPreflight: typeof controlPreflight;
  controlProjection: typeof controlProjection;
  controlRecovery: typeof controlRecovery;
  controlSnapshot: typeof controlSnapshot;
  controlTrackFreezes: typeof controlTrackFreezes;
  effectRowParams: typeof effectRowParams;
  effects: typeof effects;
  errors: typeof errors;
  exports: typeof exports;
  identity: typeof identity;
  locators: typeof locators;
  midiMappings: typeof midiMappings;
  midiMappingsMigration: typeof midiMappingsMigration;
  mixerChannels: typeof mixerChannels;
  ownerships: typeof ownerships;
  projectAccess: typeof projectAccess;
  projectCascade: typeof projectCascade;
  projectMembership: typeof projectMembership;
  projectMixerSettings: typeof projectMixerSettings;
  projectRows: typeof projectRows;
  projects: typeof projects;
  r2Deletes: typeof r2Deletes;
  resumableAssetUploads: typeof resumableAssetUploads;
  resumableUploadLifecycle: typeof resumableUploadLifecycle;
  retention: typeof retention;
  sampleRows: typeof sampleRows;
  samples: typeof samples;
  shareInvites: typeof shareInvites;
  sharedChat: typeof sharedChat;
  sharedOperationResults: typeof sharedOperationResults;
  timeline: typeof timeline;
  trackFlatten: typeof trackFlatten;
  trackFreezeFingerprints: typeof trackFreezeFingerprints;
  trackFreezeGuards: typeof trackFreezeGuards;
  trackFreezes: typeof trackFreezes;
  trackRouting: typeof trackRouting;
  trackWrites: typeof trackWrites;
  tracks: typeof tracks;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
