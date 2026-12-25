/**
 * Turns the plugin's JSON Schema into the flat catalog the config panel
 * renders. The schema is dense (groups, intermingled calc toggles and
 * extras, instance-templated optionKeys, a mode selector), so the panel
 * walks it once here instead of in the React tree. Kept free of React so
 * it can be unit tested.
 */

export type PathStatus = 'ok' | 'null' | 'missing'

export type Mode = 'auto' | 'manual'

// Mirrors AutoStatus['state'] in src/auto.ts, which the plugin publishes
// as `x-autoState` on each calc toggle while auto mode runs.
// When adding a state there, add it here and to AUTO_STATE_STYLE in
// PluginConfigurationPanel.tsx.
export type AutoState =
  'active' | 'waiting' | 'fromSensor' | 'fromCalculation' | 'excluded'

const AUTO_STATES: ReadonlySet<string> = new Set<AutoState>([
  'active',
  'waiting',
  'fromSensor',
  'fromCalculation',
  'excluded'
])

export interface Calc {
  optionKey: string
  /** Calculator label with the `[paths]` suffix already stripped. */
  title: string
  /** Marks `❗DEPRECATED` calcs so the row can de-emphasise them. */
  deprecated: boolean
  /** Required SignalK paths parsed from the schema title. */
  paths: string[]
  /** Calc-specific config fields (anything in the group that isn't another calc toggle). */
  extras: ExtraField[]
  /** What auto mode did with this calc; absent unless auto mode runs. */
  autoState?: AutoState
  /** Human-readable auto status, without the leading `auto: `. */
  autoDescription?: string
}

export interface Group {
  name: string
  title: string
  /** Note to the user, e.g. where a retired calculation moved to. */
  description?: string
  calcs: Calc[]
}

export type ExtraField =
  | NumberField
  | StringField
  | BooleanField
  | EnumField
  | ArrayObjectField
  | UnknownField

interface BaseField {
  key: string
  title: string
  description?: string
  default?: unknown
}
export interface NumberField extends BaseField {
  type: 'number'
}
export interface StringField extends BaseField {
  type: 'string'
}
export interface BooleanField extends BaseField {
  type: 'boolean'
}
export interface EnumField extends BaseField {
  type: 'enum'
  enum: Array<string | number>
  /** Option labels, parallel to `enum`; the raw values are shown without them. */
  labels?: string[]
}
export interface ArrayObjectField extends BaseField {
  type: 'array-object'
  itemFields: ExtraField[]
  /** Keys every row needs a value for. */
  required: string[]
}
export interface UnknownField extends BaseField {
  type: 'unknown'
  raw: unknown
}

export interface Catalog {
  /** The auto/manual selector; absent for plugin versions without one. */
  mode?: EnumField
  globals: ExtraField[]
  groups: Group[]
}

// Schema property shapes (loose: schemas come over the wire as `unknown`)

export interface SchemaProperty {
  type?: string
  title?: string
  description?: string
  default?: unknown
  enum?: Array<string | number>
  oneOf?: Array<{ const?: string | number; title?: string }>
  properties?: Record<string, SchemaProperty>
  items?: SchemaProperty
  required?: string[]
  'x-autoState'?: string
}

export interface PluginSchema extends SchemaProperty {
  properties?: Record<string, SchemaProperty>
}

export interface PluginUiSchema {
  'ui:order'?: string[]
  [groupName: string]: unknown
}

const MODE_KEY = 'mode'

const GLOBAL_KEYS = new Set([
  'default_ttl',
  'engine_instances',
  'battery_instances',
  'tank_instances',
  'air_instances'
])

// Schema titles for calc toggles end with the bracketed path list, e.g.
//   `Outside air density [environment.outside.temperature(👍), ...]`
// Extras (number, enum, sub-toggle) never carry this suffix. Used to pick
// calc rows out of the otherwise-flat group property bag.
const TITLE_BRACKET_RE = /\s*\[(.+)\]$/

// Strip the inline status emoji `(👍)`, `(❎)`, `(❌)` the schema injects
// per path. The panel renders its own live status icons from
// `/signalk/v1/api/vessels/self` instead.
const PATH_SUFFIX_RE = /\([^)]*\)$/

