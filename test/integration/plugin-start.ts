// Regression tests for plugin.start() — the existing test.js suite calls
// calculator functions directly (calc.calculator.apply(null, input)) and
// never exercises the stream pipeline. This file enables a calculation
// through plugin.start() and pushes deltas into a mocked streambundle so
// that the combineStreams → .changes → .debounceImmediate → calculator
// chain actually runs end to end.
//
// Single-input calcs (depthBelowKeel, transducerToKeel, windShift, ...)
// hit a different code path than multi-input calcs because the helper's
// reduce only runs the seed step. Both paths need coverage.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Bacon: any = require('baconjs')
import * as chai from 'chai'
import { getPath } from '../helpers'
chai.should()

function makeApp(selfPathOverrides: Record<string, unknown> = {}): {
  app: any
  streams: Record<string, any>
  handled: any[]
  inputHandlers: Array<(delta: any, next: (delta: any) => void) => void>
} {
  const streams: Record<string, any> = {}
  const handled: any[] = []
  const inputHandlers: Array<(delta: any, next: (delta: any) => void) => void> =
    []
  // depthBelowKeel uses app.getSelfPath('design.draft.value.maximum') to
  // get the boat's draft. Seed it by default so the existing depth tests
  // keep working without having to pass overrides. Callers can add other
  // paths (e.g. 'tanks.fuel.0.capacity.value' for tankVolume2 seeding)
  // by passing selfPathOverrides.
  const selfPaths: Record<string, unknown> = {
    'design.draft.value.maximum': 1.5,
    ...selfPathOverrides
  }
  const app: any = {
    selfId: 'test',
    readPluginOptions: () => ({}),
    streambundle: {
      getSelfStream: (path: string) => {
        if (!streams[path]) streams[path] = new Bacon.Bus()
        return streams[path]
      }
    },
    // The meta delta plugin.start() sends for calcs with meta is covered
    // in plugin-meta.ts; these tests look at value deltas only.
    handleMessage: (_id: string, delta: any) => {
      if (!delta.updates?.every((update: any) => update.meta)) {
        handled.push(delta)
      }
    },
    debug: () => {},
    error: () => {},
    setPluginStatus: () => {},
    setPluginError: () => {},
    getSelfPath: (path: string) => selfPaths[path],
    registerDeltaInputHandler: (
      fn: (delta: any, next: (delta: any) => void) => void
    ) => {
      inputHandlers.push(fn)
    },
    signalk: { self: 'vessels.test' }
  }
  return { app, streams, handled, inputHandlers }
}

// Fan a delta out to every registered input handler. The real signalk
// server threads deltas through the handler chain; for our purposes a
// no-op `next` is enough because the plugin's handler only observes
// incoming deltas to harvest source timestamps.
function pushInputDelta(
  inputHandlers: Array<(delta: any, next: (delta: any) => void) => void>,
  delta: any
): void {
  const next = (_: any): void => {}
  inputHandlers.forEach((fn) => fn(delta, next))
}

