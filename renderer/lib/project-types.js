// Pure resolver for the per-workspace projectTypes + featureOverrides fields.
// All renderer code that asks "is feature X visible for this project?" or
// "what starters / accent / welcome copy should this project show?" goes
// through here so behaviour stays consistent.
//
// ── Resolution contract ────────────────────────────────────────────────────
//   isFeatureEnabled(workspace, key)
//     0. If consumer mode is on AND `key` is in the consumer force-off set
//        (git / review / devScripts / terminal / minimap) → return false.
//        See `lib/consumer-mode.js` for why.
//     1. If workspace.featureOverrides[key] is an explicit boolean → return it.
//        (`null` / `undefined` / missing-key all count as "not overridden".)
//     2. Otherwise, take the **union** of every selected type's defaults map.
//        A feature is on if ANY selected type enables it.
//     3. Fall back to the `code` type when the workspace has no usable types.
//
//   accentForWorkspace / welcomeCopyForWorkspace
//     "First selected type wins." Deterministic, easy for users to reason
//     about ("the type at the top of the chip row sets the colour"). When
//     consumer mode is on, the legacy `code` id is remapped to `research`
//     before this lookup runs, so existing workspaces look natural for
//     non-devs without a data migration.
//
//   startersForWorkspace
//     Concatenate starters from each selected type in order, dedupe by
//     prompt text, cap at MAX_STARTERS so the welcome view stays readable.
//     Same code → research remap as accent / welcome copy.
//
//   bodyFeatureClasses
//     Emits both `feat-on-X` and `feat-off-X` (mutually exclusive) for
//     every key in FEATURE_KEYS — lets CSS rules be straightforward
//     attribute selectors and lets tests grep deterministically.

import {
  FEATURE_KEYS,
  PROJECT_TYPES_BY_ID,
  PROJECT_TYPE_IDS,
  DEFAULT_PROJECT_TYPES
} from '../state/constants.js';
import {
  isConsumerMode,
  CONSUMER_FORCE_OFF_FEATURES,
  remapTypeIdsForConsumer
} from './consumer-mode.js';

const MAX_STARTERS = 6;
const FALLBACK_TYPE_ID = DEFAULT_PROJECT_TYPES[0];   // 'code'

// Normalised list of type ids for a workspace. Drops unknown ids and falls
// back to the default when nothing is left — guarantees the resolver can
// always reach a real type entry.
export function workspaceTypes(workspace) {
  const raw = Array.isArray(workspace?.projectTypes) ? workspace.projectTypes : [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id !== 'string') continue;
    if (!PROJECT_TYPE_IDS.has(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length ? out : [...DEFAULT_PROJECT_TYPES];
}

// Read a sparse override; explicit boolean wins, anything else (missing
// key, null, undefined) → "no override, fall through to type union".
function readOverride(workspace, featureKey) {
  const overrides = workspace?.featureOverrides;
  if (!overrides || typeof overrides !== 'object') return undefined;
  if (!(featureKey in overrides)) return undefined;
  const value = overrides[featureKey];
  if (value === null || value === undefined) return undefined;
  return Boolean(value);
}

// Union over selected types' defaults. Used as the fallback when no
// override exists for the feature.
function unionFromTypes(typeIds, featureKey) {
  for (const id of typeIds) {
    const type = PROJECT_TYPES_BY_ID[id];
    if (type?.defaults?.[featureKey] === true) return true;
  }
  return false;
}

export function isFeatureEnabled(workspace, featureKey) {
  if (!FEATURE_KEYS.includes(featureKey)) return false;
  // Consumer mode: coding-only features are forced off. Beats both per-
  // workspace overrides and the type-union default. The override is
  // deliberately one-way — a user can't opt back in without flipping
  // CONSUMER_MODE in constants.js.
  if (isConsumerMode() && CONSUMER_FORCE_OFF_FEATURES.has(featureKey)) return false;
  const override = readOverride(workspace, featureKey);
  if (override !== undefined) return override;
  return unionFromTypes(workspaceTypes(workspace), featureKey);
}

// First selected type wins for accent / welcome copy. Deterministic. In
// consumer mode the legacy `code` id is dropped from the candidate list
// (and replaced with the consumer default) so existing `projectTypes:
// ['code']` workspaces inherit a friendly accent + non-coding welcome copy
// instead of the developer experience.
function firstType(workspace) {
  const ids = remapTypeIdsForConsumer(workspaceTypes(workspace));
  return PROJECT_TYPES_BY_ID[ids[0]] || PROJECT_TYPES_BY_ID[FALLBACK_TYPE_ID];
}

export function accentForWorkspace(workspace) {
  return firstType(workspace).accent;
}

export function welcomeCopyForWorkspace(workspace) {
  return { ...firstType(workspace).welcome };
}

// Concatenate per-type starter lists, dedupe by prompt, cap at MAX_STARTERS.
// When the `starters` feature is overridden off, return [] so callers can
// hide the row without each one re-checking the override. In consumer mode
// the iteration uses the remapped type list, so a `code` workspace shows
// research starters instead of "Explore my codebase" / "Debug an issue".
export function startersForWorkspace(workspace) {
  if (!isFeatureEnabled(workspace, 'starters')) return [];
  const ids = remapTypeIdsForConsumer(workspaceTypes(workspace));
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    const starters = PROJECT_TYPES_BY_ID[id]?.starters || [];
    for (const starter of starters) {
      if (out.length >= MAX_STARTERS) return out;
      const promptKey = String(starter.prompt || '').trim();
      if (!promptKey || seen.has(promptKey)) continue;
      seen.add(promptKey);
      out.push(starter);
    }
  }
  return out;
}

// CSS hook for every gateable feature. Emitting both states (on/off)
// avoids "missing class means default" ambiguity in stylesheets.
export function bodyFeatureClasses(workspace) {
  const out = [];
  for (const key of FEATURE_KEYS) {
    out.push(isFeatureEnabled(workspace, key) ? `feat-on-${key}` : `feat-off-${key}`);
  }
  return out;
}

// Identifier for the active project type (first selected). Useful when the
// renderer needs to set a single body data-attribute (e.g. for accent
// theming via a CSS custom-property override block). In consumer mode the
// remapped id is returned, so `code` workspaces report `research` here.
export function activeProjectTypeId(workspace) {
  return firstType(workspace).id;
}
