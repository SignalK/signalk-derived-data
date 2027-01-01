/**
 * Auto mode: picks the calculations whose inputs are available.
 *
 * Kept free of server and stream access so the selection rules can be
 * unit-tested; index.ts feeds it what the data model holds and wires
 * the result.
 */

import type { Calculation } from './types'

export type Mode = 'auto' | 'manual'

// Sensors on NMEA 2000 and similar buses report a few seconds after the
// server starts. Selecting earlier would start a calculation just before
// the sensor that makes it redundant shows up.
export const AUTO_START_DELAY_MS = 60_000
export const AUTO_POLL_INTERVAL_MS = 15_000
// Calculations from position and time alone, such as sun mode, run on
// almost every boat and recompute on each navigation.datetime update, so
// auto mode holds back unchanged values unless the user set a TTL.
export const AUTO_DEFAULT_TTL = 5

// The data model keeps the last value of a path after its source fell
// silent, so the mere presence of another source's value does not mean
// that source still provides the path. ForeignSourceTracker judges it
// from how the source's timestamps move from one poll to the next,
// measured on this server's clock. Comparing the timestamps with the
// clock instead would misjudge a source with a skewed clock, and every
// source while the server replays a recorded log.
//
// A source counts as live while its timestamp changed within the last
// two polls, so a source reporting a little slower than the poll does
// not drop out between two of its updates.
export const FOREIGN_LIVE_MS = 2 * AUTO_POLL_INTERVAL_MS
// A path another source holds is handed to a calculation only once that
// source has not updated it for this long. Long enough to ride out a
// gateway reconnect or a bus restart; a working sensor updates navigation
// and environment data every few seconds.
export const FOREIGN_RELEASE_MS = 8 * AUTO_POLL_INTERVAL_MS
// While a calculation writes the path, a returning source takes it back
// only after it has stayed live for this long. A single stray value then
// does not hand the path to a source that falls silent again and leaves
// that value standing until FOREIGN_RELEASE_MS has passed once more.
export const FOREIGN_RECLAIM_MS = 2 * AUTO_POLL_INTERVAL_MS

/**
 * Where two calculations write the same path, auto mode runs the first
 * one listed here that can run; the others are fallbacks. Entries are
 * calculation keys (`<group>/<optionKey>`), and a test fails when two
 * calculations that auto mode may choose share an output without an
 * entry here.
 *
 * When adding a calculation that writes a path another one writes:
 * 1. Add both keys here, preferred first.
 * 2. Say why in a comment.
 */
export const PREFERRED_CALCULATIONS: ReadonlyArray<readonly string[]> = [
  // The true wind direction is the direction the wind comes from over
  // ground, which Ground Wind computes together with angleTrueGround and
  // speedOverGround. The through-water True Wind Direction serves boats
  // without speed over ground, and Ground Wind from COG approximates the
  // ground wind vector on boats without a compass (no headingTrue).
  ['wind/groundWind', 'wind/directionTrue', 'wind/groundWindCog'],
  // (B) converts the true wind direction to magnetic. (A) adds the
  // apparent wind angle to the magnetic heading, the apparent wind
  // direction, and only fills in when there is no true wind direction.
  ['wind/directionMagnetic', 'wind/directionMagnetic2'],
  // Both read the through-water true wind angle; the speed through water
  // (B) matches it, the speed over ground (A) is the fallback.
  ['course data/vmg_Wind_STW', 'course data/vmg_Wind'],
  // Both are exact: the surface depth less the draft, or the transducer
  // depth less the transducer-to-keel offset. Which one runs follows from
  // which offset the user entered; the draft is the more common one.
  ['depth/belowKeel', 'depth/belowKeel_2']
]

export type AutoStatus =
  | { state: 'active' }
  | { state: 'waiting'; missing: string[] }
  | { state: 'fromSensor'; paths: string[] }
  | { state: 'fromCalculation'; paths: string[] }
  | { state: 'excluded' }

export interface DataModel {
  // Another source currently provides the output path; see
  // ForeignSourceTracker.
  providedElsewhere: (path: string) => boolean
  // The input path has a value from another source, however old. A
  // calculation fed by a source that fell silent stays subscribed; it
  // computes again when the source returns.
  hasForeignValue: (path: string) => boolean
  // getSelfPath(path) returns a value, from any source.
  hasValue: (path: string) => boolean
}

// A configuration without any settings means the plugin was enabled
// without its settings ever being saved, that is, a fresh install. A
// saved configuration without `mode` predates auto mode and stays manual.
export function resolveMode(config: object | undefined): Mode {
  if (!config || Object.keys(config).length === 0) return 'auto'
  return (config as { mode?: unknown }).mode === 'auto' ? 'auto' : 'manual'
}