// The auto status description starts with this prefix, e.g.
//   `auto: waiting for navigation.magneticVariation`
// The panel shows it under an "auto" label, so the prefix is dropped.
const AUTO_DESCRIPTION_PREFIX = 'auto: '

export function parseCalcTitle(rawTitle: string): {
  title: string
  paths: string[]
  deprecated: boolean
} {
  let title = rawTitle
  let deprecated = false
  if (title.startsWith('❗')) {
    deprecated = true
    title = title.slice(1)
  }
  const m = TITLE_BRACKET_RE.exec(title)
  if (!m) return { title, paths: [], deprecated }
  const head = title.slice(0, m.index)
  const paths = m[1]!.split(', ').map((p) => p.replace(PATH_SUFFIX_RE, ''))
  return { title: head.trim(), paths, deprecated }
}

export function toExtraField(key: string, prop: SchemaProperty): ExtraField {
  const base: BaseField = {
    key,
    title: prop.title ?? key,
    description: prop.description,
    default: prop.default
  }
  if (prop.enum && prop.enum.length > 0) {
    return { ...base, type: 'enum', enum: prop.enum }
  }
  // `oneOf` with a `const` per option is how a schema gives enum options a
  // label, e.g. { const: 'auto', title: 'Auto: run every calculation ...' }
  const options = (prop.oneOf ?? []).filter(
    (o): o is { const: string | number; title?: string } => o.const != null
  )
  if (options.length > 0) {
    return {
      ...base,
      type: 'enum',
      enum: options.map((o) => o.const),
      labels: options.map((o) => o.title ?? String(o.const))
    }
  }
  if (
    prop.type === 'array' &&
    prop.items &&
    prop.items.type === 'object' &&
    prop.items.properties
  ) {
    const itemFields = Object.entries(prop.items.properties).map(([k, v]) =>
      toExtraField(k, v)
    )
    return {
      ...base,
      type: 'array-object',
      itemFields,
      required: prop.items.required ?? []
    }
  }
  if (prop.type === 'number') return { ...base, type: 'number' }
  if (prop.type === 'string') return { ...base, type: 'string' }
  if (prop.type === 'boolean') return { ...base, type: 'boolean' }
  return { ...base, type: 'unknown', raw: prop }
}

export function isCalcToggle(prop: SchemaProperty): boolean {
  return (
    prop.type === 'boolean' && !!prop.title && TITLE_BRACKET_RE.test(prop.title)
  )
}

function autoStatusOf(
  prop: SchemaProperty
): Pick<Calc, 'autoState' | 'autoDescription'> {
  const state = prop['x-autoState']
  if (state === undefined || !AUTO_STATES.has(state)) return {}
  const description = prop.description ?? ''
  return {
    autoState: state as AutoState,
    autoDescription: description.startsWith(AUTO_DESCRIPTION_PREFIX)
      ? description.slice(AUTO_DESCRIPTION_PREFIX.length)
      : description
  }
}

