/**
 * Custom config panel for the derived-data plugin, loaded by the
 * signalk-server admin UI through Module Federation. Shows the auto/manual
 * mode, the global settings and every calculation with the live
 * availability of its input paths; in auto mode it also shows what auto
 * mode did with each calculation.
 */
import React, {
  useState,
  useEffect,
  useCallback,
  useId,
  useMemo,
  useRef
} from 'react'
import type { CSSProperties } from 'react'

import {
  buildCatalog,
  configForSave,
  effectiveMode,
  incompleteRows
} from './catalog'
import type {
  ArrayObjectField,
  AutoState,
  Calc,
  Catalog,
  EnumField,
  ExtraField,
  PathStatus,
  PluginSchema,
  PluginUiSchema
} from './catalog'

interface PluginMeta {
  id: string
  schema: PluginSchema
  uiSchema?: PluginUiSchema
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const S: Record<string, CSSProperties> = {
  root: {
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    color: '#333',
    padding: '16px 0'
  },
  desc: { fontSize: 13, color: '#666', marginBottom: 12 },
  legend: {
    fontSize: 12,
    color: '#666',
    marginBottom: 14,
    display: 'flex',
    flexWrap: 'wrap',
    gap: 14,
    alignItems: 'center'
  },
  legendItem: { display: 'flex', alignItems: 'center', gap: 4 },
  card: {
    border: '1px solid #e0e0e0',
    borderRadius: 8,
    padding: 12,
    marginBottom: 10,
    background: '#fff'
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    padding: 0,
    border: 'none',
    background: 'none',
    textAlign: 'left',
    marginBottom: 4
  },
  groupNote: { fontSize: 12, color: '#666', padding: '4px 0' },
  groupTitle: {
    fontSize: 14,
    fontWeight: 700,
    color: '#333',
    textTransform: 'capitalize'
  },
  groupCount: { fontSize: 11, color: '#666', marginLeft: 8 },
  caret: { fontSize: 12, color: '#666' },
  search: {
    width: '100%',
    padding: '8px 12px',
    fontSize: 13,
    borderRadius: 6,
    border: '1px solid #ccc',
    boxSizing: 'border-box' as CSSProperties['boxSizing'],
    marginBottom: 12
  },
  globalsGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: 10,
    marginBottom: 12
  },
  fieldLabel: {
    fontSize: 11,
    color: '#666',
    textTransform: 'uppercase' as CSSProperties['textTransform'],
    letterSpacing: '0.04em',
    marginBottom: 3,
    display: 'block',
    fontWeight: 600
  },
  input: {
    width: '100%',
    padding: '6px 10px',
    borderRadius: 4,
    border: '1px solid #ccc',
    fontSize: 13,
    boxSizing: 'border-box' as CSSProperties['boxSizing']
  },
  calcRow: {
    padding: '8px 4px',
    borderTop: '1px solid #f0f0f0',
    display: 'flex',
    flexDirection: 'column' as CSSProperties['flexDirection'],
    gap: 4
  },
  calcRowTop: {
    display: 'flex',
    alignItems: 'center',
    gap: 8
  },
  toggle: {
    flexShrink: 0,
    width: 18,
    height: 18,
    cursor: 'pointer'
  },
  calcTitle: {
    fontSize: 13,
    fontWeight: 600,
    color: '#333',
    flex: 1,
    minWidth: 0
  },
  calcTitleDeprecated: {
    color: '#dc3545'
  },
  extrasToggle: {
    background: 'none',
    border: 'none',
    color: '#0f6674',
    fontSize: 11,
    cursor: 'pointer',
    padding: '2px 6px',
    textDecoration: 'underline'
  },
  pathBox: {
    background: '#f8f9fa',
    borderRadius: 4,
    padding: '6px 10px',
    marginLeft: 26
  },
  pathList: {
    margin: 0,
    padding: 0,
    listStyle: 'none' as CSSProperties['listStyle']
  },
  pathItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '1px 0',
    fontSize: 11,
    fontFamily: 'SFMono-Regular, Consolas, monospace',
    wordBreak: 'break-all' as CSSProperties['wordBreak']
  },
  statusIcon: {
    fontSize: 12,
    flexShrink: 0,
    lineHeight: 1
  },
  extrasBox: {
    background: '#f8f9fa',
    border: '1px dashed #ddd',
    borderRadius: 4,
    padding: 10,
    marginTop: 6,
    marginLeft: 26
  },
  extraField: {
    marginBottom: 8
  },
  arrayHeader: {
    fontSize: 11,
    color: '#666',
    textTransform: 'uppercase' as CSSProperties['textTransform'],
    letterSpacing: '0.04em',
    marginBottom: 4,
    fontWeight: 600
  },
  arrayRow: {
    display: 'flex',
    gap: 8,
    alignItems: 'flex-end',
    flexWrap: 'wrap' as CSSProperties['flexWrap'],
    padding: '8px 0',
    borderTop: '1px dashed #e0e0e0'
  },
  arrayField: {
    flex: '1 1 110px',
    minWidth: 100
  },
  arrayAddBtn: {
    background: '#117a8b',
    color: '#fff',
    border: 'none',
    borderRadius: 4,
    padding: '5px 10px',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    marginTop: 6
  },
  removeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    padding: 0,
    background: '#fff',
    border: '1.5px solid #c82333',
    borderRadius: 8,
    color: '#c82333',
    cursor: 'pointer',
    flexShrink: 0
  },
  btn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '8px 16px',
    border: 'none',
    borderRadius: 5,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer'
  },
  btnSave: { background: '#1e7e34', color: '#fff' },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 10,
    alignItems: 'center',
    marginTop: 14,
    position: 'sticky' as CSSProperties['position'],
    bottom: 0,
    background: '#fff',
    padding: '10px 0',
    borderTop: '1px solid #eee'
  },
  status: { fontSize: 12, minHeight: 18, flex: 1 },
  calcToggleDisabled: {
    cursor: 'not-allowed',
    opacity: 0.4
  },
  autoStatus: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 6,
    marginLeft: 26,
    fontSize: 11,
    lineHeight: 1.3
  },
  autoBadge: {
    flexShrink: 0,
    fontSize: 10,
    padding: '1px 6px',
    borderRadius: 3,
    textTransform: 'uppercase' as CSSProperties['textTransform'],
    fontWeight: 700
  },
  deprecatedBadge: {
    background: '#dc3545',
    color: '#fff',
    fontSize: 10,
    padding: '1px 6px',
    borderRadius: 3,
    marginLeft: 6,
    textTransform: 'uppercase' as CSSProperties['textTransform'],
    fontWeight: 700
  }
}