/**
 * The timestamps of the values in a data model node, as getSelfPath
 * returns it, from sources other than `ownSource`. For a branch such as
 * `environment.moon` every leaf below it counts. A value without a
 * timestamp yields '', so it still counts as present.
 *
 * Input: { value: 1, $source: 'n2k.1', timestamp: 'T1',
 *          values: { 'n2k.1': { timestamp: 'T1' },
 *                    'derived-data': { timestamp: 'T2' } } }
 * Result for ownSource 'derived-data': ['T1']
 */
export function foreignTimestamps(node: unknown, ownSource: string): string[] {
  if (!node || typeof node !== 'object') return []
  const leaf = node as { $source?: unknown; values?: unknown }
  if (leaf.values && typeof leaf.values === 'object') {
    return Object.entries(leaf.values)
      .filter(([source]) => source !== ownSource)
      .map(([, value]) => timestampOf(value))
  }
  if (typeof leaf.$source === 'string') {
    return leaf.$source === ownSource ? [] : [timestampOf(leaf)]
  }
  if ('value' in leaf) return [timestampOf(leaf)]
  return Object.entries(node)
    .filter(([key]) => key !== 'meta')
    .flatMap(([, child]) => foreignTimestamps(child, ownSource))
}

function timestampOf(value: unknown): string {
  const timestamp = (value as { timestamp?: unknown } | null)?.timestamp
  return typeof timestamp === 'string' ? timestamp : ''
}

interface SourceActivity {
  // The foreign timestamps of the path, joined, as last seen.
  timestamps: string
  // When the timestamps last changed, by this server's clock.
  changedAt: number
  // Start of the current run of updates without a silent gap.
  liveSince: number
}

/**
 * Decides, poll by poll, whether another source provides a path, with
 * the hysteresis described at FOREIGN_LIVE_MS, FOREIGN_RELEASE_MS and
 * FOREIGN_RECLAIM_MS. A source seen for the first time counts as having
 * just updated, so auto mode never starts a calculation on a path whose
 * source it has not watched for FOREIGN_RELEASE_MS.
 */
export class ForeignSourceTracker {
  private readonly activity = new Map<string, SourceActivity>()

  /**
   * @param timestamps foreignTimestamps() of the path
   * @param producing whether a running calculation writes the path
   */
  provides(
    path: string,
    timestamps: string[],
    producing: boolean,
    now: number
  ): boolean {
    if (timestamps.length === 0) {
      this.activity.delete(path)
      return false
    }
    const joined = timestamps.join(',')
    let seen = this.activity.get(path)
    if (!seen) {
      seen = { timestamps: joined, changedAt: now, liveSince: now }
      this.activity.set(path, seen)
    } else if (seen.timestamps !== joined) {
      if (now - seen.changedAt >= FOREIGN_LIVE_MS) seen.liveSince = now
      seen.timestamps = joined
      seen.changedAt = now
    }

    const silentFor = now - seen.changedAt
    if (!producing) return silentFor < FOREIGN_RELEASE_MS
    return (
      silentFor < FOREIGN_LIVE_MS && now - seen.liveSince >= FOREIGN_RECLAIM_MS
    )
  }
}

export function calculationKey(calc: Calculation): string {
  return `${calc.group ?? ''}/${calc.optionKey}`
}

export function derivedFromOf(calc: Calculation): string[] {
  return typeof calc.derivedFrom === 'function'
    ? calc.derivedFrom()
    : calc.derivedFrom
}

// A calculation being phased out: flagged as deprecated, or retired with
// a note pointing to its replacement.
export function isDeprecated(calc: Calculation): boolean {
  return calc.deprecated === true || calc.retiredNote !== undefined
}

export function isAutoEligible(calc: Calculation): boolean {
  return (
    calc.auto !== false &&
    !isDeprecated(calc) &&
    calc.outputs !== undefined &&
    calc.outputs.length > 0
  )
}

// For each calculation key, the keys PREFERRED_CALCULATIONS ranks above it.
function preferredOver(): Map<string, string[]> {
  const result = new Map<string, string[]>()
  for (const ranking of PREFERRED_CALCULATIONS) {
    ranking.forEach((key, index) => {
      result.set(key, [...(result.get(key) ?? []), ...ranking.slice(0, index)])
    })
  }
  return result
}