describe('plugin.start() stream pipeline', function () {
  it('logs only repeated null inputs once per path until restart', () => {
    const { app } = makeApp()
    const messages: string[] = []
    app.debug = (message: string) => messages.push(message)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    const path = 'environment.depth.belowSurface'
    const stream = app.streambundle.getSelfStream(path)
    const reports = () =>
      messages.filter((m) => m.includes(path) && m.includes('null'))
    plugin.start({ depth: { belowKeel: true, belowTransducer: true } })
    stream.push(null)
    stream.push(null)
    reports().should.have.length(0)
    stream.push(null)
    reports().should.have.length(1)
    for (let i = 0; i < 10; i++) stream.push(null)
    reports().should.have.length(1)
    plugin.stop()

    plugin.start({ depth: { belowKeel: true } })
    stream.push(null)
    stream.push(0)
    for (let i = 0; i < 10; i++) stream.push(null)
    reports().should.have.length(1)
    plugin.stop()

    plugin.start({ depth: { belowKeel: true } })
    for (let i = 0; i < 10; i++) stream.push(null)
    reports().should.have.length(2)
    plugin.stop()
  })

  it('does not throw when the traffic config section is missing entirely', () => {
    const { app } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    // A fresh install saves an empty config; plugin.start must not
    // crash just because the `traffic` section has not been created.
    ;(() => plugin.start({ depth: { belowKeel: true } })).should.not.throw()
    plugin.stop()
  })

  it('initialises traffic.notificationZones to [] when the key is absent', () => {
    // Covers the `if (!plugin.properties.traffic.notificationZones)` arm,
    // i.e. `traffic` is set but the zones list is missing (e.g. a
    // pre-notificationZones config migrated forward).
    const { app } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    const props: any = { traffic: { sendNotifications: true } }
    plugin.start(props)
    props.traffic.notificationZones.should.deep.equal([])
    plugin.stop()
  })

  it('starts and emits for a single-input calc (depthBelowKeel)', (done) => {
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      depth: { belowKeel: true }
    })

    // Push the same value twice. The second emission triggers the
    // `.skipDuplicates(skip_function)` comparator, which covers the
    // non-ttl skip_function branch in plugin.start.
    app.streambundle.getSelfStream('environment.depth.belowSurface').push(10)
    setTimeout(
      () =>
        app.streambundle
          .getSelfStream('environment.depth.belowSurface')
          .push(10),
      40
    )

    setTimeout(() => {
      try {
        // The depthBelowKeel calc subtracts max draft from the surface
        // depth: 10 - 1.5 = 8.5
        handled.length.should.be.greaterThan(0)
        const delta = handled[0]
        delta.context.should.equal('vessels.test')
        const values = delta.updates[0].values
        const dbk = values.find(
          (v: any) => v.path === 'environment.depth.belowKeel'
        )
        dbk.should.exist
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 150)
  })

  it('starts and emits belowTransducer from belowSurface (depthBelowTransducer)', (done) => {
    const { app, handled } = makeApp({
      'environment.depth.surfaceToTransducer.value': 0.5
    })
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      depth: { belowTransducer: true }
    })

    app.streambundle.getSelfStream('environment.depth.belowSurface').push(10)

    setTimeout(() => {
      try {
        // 10 - 0.5 = 9.5
        handled.length.should.be.greaterThan(0)
        const values = handled[0].updates[0].values
        values.should.deep.equal([
          { path: 'environment.depth.belowTransducer', value: 9.5 }
        ])
        plugin.stop()
        done()
      } catch (e) {
        plugin.stop()
        done(e as Error)
      }
    }, 100)
  })

  it('honours default_ttl > 0 by using the throttling skip_function', (done) => {
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      default_ttl: 1, // seconds
      traffic: { notificationZones: [] },
      depth: { belowKeel: true }
    })

    // Push the same value repeatedly; the ttl skip_function should
    // still emit the first one and throttle subsequent duplicates until
    // ttl elapses.
    const stream = app.streambundle.getSelfStream(
      'environment.depth.belowSurface'
    )
    stream.push(10)
    setTimeout(() => stream.push(10), 30)
    setTimeout(() => stream.push(10), 60)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 150)
  })

  it('starts and emits for a multi-input calc (set and drift)', (done) => {
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      'course data': { setDrift: true }
    })

    app.streambundle.getSelfStream('navigation.headingMagnetic').push(0.6)
    app.streambundle.getSelfStream('navigation.courseOverGroundTrue').push(0.5)
    app.streambundle.getSelfStream('navigation.speedThroughWater').push(4.8)
    app.streambundle.getSelfStream('navigation.speedOverGround').push(5.0)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        const delta = handled[0]
        delta.updates[0].values.length.should.be.greaterThan(0)
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('starts and emits for a multi-input calc with mixed defaults (true heading)', (done) => {
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      heading: { heading: true }
    })

    // headingTrue: derivedFrom = [headingMagnetic, magneticVariation],
    // defaults = [undefined, 9999]. magneticVariation is the second slot
    // and is defaulted to the 9999 sentinel; the calc falls back to
    // app.getSelfPath('navigation.magneticVariation.value') in that case.
    // Push variation BEFORE heading so the first combineWith fire already
    // has a real value (debounceImmediate(20) collapses synchronous bursts).
    app.streambundle.getSelfStream('navigation.magneticVariation').push(0.1)
    app.streambundle.getSelfStream('navigation.headingMagnetic').push(0.5)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        const values = handled[0].updates[0].values
        const ht = values.find((v: any) => v.path === 'navigation.headingTrue')
        ht.should.exist
        // 0.5 + 0.1 = 0.6 rad
        ht.value.should.be.closeTo(0.6, 1e-9)
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('forwards calculator-authored deltas that include their own context (cpa_tcpa)', (done) => {
    // cpa_tcpa is the only calc that emits deltas with an outer
    // `context` property. The onValue branch that forwards such deltas
    // directly (instead of wrapping them in a self-context delta) is
    // only reached via this calc.
    const { app, handled } = makeApp()
    // cpa_tcpa reads app.getPath(...) for other vessels. Return an
    // empty vessel list so the calc produces at least one pass without
    // throwing but emits no context-bearing deltas of its own. That
    // still exercises the onValue branch: an empty array short-circuits
    // `values.length > 0`, so we also inject a tiny vessel to force a
    // distanceToSelf delta (which has its own context).
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0001, longitude: 0 },
            timestamp: new Date().toISOString()
          },
          courseOverGroundTrue: {
            value: 0,
            timestamp: new Date().toISOString()
          },
          speedOverGround: { value: 0, timestamp: new Date().toISOString() }
        }
      }
    }
    app.getPath = (p: string) => getPath({ vessels }, p)

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({
      traffic: {
        range: 1852,
        distanceToSelf: true,
        timelimit: 30,
        sendNotifications: false,
        notificationZones: [],
        CPA: true
      }
    })

    app.streambundle
      .getSelfStream('navigation.position')
      .push({ latitude: 0, longitude: 0 })
    app.streambundle.getSelfStream('navigation.courseOverGroundTrue').push(0)
    app.streambundle.getSelfStream('navigation.speedOverGround').push(0)

    setTimeout(() => {
      try {
        // cpa_tcpa's distanceToSelf delta is forwarded via handleMessage
        // with its own context.
        const distDelta = handled.find(
          (d: any) =>
            d.context === 'vessels.other' &&
            d.updates[0].values[0].path === 'navigation.distanceToSelf'
        )
        distDelta.should.exist
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 5100) // cpa_tcpa uses debounceDelay: 5000 ms
  }).timeout(10000)

  describe('cpa_tcpa with no own course', function () {
    // A vessel ~1112 m north and 100 m east heading south at 5 m/s.
    // `closestApproach` seeds the tree as if a previous run had sent one.
    function startCpa(closestApproach?: unknown): {
      app: any
      handled: any[]
      plugin: any
    } {
      const { app, handled } = makeApp()
      const now = new Date().toISOString()
      const vessels = {
        other: {
          navigation: {
            position: {
              value: { latitude: 0.01, longitude: 0.0009 },
              timestamp: now
            },
            courseOverGroundTrue: { value: Math.PI, timestamp: now },
            speedOverGround: { value: 5, timestamp: now },
            ...(closestApproach ? { closestApproach } : {})
          }
        }
      }
      app.getPath = (p: string) => getPath({ vessels }, p)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const plugin = require('../../src')(app)
      plugin.start({
        traffic: {
          range: -1,
          distanceToSelf: true,
          timelimit: 30,
          sendNotifications: false,
          notificationZones: [],
          CPA: true
        }
      })
      return { app, handled, plugin }
    }

    function valuesFor(handled: any[], path: string): any[] {
      return handled
        .filter((d: any) => d.context === 'vessels.other')
        .flatMap((d: any) => d.updates.flatMap((u: any) => u.values))
        .filter((v: any) => v.path === path)
    }

    it('computes CPA at anchor when own speed is 0 and course never arrives', (done) => {
      const { app, handled, plugin } = startCpa()
      app.streambundle.getSelfStream('navigation.speedOverGround').push(0)
      app.streambundle
        .getSelfStream('navigation.position')
        .push({ latitude: 0, longitude: 0 })
      setTimeout(() => {
        try {
          valuesFor(handled, 'navigation.distanceToSelf').should.have.length(1)
          const cpa = valuesFor(handled, 'navigation.closestApproach')[0]
          cpa.value.distance.should.be.closeTo(100, 1)
          plugin.stop()
          done()
        } catch (e) {
          plugin.stop()
          done(e as Error)
        }
      }, 100)
    })

    it('still sends distanceToSelf when own course and speed never arrive', (done) => {
      const { app, handled, plugin } = startCpa()
      app.streambundle
        .getSelfStream('navigation.position')
        .push({ latitude: 0, longitude: 0 })
      setTimeout(() => {
        try {
          valuesFor(handled, 'navigation.distanceToSelf').should.have.length(1)
          valuesFor(handled, 'navigation.closestApproach').should.have.length(0)
          plugin.stop()
          done()
        } catch (e) {
          plugin.stop()
          done(e as Error)
        }
      }, 100)
    })

    it('does not blank an existing CPA when position arrives before course and speed at startup', function (done) {
      // A normally equipped boat after a plugin restart: the tree still
      // holds the CPA from the previous run, and position is the first
      // input. The first run has no own motion; the course and speed that
      // follow fall in the debounce window, so CPA resumes with the first
      // input after it.
      const { app, handled, plugin } = startCpa({
        value: { distance: 100, timeTo: 222 }
      })
      const position = app.streambundle.getSelfStream('navigation.position')
      position.push({ latitude: 0, longitude: 0 })
      app.streambundle.getSelfStream('navigation.courseOverGroundTrue').push(0)
      app.streambundle.getSelfStream('navigation.speedOverGround').push(0)
      const fail = (e: unknown): void => {
        plugin.stop()
        done(e as Error)
      }
      setTimeout(() => {
        try {
          valuesFor(handled, 'navigation.closestApproach').should.have.length(0)
        } catch (e) {
          return fail(e)
        }
        setTimeout(() => {
          position.push({ latitude: 0, longitude: 0 })
          try {
            const cpa = valuesFor(handled, 'navigation.closestApproach')
            cpa.should.have.length(1)
            cpa[0].value.distance.should.be.closeTo(100, 1)
            plugin.stop()
            done()
          } catch (e) {
            fail(e)
          }
        }, 5000) // cpa_tcpa uses debounceDelay: 5000 ms
      }, 100)
    }).timeout(10000)
  })

  it('stamps the derived delta with the source timestamp (single input)', (done) => {
    // Derived deltas must not be left unstamped. The server would
    // otherwise assign the current wall-clock time, which (a) makes
    // derived values look fresh even when the source has gone stale,
    // and (b) breaks filestream replay into InfluxDB because replayed
    // historical data surfaces with present-time timestamps.
    const { app, handled, inputHandlers } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      depth: { belowKeel: true }
    })

    const ts = '2026-04-24T10:00:00.000Z'
    pushInputDelta(inputHandlers, {
      context: 'vessels.test',
      updates: [
        {
          timestamp: ts,
          values: [{ path: 'environment.depth.belowSurface', value: 10 }]
        }
      ]
    })
    app.streambundle.getSelfStream('environment.depth.belowSurface').push(10)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        handled[0].updates[0].timestamp.should.equal(ts)
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('stamps the derived delta with min(source timestamps) (multi-input)', (done) => {
    // When several sources contribute to one derived value and one of
    // them has gone stale, the derived value must carry the oldest
    // source timestamp so downstream staleness detection works.
    const { app, handled, inputHandlers } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      'course data': { setDrift: true }
    })

    const oldest = '2026-04-24T10:00:00.000Z'
    const mid = '2026-04-24T10:00:05.000Z'
    const newest = '2026-04-24T10:00:10.000Z'
    pushInputDelta(inputHandlers, {
      context: 'vessels.test',
      updates: [
        {
          timestamp: newest,
          values: [{ path: 'navigation.headingMagnetic', value: 0.6 }]
        },
        {
          timestamp: mid,
          values: [{ path: 'navigation.courseOverGroundTrue', value: 0.5 }]
        },
        {
          timestamp: oldest,
          values: [{ path: 'navigation.speedThroughWater', value: 4.8 }]
        },
        {
          timestamp: newest,
          values: [{ path: 'navigation.speedOverGround', value: 5.0 }]
        }
      ]
    })
    app.streambundle.getSelfStream('navigation.headingMagnetic').push(0.6)
    app.streambundle.getSelfStream('navigation.courseOverGroundTrue').push(0.5)
    app.streambundle.getSelfStream('navigation.speedThroughWater').push(4.8)
    app.streambundle.getSelfStream('navigation.speedOverGround').push(5.0)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        handled[0].updates[0].timestamp.should.equal(oldest)
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('falls back to per-value timestamp when update.timestamp is absent', (done) => {
    // SignalK allows either update.timestamp or per-value timestamp.
    // The plugin must observe both.
    const { app, handled, inputHandlers } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      depth: { belowKeel: true }
    })

    const ts = '2026-04-24T11:22:33.000Z'
    pushInputDelta(inputHandlers, {
      context: 'vessels.test',
      updates: [
        {
          values: [
            {
              path: 'environment.depth.belowSurface',
              value: 10,
              timestamp: ts
            }
          ]
        }
      ]
    })
    app.streambundle.getSelfStream('environment.depth.belowSurface').push(10)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        handled[0].updates[0].timestamp.should.equal(ts)
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('ignores deltas from other vessels when harvesting timestamps', (done) => {
    // Source timestamps must come from the self vessel; an other-vessel
    // delta on the same path must not leak into the emitted derived
    // timestamp.
    const { app, handled, inputHandlers } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      depth: { belowKeel: true }
    })

    const otherTs = '2000-01-01T00:00:00.000Z'
    const selfTs = '2026-04-24T12:00:00.000Z'
    pushInputDelta(inputHandlers, {
      context: 'vessels.other',
      updates: [
        {
          timestamp: otherTs,
          values: [{ path: 'environment.depth.belowSurface', value: 99 }]
        }
      ]
    })
    pushInputDelta(inputHandlers, {
      context: 'vessels.test',
      updates: [
        {
          timestamp: selfTs,
          values: [{ path: 'environment.depth.belowSurface', value: 10 }]
        }
      ]
    })
    app.streambundle.getSelfStream('environment.depth.belowSurface').push(10)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        handled[0].updates[0].timestamp.should.equal(selfTs)
        plugin.stop()
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('starts and emits for a single-input calc with dynamic derivedFrom (tankVolume)', (done) => {
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    // tankVolume's derivedFrom is a function returning a 1-element array.
    // This exercises both the dynamic-derivedFrom branch in plugin.start
    // and the single-input combineStreams path. We use the default
    // tank instance 'fuel.0' from defaultTanks.
    plugin.start({
      traffic: { notificationZones: [] },
      tank_instances: 'fuel.0',
      tanks: {
        'tankVolume_fuel.0': true,
        volume_unit: 'litres',
        'calibrations.fuel.0': [
          { level: 0, volume: 0 },
          { level: 0.5, volume: 50 },
          { level: 1, volume: 100 }
        ]
      }
    })

    app.streambundle.getSelfStream('tanks.fuel.0.currentLevel').push(0.5)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        const values = handled[0].updates[0].values
        const cap = values.find((v: any) => v.path === 'tanks.fuel.0.capacity')
        const cur = values.find(
          (v: any) => v.path === 'tanks.fuel.0.currentVolume'
        )
        cap.should.exist
        cur.should.exist
        // 50 L at level 0.5 -> 0.05 m^3
        cur.value.should.be.closeTo(0.05, 1e-3)
        done()
      } catch (e) {
        done(e as Error)
      }
    }, 100)
  })

  it('emits currentVolume for tankVolume2 when capacity comes from defaults.json (seeded, no capacity delta)', (done) => {
    // This is the regression test for the original bug: capacity that
    // lives only in defaults.json populates the data tree at server
    // boot but never pushes a delta through the streambundle. The
    // plugin's combine over [currentLevel, capacity] would block
    // forever waiting for capacity to emit. The fix seeds the capacity
    // slot via the calculation's `defaults` array from
    // app.getSelfPath at factory time; pushing only currentLevel here
    // (and never capacity) proves the seed unblocks the combine.
    const { app, handled } = makeApp({
      // 50 L expressed in m^3, which is the canonical SignalK unit
      'tanks.fuel.0.capacity.value': 0.05
    })
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      tank_instances: 'fuel.0',
      tanks: {
        'tankVolume2_fuel.0': true
      }
    })

    // Deliberately push only currentLevel. If the capacity slot weren't
    // seeded, the combined stream would never fire.
    app.streambundle.getSelfStream('tanks.fuel.0.currentLevel').push(0.5)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        const values = handled[0].updates[0].values
        const cur = values.find(
          (v: any) => v.path === 'tanks.fuel.0.currentVolume'
        )
        cur.should.exist
        // 0.5 * 0.05 m^3 = 0.025 m^3
        cur.value.should.be.closeTo(0.025, 1e-9)
        plugin.stop()
        done()
      } catch (e) {
        plugin.stop()
        done(e as Error)
      }
    }, 100)
  })

  it('emits currentVolume for tankVolume2 when capacity is streamed (no defaults seed)', (done) => {
    // Companion to the seeded case: confirms that the streamed
    // capacity path still works after the patch: a tank sender or a
    // separate plugin pushing capacity should drive the combine
    // exactly as it did before.
    const { app, handled } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)

    plugin.start({
      traffic: { notificationZones: [] },
      tank_instances: 'fuel.0',
      tanks: {
        'tankVolume2_fuel.0': true
      }
    })

    app.streambundle.getSelfStream('tanks.fuel.0.capacity').push(0.1)
    app.streambundle.getSelfStream('tanks.fuel.0.currentLevel').push(0.5)

    setTimeout(() => {
      try {
        handled.length.should.be.greaterThan(0)
        const values = handled[handled.length - 1].updates[0].values
        const cur = values.find(
          (v: any) => v.path === 'tanks.fuel.0.currentVolume'
        )
        cur.should.exist
        // 0.5 * 0.1 m^3 = 0.05 m^3
        cur.value.should.be.closeTo(0.05, 1e-9)
        plugin.stop()
        done()
      } catch (e) {
        plugin.stop()
        done(e as Error)
      }
    }, 100)
  })

  it('runs the calculator at most once per debounceDelay, not once per input', (done) => {
    // Expensive calculators (sun, moon, celestial) set a long
    // debounceDelay. The delay has to bound how often the calculator
    // runs, not only how often its output is published: otherwise a
    // 60 s debounce still runs the calculator on every position update.
    //
    // windShift (debounceDelay 200) reads directionChangeAlarm via
    // getSelfPath on every call, which lets us count calculator runs.
    const { app } = makeApp({
      'environment.wind.directionChangeAlarm.value': 0.5
    })
    let calls = 0
    const getSelfPath = app.getSelfPath
    app.getSelfPath = (p: string) => {
      if (p === 'environment.wind.directionChangeAlarm.value') calls++
      return getSelfPath(p)
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({
      traffic: { notificationZones: [] },
      wind: { windShift: true }
    })

    const stream = app.streambundle.getSelfStream(
      'environment.wind.angleApparent'
    )
    for (let i = 0; i < 50; i++) stream.push(0.1 + i * 0.001)

    setTimeout(() => {
      try {
        // debounceImmediate passes the first value of the burst and drops
        // the rest inside the 200 ms window.
        calls.should.equal(1)
        // After the window has passed, the next input runs it again.
        stream.push(0.2)
        setTimeout(() => {
          try {
            calls.should.equal(2)
            plugin.stop()
            done()
          } catch (e) {
            plugin.stop()
            done(e as Error)
          }
        }, 20)
      } catch (e) {
        plugin.stop()
        done(e as Error)
      }
    }, 250)
  })

  it('keeps running a calculator after it throws', (done) => {
    // leeway (debounceDelay 200) throws on a null attitude. The exception
    // must not leave the debounce window open: later valid inputs still
    // have to produce output, and the error has to be logged.
    const { app, handled } = makeApp()
    const errors: string[] = []
    app.error = (msg: string) => errors.push(msg)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({
      traffic: { notificationZones: [] },
      heading: { leeway: true }
    })
    const attitude = app.streambundle.getSelfStream('navigation.attitude')
    const stw = app.streambundle.getSelfStream('navigation.speedThroughWater')
    // signalk-server pushes deltas inside a try/catch; mirror that so a
    // throw that escapes the plugin fails the assertions, not the push.
    const push = (stream: any, value: unknown) => {
      try {
        stream.push(value)
      } catch {
        // counted by the assertions below
      }
    }
    const leeways = () =>
      handled
        .flatMap((d: any) => d.updates.flatMap((u: any) => u.values ?? []))
        .filter((v: any) => v.path === 'performance.leeway').length

    push(stw, 3)
    push(attitude, { roll: 0.1, pitch: 0, yaw: 0 })
    setTimeout(() => {
      push(attitude, null) // leading edge of a new window: throws
      setTimeout(() => {
        push(attitude, { roll: 0.2, pitch: 0, yaw: 0 })
        setTimeout(() => {
          try {
            leeways().should.equal(2)
            errors.length.should.equal(1)
            errors[0]!.should.contain('heading.leeway')
            plugin.stop()
            done()
          } catch (e) {
            plugin.stop()
            done(e as Error)
          }
        }, 20)
      }, 250)
    }, 250)
  })
})

describe('retired calcs in the config schema', function () {
  it('replaces a retired calc that is not enabled with its note', () => {
    const { app } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({ depth: { belowKeel: true } })
    const traffic = plugin.schema().properties.traffic
    traffic.description.should.include('Collision Alerts plugin')
    traffic.properties.should.not.have.property('CPA')
    traffic.properties.should.not.have.property('notificationZones')
    plugin.uiSchema().traffic['ui:order'].should.not.include('CPA')
    plugin.stop()
  })

  it('treats a retired calc as not enabled before start()', () => {
    const { app } = makeApp()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    const traffic = plugin.schema().properties.traffic
    traffic.properties.should.not.have.property('CPA')
  })

  it('keeps a retired calc that is enabled, marked deprecated', () => {
    const { app } = makeApp()
    app.getPath = () => undefined
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({ traffic: { CPA: true, notificationZones: [] } })
    const traffic = plugin.schema().properties.traffic
    traffic.should.not.have.property('description')
    traffic.properties.CPA.title.should.match(/^❗DEPRECATED/)
    traffic.properties.should.have.property('notificationZones')
    plugin.stop()
  })
})