// 'unknown' stands for a path whose status could not be loaded.
type ShownStatus = PathStatus | 'unknown'

const STATUS_ICON: Record<ShownStatus, string> = {
  ok: '✅',
  null: '❓',
  missing: '❌',
  unknown: '➖'
}
const STATUS_LABEL: Record<ShownStatus, string> = {
  ok: 'has data',
  null: 'value is null',
  missing: 'not present',
  unknown: 'status could not be loaded'
}

// Badge label and colours per auto mode state; Record makes the compiler
// flag a state added to AutoState but missing here.
const AUTO_STATE_STYLE: Record<
  AutoState,
  { label: string; color: string; background: string }
> = {
  active: { label: 'active', color: '#fff', background: '#1e7e34' },
  waiting: { label: 'waiting', color: '#856404', background: '#fff3cd' },
  fromSensor: { label: 'sensor', color: '#0c5460', background: '#d1ecf1' },
  fromCalculation: {
    label: 'skipped',
    color: '#383d41',
    background: '#e2e3e5'
  },
  excluded: { label: 'manual only', color: '#383d41', background: '#e2e3e5' }
}

// ---------------------------------------------------------------------------
// Server access
// ---------------------------------------------------------------------------

const PLUGIN_ID = 'derived-data'
const PATH_STATUS_INTERVAL_MS = 10000