/**
 * Decides which calculations run. A calculation is chosen when
 * - none of its outputs comes from another source, so the plugin never
 *   competes with a sensor on the same path,
 * - none of its outputs is written by another chosen calculation, with
 *   PREFERRED_CALCULATIONS deciding between alternatives,
 * - each input comes from another source or from a chosen calculation,
 *   so chains such as magnetic variation -> true heading -> true wind
 *   direction work, while two calculations that only feed each other
 *   (belowKeel and belowSurface) never start, and
 * - the vessel data it requires is set.
 *
 * A calculation runs whole or not at all: when another source provides
 * one of its outputs, its other outputs are left out too. The outputs of
 * one calculation come from one set of inputs and belong together; a set
 * mixing a sensor's true wind direction with this plugin's ground wind
 * angle would not agree with itself.
 *
 * A fallback waits until its preferred alternatives can no longer be
 * chosen, so the order holds even when the preferred calculation only
 * becomes possible further down a chain.
 */
export function selectCalculations(
  calculations: Calculation[],
  model: DataModel
): Map<string, AutoStatus> {
  const status = new Map<string, AutoStatus>()
  const produced = new Set<string>()
  const candidates: Calculation[] = []
  const preferred = preferredOver()

  for (const calc of calculations) {
    if (isAutoEligible(calc)) {
      candidates.push(calc)
    } else {
      status.set(calculationKey(calc), { state: 'excluded' })
    }
  }
  const candidateKeys = new Set(candidates.map(calculationKey))
  const isActive = (key: string) => status.get(key)?.state === 'active'

  // One pass chooses every calculation that can run and has no preferred
  // alternative left open. Only when such a pass chooses nothing does the
  // highest-ranked runnable fallback run, then strict passes resume.
  let allowFallback = false
  let deferred = new Set<string>()
  for (;;) {
    let chosen = false
    if (!allowFallback) deferred = new Set<string>()
    for (const calc of candidates) {
      const key = calculationKey(calc)
      if (isActive(key)) continue

      const outputs = calc.outputs!
      const fromSensor = outputs.filter((p) => model.providedElsewhere(p))
      if (fromSensor.length > 0) {
        status.set(key, { state: 'fromSensor', paths: fromSensor })
        continue
      }
      // Missing inputs come before a path another calculation writes, so
      // a preferred calculation that cannot run says what it waits for.
      const missing = [
        ...derivedFromOf(calc).filter(
          (p) => !produced.has(p) && !model.hasForeignValue(p)
        ),
        ...(calc.requires ?? []).filter((p) => !model.hasValue(p))
      ]
      if (missing.length > 0) {
        status.set(key, { state: 'waiting', missing })
        continue
      }
      const fromCalculation = outputs.filter((p) => produced.has(p))
      if (fromCalculation.length > 0) {
        status.set(key, { state: 'fromCalculation', paths: fromCalculation })
        continue
      }
      const higher = preferred.get(key) ?? []
      const preferredOpen = higher.some(
        (other) => candidateKeys.has(other) && !isActive(other)
      )
      if (preferredOpen) {
        if (!allowFallback) {
          deferred.add(key)
          continue
        }
        if (higher.some((other) => deferred.has(other))) continue
      }

      status.set(key, { state: 'active' })
      outputs.forEach((p) => produced.add(p))
      chosen = true
      if (preferredOpen) break
    }
    if (chosen) {
      allowFallback = false
    } else if (!allowFallback) {
      allowFallback = true
    } else {
      break
    }
  }
  return status
}

export function describeStatus(status: AutoStatus): string {
  switch (status.state) {
    case 'active':
      return 'auto: active'
    case 'waiting':
      return `auto: waiting for ${status.missing.join(', ')}`
    case 'fromSensor':
      return `auto: skipped, ${status.paths.join(', ')} already comes from another source`
    case 'fromCalculation':
      return `auto: skipped, ${status.paths.join(', ')} already comes from another calculation`
    case 'excluded':
      return 'auto: never enabled automatically'
  }
}

export interface Instances {
  engines: string[]
  batteries: string[]
  tanks: string[]
}

function childBranches(node: unknown): string[] {
  if (!node || typeof node !== 'object') return []
  return Object.entries(node)
    .filter(
      ([, child]) => child && typeof child === 'object' && !('value' in child)
    )
    .map(([key]) => key)
}

// Engines, batteries and tanks as they appear in the data model, in the
// `<type>.<id>` form the tank calculations take.
export function discoverInstances(
  getSelfPath: (path: string) => unknown
): Instances {
  const tanksNode = getSelfPath('tanks') as Record<string, unknown> | undefined
  return {
    engines: childBranches(getSelfPath('propulsion')),
    batteries: childBranches(getSelfPath('electrical.batteries')),
    tanks: childBranches(tanksNode).flatMap((type) =>
      childBranches(tanksNode![type]).map((id) => `${type}.${id}`)
    )
  }
}
