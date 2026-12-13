/**
 * Shared types for the signalk-derived-data plugin.
 *
 * `ServerApp` extends `ServerAPI` from `@signalk/server-api`, overriding
 * `streambundle`, `handleMessage`, and `registerDeltaInputHandler` to
 * use the plugin's local `SignalKDelta` shape and the reduced
 * `BaconStream`/`StreamBundle` types. The local delta types use
 * unbranded path strings and per-value timestamps, which the server-api
 * branded `Delta`/`PathValue` types do not model. The reduced bacon
 * shape keeps the plugin runnable against both baconjs 1.x and 3.x.
 */

import type { ServerAPI } from '@signalk/server-api'

export type { Position } from '@signalk/server-api'

// Bacon.js stream shape reduced to the methods the plugin uses. Both
// baconjs 1.x and 3.x expose these, which is why the plugin avoids
// requiring baconjs directly (see `combineStreams` in index.ts).
export interface BaconStream<T = unknown> {
  toProperty: (seed?: T) => BaconProperty<T>
  map: <U>(fn: (value: T) => U) => BaconStream<U>
  combine: <U, R>(
    other: BaconStream<U> | BaconProperty<U>,
    fn: (a: T, b: U) => R
  ) => BaconStream<R>
  changes?: () => BaconStream<T>
  debounceImmediate?: (ms: number) => BaconStream<T>
  skipDuplicates?: (fn: (before: T, after: T) => boolean) => BaconStream<T>
  onValue?: (fn: (value: T) => void) => () => void
}

export type BaconProperty<T = unknown> = BaconStream<T>

export interface StreamBundle {
  getSelfStream: (path: string) => BaconStream<unknown>
}

// A Signal K delta as emitted by the plugin. Most calculators return
// the "inner" form (list of path+value entries) and the plugin wraps
// them in a self-context update; cpa_tcpa additionally emits the full
// wrapped form with its own context.
export interface SignalKValue {
  path: string
  value: unknown
  timestamp?: string
}

export interface SignalKUpdate {
  values: SignalKValue[]
  source?: Record<string, unknown>
  timestamp?: string
}

export interface SignalKDelta {
  context: string
  updates: SignalKUpdate[]
}

// Description and units of a path, published once as `meta`.
export interface PathMeta {
  timeout?: number
  description?: string
  units?: string
}

export interface SignalKMetaDelta {
  context: string
  updates: Array<{ meta: Array<{ path: string; value: PathMeta }> }>
}

export type CalculatorOutput =
  SignalKValue[] | SignalKDelta[] | undefined | null | void

export type CalculatorFn = (...args: any[]) => CalculatorOutput

export interface CalculationTest {
  input: unknown[]
  selfData?: Record<string, unknown>
  expected?: SignalKValue[] | undefined
  expectedRange?: Array<{ path: string; value: number; delta: number }>
}

export interface Calculation {
  group?: string
  optionKey: string
  title: string
  derivedFrom: string[] | (() => string[])
  defaults?: unknown[]
  debounceDelay?: number
  ttl?: number
  properties?: Record<string, unknown> | (() => Record<string, unknown>)
  // Set on a calc that is being phased out. Where it is still enabled
  // it keeps running; otherwise its option is replaced in the config
  // schema by this note, so it can no longer be turned on.
  retiredNote?: string
  calculator: CalculatorFn
  // Paths the calculator writes. An entry may also be a branch (such as
  // `environment.moon`) that covers every path below it.
  outputs?: string[]
  // Vessel data the calculator reads with getSelfPath rather than from
  // a stream, given as the exact getSelfPath argument. Without it the
  // calculation produces no value, or a wrong one.
  requires?: string[]
  // false keeps the calculation out of auto mode.
  auto?: false
  // Set on a calculation kept for existing users while a replacement
  // exists; auto mode never starts it. The title should still say so,
  // since that is what the user reads.
  deprecated?: true
  stop?: () => void
  tests?: CalculationTest[]
  // Metadata for paths this calculation writes that the Signal K
  // specification does not define. Paths the specification defines get
  // their description and units from the server's path metadata
  // (@signalk/path-metadata); meta sent by a plugin overrides it, so
  // leave those paths out instead of publishing a second copy.
  meta?: Record<string, PathMeta>
  // Mutated at runtime by plugin.start() to carry the next allowed
  // emit timestamp for the ttl-throttled skip_function.
  nextOutput?: number
}

// load_calcs returns either a single Calculation, an array of them, or
// nothing per file; plugin.start flattens before use. `null` is a valid
// "skip me" return in addition to `undefined` — the runtime filter in
// `load_calcs` treats both as "no calculation" and `flattenCalcs`
// correctly ignores them via the `else if (c)` branch.
export type CalculationModule = Calculation | Calculation[] | undefined | null
export type CalculationFactory = (
  app: ServerApp,
  plugin: PluginInstance
) => CalculationModule

export interface PluginProperties {
  default_ttl?: number
  engine_instances?: string
  battery_instances?: string
  tank_instances?: string
  air_instances?: string
  traffic?: {
    notificationRange?: number
    notificationTimeLimit?: number
    sendNotifications?: boolean
    notificationZones?: Array<{
      range: number
      timeLimit: number
      level: string
      active?: boolean
    }>
    range?: number
    distanceToSelf?: boolean
    distanceToSelfTimelimit?: number
    timelimit?: number
  }
  [key: string]: unknown
}

export interface PluginInstance {
  id: string
  name?: string
  description?: string
  engines?: string[]
  batteries?: string[]
  tanks?: string[]
  air?: string[]
  properties?: PluginProperties
  [key: string]: unknown
}

export interface ServerApp extends Omit<
  ServerAPI,
  'streambundle' | 'handleMessage' | 'registerDeltaInputHandler'
> {
  // Local overrides keep the plugin working with the unbranded path
  // strings the calculators emit and with the reduced StreamBundle
  // shape that abstracts over baconjs versions.
  streambundle: StreamBundle
  handleMessage: (
    pluginId: string,
    delta: SignalKDelta | SignalKMetaDelta
  ) => void
  registerDeltaInputHandler?: (
    fn: (delta: SignalKDelta, next: (delta: SignalKDelta) => void) => void
  ) => void
}

export interface SignalKPluginDefinition {
  id: string
  name: string
  description: string
  schema: Record<string, unknown> | (() => Record<string, unknown>)
  uiSchema?: Record<string, unknown> | (() => Record<string, unknown>)
  start: (options: PluginProperties, restartPlugin?: () => void) => void
  stop: () => void
  [key: string]: unknown
}

// The plugin factory's return type. Extends the signalk-server plugin
// contract with the per-instance configuration the derived-data plugin
// carries after `start()` runs (engine/battery/tank lists).
export interface PluginState extends SignalKPluginDefinition {
  properties?: PluginProperties
  engines?: string[]
  batteries?: string[]
  tanks?: string[]
  air?: string[]
}