// The server writes the configuration within milliseconds; a slow boat
// computer or link gets some seconds before the panel gives up.
const SAVE_CHECK_INTERVAL_MS = 500
const SAVE_CHECK_TIMEOUT_MS = 10000

// Without a limit a request on a dropped link stays pending for minutes.
const REQUEST_TIMEOUT_MS = 10000

// The server restarts the plugin after it wrote the configuration, so the
// calculations of a new instance list show up a moment later.
const PLUGIN_RESTART_MS = 2000

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

async function fetchJson<T>(
  url: string,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return (await response.json()) as T
}

async function fetchCatalog(): Promise<Catalog> {
  const plugins = await fetchJson<PluginMeta[]>('/skServer/plugins')
  const plugin = plugins.find((p) => p.id === PLUGIN_ID)
  if (!plugin) throw new Error('the server does not list the plugin')
  return buildCatalog(plugin.schema, plugin.uiSchema ?? {})
}

async function fetchPathStatus(): Promise<Record<string, PathStatus>> {
  return flattenVessel(await fetchJson('/signalk/v1/api/vessels/self'))
}

/**
 * Waits until the server has the given configuration. The admin UI's
 * `save` reports nothing back, so this is how the panel learns whether
 * saving worked.
 */
async function isSaved(
  expected: Record<string, unknown>,
  isCancelled: () => boolean
): Promise<boolean> {
  const wanted = JSON.stringify(expected)
  const deadline = Date.now() + SAVE_CHECK_TIMEOUT_MS
  while (Date.now() < deadline && !isCancelled()) {
    await delay(SAVE_CHECK_INTERVAL_MS)
    try {
      const { configuration } = await fetchJson<{ configuration?: unknown }>(
        `/skServer/plugins/${PLUGIN_ID}/config`,
        SAVE_CHECK_TIMEOUT_MS / 4
      )
      if (JSON.stringify(configuration) === wanted) return true
    } catch {
      // A failed check says nothing about the save; the next one may work.
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface Props {
  configuration?: Record<string, unknown>
  save: (cfg: Record<string, unknown>) => void
}

export default function PluginConfigurationPanel({
  configuration,
  save
}: Props): React.ReactElement {
  const [config, setConfig] = useState<Record<string, unknown>>(
    () => configuration ?? {}
  )
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [loadError, setLoadError] = useState('')
  // null until the vessel data was loaded once
  const [pathStatus, setPathStatus] = useState<Record<
    string,
    PathStatus
  > | null>(null)
  const [search, setSearch] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [expandedExtras, setExpandedExtras] = useState<Set<string>>(new Set())
  const [status, setStatus] = useState<{
    kind: 'saving' | 'saved' | 'error'
    text: string
  } | null>(null)
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(config))
  const unmounted = useRef(false)
  const groupsOpened = useRef(false)

  const mode = catalog ? effectiveMode(catalog, config) : undefined
  const autoMode = mode === 'auto'

  const dirty = useMemo(
    () => JSON.stringify(config) !== savedJson,
    [config, savedJson]
  )

  const loadCatalog = useCallback(() => {
    setLoadError('')
    fetchCatalog()
      .then(setCatalog)
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : String(err))
      )
  }, [])

  useEffect(() => {
    unmounted.current = false
    loadCatalog()
    return () => {
      unmounted.current = true
    }
  }, [loadCatalog])

  useEffect(() => {
    // On a failure the last known status stays; the next round retries.
    const update = (): void => {
      fetchPathStatus()
        .then(setPathStatus)
        .catch(() => {})
    }
    update()
    const id = setInterval(update, PATH_STATUS_INTERVAL_MS)
    return () => clearInterval(id)
  }, [])

  // Expand groups that have at least one running calc (ticked in manual
  // mode, active in auto mode), the first time the catalog arrives. This
  // lets a user see at a glance what is currently active without scrolling
  // through 9 groups.
  useEffect(() => {
    if (!catalog || groupsOpened.current) return
    groupsOpened.current = true
    const initiallyOpen = new Set<string>()
    for (const g of catalog.groups) {
      const groupCfg = config[g.name] as Record<string, unknown> | undefined
      const running = autoMode
        ? g.calcs.some((c) => c.autoState === 'active')
        : !!groupCfg && g.calcs.some((c) => groupCfg[c.optionKey] === true)
      if (running) initiallyOpen.add(g.name)
    }
    setExpandedGroups(initiallyOpen)
    // intentional: later catalogs and edits must not reset what is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog])

  const filteredGroups = useMemo(() => {
    if (!catalog) return []
    const q = search.trim().toLowerCase()
    if (!q) return catalog.groups
    return catalog.groups
      .map((g) => ({
        ...g,
        calcs: g.calcs.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.optionKey.toLowerCase().includes(q) ||
            c.paths.some((p) => p.toLowerCase().includes(q))
        )
      }))
      .filter((g) => g.calcs.length > 0)
  }, [catalog, search])

  // When the user is searching, force-expand every matching group so hits
  // are visible without an extra click per group.
  const effectiveExpanded = useMemo(() => {
    if (!search.trim()) return expandedGroups
    return new Set(filteredGroups.map((g) => g.name))
  }, [search, filteredGroups, expandedGroups])

  const toggleGroup = (name: string): void => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }
  const toggleExtras = (groupName: string, optionKey: string): void => {
    const id = groupName + '/' + optionKey
    setExpandedExtras((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // An edit outdates the message about the last save.
  const edit = (
    change: (c: Record<string, unknown>) => Record<string, unknown>
  ): void => {
    setConfig(change)
    setStatus((s) => (s?.kind === 'saving' ? s : null))
  }
  const setGlobal = (key: string, value: unknown): void => {
    edit((c) => ({ ...c, [key]: value }))
  }
  const setGroupValue = (
    groupName: string,
    key: string,
    value: unknown
  ): void => {
    edit((c) => ({
      ...c,
      [groupName]: { ...(c[groupName] as object | undefined), [key]: value }
    }))
  }
  const getGroupValue = (groupName: string, key: string): unknown => {
    const g = config[groupName] as Record<string, unknown> | undefined
    return g ? g[key] : undefined
  }

  const doSave = async (): Promise<void> => {
    if (!catalog || status?.kind === 'saving') return
    const toSave = configForSave(catalog, config)
    const [problem] = incompleteRows(catalog, toSave)
    if (problem) {
      setSearch('')
      setExpandedGroups((prev) => new Set(prev).add(problem.group))
      setExpandedExtras((prev) =>
        new Set(prev).add(problem.group + '/' + problem.optionKey)
      )
      setStatus({ kind: 'error', text: `Not saved. ${problem.message}` })
      return
    }

    setStatus({ kind: 'saving', text: 'Saving…' })
    save(toSave)
    const saved = await isSaved(toSave, () => unmounted.current)
    if (unmounted.current) return
    if (!saved) {
      setStatus({
        kind: 'error',
        text: 'The server did not confirm the new configuration. Check the connection and save again.'
      })
      return
    }
    setSavedJson(JSON.stringify(toSave))
    // Keeps edits made while the save was running.
    setConfig((c) => (c === config ? toSave : c))
    setStatus({ kind: 'saved', text: 'Saved' })
    await delay(PLUGIN_RESTART_MS)
    if (!unmounted.current) loadCatalog()
  }

  const loadErrorNote = loadError && (
    <div role="alert" style={S.desc}>
      <div style={{ marginBottom: 8 }}>
        The calculations could not be loaded: {loadError}
      </div>
      <button
        type="button"
        style={{ ...S.btn, ...S.btnSave }}
        onClick={loadCatalog}
      >
        Retry
      </button>
    </div>
  )

  if (!catalog) {
    return (
      <div style={S.root}>
        {loadErrorNote || <div style={S.desc}>Loading calculations…</div>}
      </div>
    )
  }

  const statusOf = (path: string): ShownStatus =>
    pathStatus ? (pathStatus[path] ?? 'missing') : 'unknown'
  const searching = search.trim() !== ''
  // Auto mode reports a state per calculation only once it runs.
  const autoRunning = catalog.groups.some((g) =>
    g.calcs.some((c) => c.autoState)
  )

  return (
    <div style={S.root}>
      <div style={S.desc}>
        {autoMode
          ? 'Auto mode runs every calculation whose inputs are available and ' +
            'whose result no sensor provides. Each calculator shows what auto ' +
            'mode did with it and the SignalK paths it consumes with live ' +
            'availability. The auto mode status is from when this page was ' +
            'opened or last saved.'
          : 'Enable derived calculations and adjust their parameters. Each ' +
            'calculator shows the SignalK paths it consumes with live ' +
            "availability; a calculator that has missing inputs won't emit " +
            'until those paths carry data.'}
      </div>

      <div style={S.legend}>
        {(pathStatus
          ? (['ok', 'null', 'missing'] as const)
          : (['unknown'] as const)
        ).map((s) => (
          <span key={s} style={S.legendItem}>
            <span style={S.statusIcon} aria-hidden="true">
              {STATUS_ICON[s]}
            </span>{' '}
            {STATUS_LABEL[s]}
          </span>
        ))}
      </div>

      {catalog.mode && (
        <ModeSelector
          field={catalog.mode}
          value={mode}
          onChange={(v) => setGlobal('mode', v)}
        />
      )}

      <div style={S.card}>
        <div style={{ ...S.groupTitle, marginBottom: 10 }}>Globals</div>
        <div style={S.globalsGrid}>
          {catalog.globals.map((g) => (
            <FieldEditor
              key={g.key}
              field={g}
              value={config[g.key]}
              onChange={(v) => setGlobal(g.key, v)}
            />
          ))}
        </div>
        {!autoMode && (
          <Description text="Calculations for added engines, batteries, tanks and air areas appear below after saving." />
        )}
      </div>

      <input
        type="search"
        aria-label="Search calculations"
        placeholder="Search calculations by name, option key or path…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        style={S.search}
      />

      {filteredGroups.length === 0 && (
        <div style={S.desc} role="status">
          No calculation matches &quot;{search.trim()}&quot;.
        </div>
      )}

      {filteredGroups.map((g) => {
        const expanded = effectiveExpanded.has(g.name)
        const runningCount = autoMode
          ? g.calcs.filter((c) => c.autoState === 'active').length
          : g.calcs.filter((c) => getGroupValue(g.name, c.optionKey) === true)
              .length
        // A group whose calculations are all retired only has its note.
        if (g.calcs.length === 0) {
          return (
            <div key={g.name} style={S.card}>
              <div style={S.groupTitle}>{g.title}</div>
              {g.description && <div style={S.groupNote}>{g.description}</div>}
            </div>
          )
        }
        return (
          <div key={g.name} style={S.card}>
            <button
              type="button"
              style={{
                ...S.cardHeader,
                cursor: searching ? 'default' : 'pointer'
              }}
              aria-expanded={expanded}
              disabled={searching}
              onClick={() => toggleGroup(g.name)}
            >
              <span>
                <span style={S.groupTitle}>{g.title}</span>{' '}
                {(!autoMode || autoRunning) && (
                  <span style={S.groupCount}>
                    {runningCount}/{g.calcs.length}{' '}
                    {autoMode ? 'active' : 'enabled'}
                  </span>
                )}
              </span>
              <span style={S.caret} aria-hidden="true">
                {expanded ? '▾' : '▸'}
              </span>
            </button>
            {expanded && g.description && (
              <div style={S.groupNote}>{g.description}</div>
            )}
            {expanded && (
              <div>
                {g.calcs.map((c) => (
                  <CalcRow
                    key={c.optionKey}
                    calc={c}
                    enabled={getGroupValue(g.name, c.optionKey) === true}
                    autoMode={autoMode}
                    onToggle={(v) => setGroupValue(g.name, c.optionKey, v)}
                    extrasExpanded={expandedExtras.has(
                      g.name + '/' + c.optionKey
                    )}
                    onToggleExtras={() => toggleExtras(g.name, c.optionKey)}
                    getExtra={(key) => getGroupValue(g.name, key)}
                    setExtra={(key, v) => setGroupValue(g.name, key, v)}
                    statusOf={statusOf}
                  />
                ))}
              </div>
            )}
          </div>
        )
      })}

      {/* Reloading after a save failed; the list may be outdated. */}
      {loadErrorNote}

      <div style={S.actions}>
        <button
          type="button"
          style={{ ...S.btn, ...S.btnSave }}
          disabled={status?.kind === 'saving'}
          onClick={() => void doSave()}
        >
          Save Configuration
        </button>
        <span
          role="status"
          style={{
            ...S.status,
            color:
              status?.kind === 'error'
                ? '#c82333'
                : status?.kind === 'saved' && !dirty
                  ? '#1e7e34'
                  : '#666'
          }}
        >
          {status?.kind === 'saving' || status?.kind === 'error'
            ? status.text
            : dirty
              ? 'Unsaved changes'
              : status?.text}
        </span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// CalcRow
// ---------------------------------------------------------------------------

interface CalcRowProps {
  calc: Calc
  enabled: boolean
  /** In auto mode the ticks are kept but only apply in manual mode. */
  autoMode: boolean
  onToggle: (v: boolean) => void
  extrasExpanded: boolean
  onToggleExtras: () => void
  getExtra: (key: string) => unknown
  setExtra: (key: string, v: unknown) => void
  statusOf: (path: string) => ShownStatus
}

function CalcRow({
  calc,
  enabled,
  autoMode,
  onToggle,
  extrasExpanded,
  onToggleExtras,
  getExtra,
  setExtra,
  statusOf
}: CalcRowProps): React.ReactElement {
  const hasExtras = calc.extras.length > 0
  const toggleId = useId()
  return (
    <div style={S.calcRow}>
      <div style={S.calcRowTop}>
        <input
          id={toggleId}
          type="checkbox"
          checked={enabled}
          disabled={autoMode}
          title={autoMode ? 'Applies in manual mode' : undefined}
          onChange={(e) => onToggle(e.target.checked)}
          style={{ ...S.toggle, ...(autoMode ? S.calcToggleDisabled : {}) }}
        />
        <label
          htmlFor={toggleId}
          style={{
            ...S.calcTitle,
            ...(calc.deprecated ? S.calcTitleDeprecated : {})
          }}
        >
          {calc.title}
          {calc.deprecated && <span style={S.deprecatedBadge}>deprecated</span>}
        </label>
        {hasExtras && (
          <button
            type="button"
            style={S.extrasToggle}
            aria-expanded={extrasExpanded}
            aria-label={'Settings of ' + calc.title}
            onClick={onToggleExtras}
          >
            {extrasExpanded ? 'hide settings' : 'settings'}
          </button>
        )}
      </div>
      {autoMode && calc.autoState && (
        <div style={S.autoStatus}>
          <span
            style={{
              ...S.autoBadge,
              color: AUTO_STATE_STYLE[calc.autoState].color,
              background: AUTO_STATE_STYLE[calc.autoState].background
            }}
          >
            {AUTO_STATE_STYLE[calc.autoState].label}
          </span>
          {calc.autoState !== 'active' && (
            <span style={{ color: '#666' }}>{calc.autoDescription}</span>
          )}
        </div>
      )}
      {calc.paths.length > 0 && (
        <div style={S.pathBox}>
          <ul style={S.pathList}>
            {calc.paths.map((p) => {
              const s = statusOf(p)
              return (
                <li key={p} style={S.pathItem}>
                  <span
                    style={S.statusIcon}
                    role="img"
                    aria-label={STATUS_LABEL[s]}
                    title={STATUS_LABEL[s]}
                  >
                    {STATUS_ICON[s]}
                  </span>
                  {p}
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {hasExtras && extrasExpanded && (
        <div style={S.extrasBox}>
          {calc.extras.map((f) => (
            <div key={f.key} style={S.extraField}>
              <FieldEditor
                field={f}
                value={getExtra(f.key)}
                onChange={(v) => setExtra(f.key, v)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// ModeSelector
// ---------------------------------------------------------------------------

function ModeSelector({
  field,
  value,
  onChange
}: {
  field: EnumField
  value: string | undefined
  onChange: (v: string | number) => void
}): React.ReactElement {
  return (
    <div style={S.card}>
      <div style={{ ...S.groupTitle, marginBottom: 10 }}>{field.title}</div>
      <div role="radiogroup" aria-label={field.title}>
        {field.enum.map((o, i) => (
          <label
            key={String(o)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 13,
              padding: '3px 0',
              cursor: 'pointer'
            }}
          >
            <input
              type="radio"
              name="derived-data-mode"
              checked={value === o}
              onChange={() => onChange(o)}
            />
            {field.labels?.[i] ?? String(o)}
          </label>
        ))}
      </div>
      {field.description && <Description text={field.description} />}
    </div>
  )
}

// ---------------------------------------------------------------------------
// FieldEditor (number, string, boolean, enum, array-of-object, fallback)
// ---------------------------------------------------------------------------

interface FieldEditorProps {
  field: ExtraField
  value: unknown
  onChange: (v: unknown) => void
}

function FieldEditor({
  field,
  value,
  onChange
}: FieldEditorProps): React.ReactElement {
  const id = useId()
  switch (field.type) {
    case 'number':
      return (
        <div>
          <label htmlFor={id} style={S.fieldLabel}>
            {field.title}
          </label>
          <NumberInput
            id={id}
            value={typeof value === 'number' ? value : undefined}
            fallback={
              typeof field.default === 'number' ? field.default : undefined
            }
            onChange={onChange}
          />
          {field.description && <Description text={field.description} />}
        </div>
      )
    case 'string':
      return (
        <div>
          <label htmlFor={id} style={S.fieldLabel}>
            {field.title}
          </label>
          <input
            id={id}
            type="text"
            value={
              typeof value === 'string'
                ? value
                : typeof field.default === 'string'
                  ? field.default
                  : ''
            }
            onChange={(e) => onChange(e.target.value)}
            onBlur={(e) => {
              // The plugin uses its default for an empty text, so show it.
              if (e.target.value === '' && field.default !== undefined) {
                onChange(undefined)
              }
            }}
            style={S.input}
          />
          {field.description && <Description text={field.description} />}
        </div>
      )
    case 'boolean':
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id={id}
            type="checkbox"
            checked={
              typeof value === 'boolean' ? value : Boolean(field.default)
            }
            onChange={(e) => onChange(e.target.checked)}
          />
          <label htmlFor={id} style={{ fontSize: 13 }}>
            {field.title}
          </label>
        </div>
      )
    case 'enum':
      return (
        <div>
          <label htmlFor={id} style={S.fieldLabel}>
            {field.title}
          </label>
          <select
            id={id}
            value={String(value ?? field.default ?? '')}
            onChange={(e) => {
              // Numeric enums survive the select via String() — coerce back.
              const opt = field.enum.find((o) => String(o) === e.target.value)
              onChange(opt)
            }}
            style={S.input}
          >
            {field.enum.map((o, i) => (
              <option key={String(o)} value={String(o)}>
                {field.labels?.[i] ?? String(o)}
              </option>
            ))}
          </select>
          {field.description && <Description text={field.description} />}
        </div>
      )
    case 'array-object':
      return (
        <ArrayObjectEditor
          field={field}
          value={Array.isArray(value) ? value : []}
          onChange={onChange}
        />
      )
    case 'unknown':
      return (
        <div>
          <label htmlFor={id} style={S.fieldLabel}>
            {field.title} (raw)
          </label>
          <JsonInput
            id={id}
            value={value ?? field.default ?? null}
            onChange={onChange}
          />
        </div>
      )
  }
}

interface DraftInputProps<T> {
  id: string
  value: T
  onChange: (v: T) => void
}

// The text being typed is kept apart from the value: an empty field means
// "use the default", and showing that default at once would make it
// impossible to clear the field and type another number.
function NumberInput({
  id,
  value,
  fallback,
  onChange
}: DraftInputProps<number | undefined> & {
  fallback: number | undefined
}): React.ReactElement {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      id={id}
      type="number"
      step="any"
      value={draft ?? value ?? fallback ?? ''}
      onChange={(e) => {
        const text = e.target.value
        setDraft(text)
        onChange(text === '' ? undefined : Number(text))
      }}
      onBlur={(e) => {
        // The browser reports text like "-" as empty but keeps showing it.
        if (e.target.validity.badInput) e.target.value = ''
        setDraft(null)
      }}
      style={S.input}
    />
  )
}

function JsonInput({
  id,
  value,
  onChange
}: DraftInputProps<unknown>): React.ReactElement {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <textarea
      id={id}
      value={draft ?? JSON.stringify(value, null, 2)}
      onChange={(e) => {
        setDraft(e.target.value)
        try {
          onChange(JSON.parse(e.target.value))
        } catch {
          // Incomplete while typing; the last valid value stays.
        }
      }}
      onBlur={() => setDraft(null)}
      style={{ ...S.input, fontFamily: 'monospace', minHeight: 80 }}
    />
  )
}

function Description({ text }: { text: string }): React.ReactElement {
  return (
    <div style={{ fontSize: 11, color: '#666', marginTop: 2, lineHeight: 1.3 }}>
      {text}
    </div>
  )
}

// ---------------------------------------------------------------------------
// ArrayObjectEditor — rows of fields with add/remove
//
// Handles the schema-array case (cpa_tcpa notification zones, tankVolume
// calibrations): items are objects whose property schemas dictate the
// per-row fields. Each row gets its own delete button so users can prune
// a zone without rewriting the JSON.
// ---------------------------------------------------------------------------

interface ArrayObjectEditorProps {
  field: ArrayObjectField
  value: Array<Record<string, unknown>>
  onChange: (v: Array<Record<string, unknown>>) => void
}

function ArrayObjectEditor({
  field,
  value,
  onChange
}: ArrayObjectEditorProps): React.ReactElement {
  const defaultsRow = useMemo<Record<string, unknown>>(() => {
    const row: Record<string, unknown> = {}
    for (const f of field.itemFields) {
      if (f.default !== undefined) row[f.key] = f.default
    }
    return row
  }, [field.itemFields])

  const setField = (i: number, key: string, v: unknown): void => {
    onChange(value.map((row, j) => (j === i ? { ...row, [key]: v } : row)))
  }
  const remove = (i: number): void => onChange(value.filter((_, j) => j !== i))
  const add = (): void => onChange([...value, { ...defaultsRow }])

  return (
    <div>
      <div style={S.arrayHeader}>{field.title}</div>
      {field.description && <Description text={field.description} />}
      {value.map((row, i) => (
        <div
          key={i}
          role="group"
          aria-label={`Row ${i + 1}`}
          style={S.arrayRow}
        >
          {field.itemFields.map((f) => (
            <div key={f.key} style={S.arrayField}>
              <FieldEditor
                field={f}
                value={row[f.key]}
                onChange={(v) => setField(i, f.key, v)}
              />
            </div>
          ))}
          <button
            type="button"
            style={S.removeBtn}
            onClick={() => remove(i)}
            title="Remove row"
            aria-label={`Remove row ${i + 1}`}
          >
            <TrashIcon />
          </button>
        </div>
      ))}
      <button type="button" style={S.arrayAddBtn} onClick={add}>
        + Add row
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

function TrashIcon(): React.ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Vessel-tree helpers
// ---------------------------------------------------------------------------

function flattenVessel(
  obj: unknown,
  prefix?: string
): Record<string, PathStatus> {
  const result: Record<string, PathStatus> = {}
  if (!obj || typeof obj !== 'object') return result
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    const fullPath = prefix ? `${prefix}.${key}` : key
    const val = (obj as Record<string, unknown>)[key]
    if (val && typeof val === 'object' && 'value' in val) {
      const v = (val as { value: unknown }).value
      result[fullPath] = v === null ? 'null' : 'ok'
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      Object.assign(result, flattenVessel(val, fullPath))
    }
  }
  return result
}