export function buildCatalog(
  schema: PluginSchema,
  uiSchema: PluginUiSchema
): Catalog {
  const props = schema.properties ?? {}
  const order = uiSchema['ui:order'] ?? Object.keys(props)

  let mode: EnumField | undefined
  const globals: ExtraField[] = []
  const groups: Group[] = []

  for (const key of order) {
    const prop = props[key]
    if (!prop) continue
    if (key === MODE_KEY) {
      const field = toExtraField(key, prop)
      if (field.type === 'enum') mode = field
      continue
    }
    if (GLOBAL_KEYS.has(key)) {
      globals.push(toExtraField(key, prop))
      continue
    }
    if (prop.type !== 'object' || !prop.properties) continue

    // Walk the group's ui:order, pairing extras with their preceding calc.
    const groupUi =
      (uiSchema[key] as { 'ui:order'?: string[] } | undefined) ?? {}
    const groupOrder = groupUi['ui:order'] ?? Object.keys(prop.properties)
    const calcs: Calc[] = []
    let current: Calc | null = null
    for (const innerKey of groupOrder) {
      const inner = prop.properties[innerKey]
      if (!inner) continue
      if (isCalcToggle(inner)) {
        const parsed = parseCalcTitle(inner.title!)
        current = {
          optionKey: innerKey,
          title: parsed.title,
          deprecated: parsed.deprecated,
          paths: parsed.paths,
          extras: [],
          ...autoStatusOf(inner)
        }
        calcs.push(current)
      } else if (current) {
        current.extras.push(toExtraField(innerKey, inner))
      } else {
        // Extras before any calc (rare): drop them onto a synthetic calc
        // labelled with the group name so they still get rendered.
        current = {
          optionKey: '__group_extras__',
          title: '(group-level settings)',
          deprecated: false,
          paths: [],
          extras: [toExtraField(innerKey, inner)]
        }
        calcs.push(current)
      }
    }

    groups.push({
      name: key,
      title: prop.title ?? key,
      description: prop.description,
      calcs
    })
  }

  return { mode, globals, groups }
}

/**
 * The mode the plugin runs in for this configuration. An unsaved `mode`
 * falls back to the schema default, which the plugin derives from the
 * saved configuration (an empty one means auto).
 */
export function effectiveMode(
  catalog: Catalog,
  config: Record<string, unknown>
): Mode | undefined {
  if (!catalog.mode) return undefined
  const value = config[MODE_KEY] ?? catalog.mode.default
  return value === 'auto' || value === 'manual' ? value : undefined
}

type Row = Record<string, unknown>

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fillDefaults(fields: ExtraField[], values: Row): Row {
  const filled = { ...values }
  for (const field of fields) {
    const value = filled[field.key]
    if (value === undefined) {
      if (field.default !== undefined) filled[field.key] = field.default
    } else if (field.type === 'array-object' && Array.isArray(value)) {
      filled[field.key] = value.map((row: unknown) =>
        isRow(row) ? fillDefaults(field.itemFields, row) : row
      )
    }
  }
  return filled
}

/**
 * The configuration to save.
 *
 * The effective mode is always written: the plugin treats a non-empty
 * configuration without `mode` as manual, so saving any other setting
 * would otherwise switch an auto mode user to manual.
 *
 * Unset calculation settings are written with the default the panel shows
 * for them, because not every calculation applies the schema default
 * itself. Globals stay unset: the plugin handles those, and the TTL
 * default depends on the mode.
 */
export function configForSave(
  catalog: Catalog,
  config: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...config }
  const mode = effectiveMode(catalog, config)
  if (mode) result[MODE_KEY] = mode
  for (const group of catalog.groups) {
    const saved = config[group.name]
    const filled = fillDefaults(
      group.calcs.flatMap((calc) => calc.extras),
      isRow(saved) ? saved : {}
    )
    if (Object.keys(filled).length > 0) result[group.name] = filled
  }
  return result
}

export interface IncompleteRow {
  group: string
  optionKey: string
  message: string
}

/**
 * List rows that lack a required value, e.g. a tank calibration with a
 * level but no volume. The calculations compute with every row they get,
 * so such a row must not be saved.
 */
export function incompleteRows(
  catalog: Catalog,
  config: Record<string, unknown>
): IncompleteRow[] {
  const problems: IncompleteRow[] = []
  for (const group of catalog.groups) {
    const values = config[group.name]
    if (!isRow(values)) continue
    for (const calc of group.calcs) {
      for (const field of calc.extras) {
        const rows = values[field.key]
        if (field.type !== 'array-object' || !Array.isArray(rows)) continue
        rows.forEach((row: unknown, i) => {
          const missing = field.itemFields.filter(
            (f) =>
              field.required.includes(f.key) &&
              (!isRow(row) || row[f.key] == null)
          )
          if (missing.length === 0) return
          problems.push({
            group: group.name,
            optionKey: calc.optionKey,
            message:
              `${calc.title}, ${field.title}, row ${i + 1}: enter ` +
              missing.map((f) => f.title).join(' and ')
          })
        })
      }
    }
  }
  return problems
}
