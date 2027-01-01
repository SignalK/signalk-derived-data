// Integration tests for auto mode: the plugin started with an empty
// configuration (what the server passes when it enables the plugin by
// default) picks calculations from what the data model holds.
//
// Only the auto-mode timers are faked, by their delay, so the Bacon
// streams keep running on real timers. Mocha has run for less than the
// start delay, so start() always schedules a fake start timer.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Bacon: any = require('baconjs')
import * as chai from 'chai'
import { getPath } from '../helpers'
import {
  AUTO_POLL_INTERVAL_MS,
  FOREIGN_RECLAIM_MS,
  FOREIGN_RELEASE_MS
} from '../../src/auto'
chai.should()

interface FakeTimer {
  fn: () => void
  cleared: boolean
}

const real = {
  setTimeout: global.setTimeout,
  setInterval: global.setInterval,
  clearTimeout: global.clearTimeout,
  clearInterval: global.clearInterval
}
const realDateNow = Date.now
let startTimers: FakeTimer[] = []
let pollTimers: FakeTimer[] = []
// Auto mode reads Date.now to tell how long a source has been silent.
// Moving the clock forward, rather than freezing it, keeps the Bacon
// stream timing intact.
let clockOffset = 0
const advanceClock = (ms: number) => {
  clockOffset += ms
}

function fakeTimer(list: FakeTimer[], fn: () => void): FakeTimer {
  const timer = { fn, cleared: false }
  list.push(timer)
  return timer
}

function clear(timer: unknown, realClear: (t: any) => void) {
  if (startTimers.includes(timer as FakeTimer)) {
    ;(timer as FakeTimer).cleared = true
  } else if (pollTimers.includes(timer as FakeTimer)) {
    ;(timer as FakeTimer).cleared = true
  } else {
    realClear(timer)
  }
}

function node(value: unknown, $source = 'n2k.1') {
  return { value, $source }
}

// A value another source wrote, next to this plugin's own, as the data
// model holds a path with two sources.
function besideOwn(value: unknown, $source: string, timestamp: string) {
  return {
    value,
    $source,
    timestamp,
    values: {
      [$source]: { value, timestamp },
      'derived-data': { value, timestamp: '2026-01-01T00:00:00Z' }
    }
  }
}

function toggle(plugin: any, group: string, optionKey: string) {
  return plugin.schema().properties[group].properties[optionKey]
}

function makeApp(self: Record<string, unknown>, saved: object = {}) {
  const streams: Record<string, any> = {}
  const handled: any[] = []
  const status: string[] = []
  const app: any = {
    selfId: 'test',
    streambundle: {
      getSelfStream: (path: string) => {
        if (!streams[path]) streams[path] = new Bacon.Bus()
        return streams[path]
      }
    },
    handleMessage: (_id: string, delta: unknown) => handled.push(delta),
    debug: () => {},
    error: () => {},
    setPluginStatus: (msg: string) => status.push(msg),
    setPluginError: () => {},
    getSelfPath: (path: string) => getPath(self, path),
    registerDeltaInputHandler: () => {},
    readPluginOptions: () => saved,
    signalk: { self: 'vessels.test' }
  }
  return { app, streams, handled, status }
}

function emitted(handled: any[], path: string): unknown[] {
  return handled.flatMap((delta) =>
    (delta.updates[0].values ?? [])
      .filter((v: any) => v.path === path)
      .map((v: any) => v.value)
  )
}

function metaPaths(handled: any[]): string[] {
  return handled.flatMap((delta) =>
    (delta.updates[0].meta ?? []).map((m: any) => m.path)
  )
}

const wait = (ms: number) =>
  new Promise((resolve) => real.setTimeout(resolve, ms))

describe('plugin auto mode', function () {
  beforeEach(() => {
    startTimers = []
    pollTimers = []
    clockOffset = 0
    Date.now = () => realDateNow() + clockOffset
    ;(global as any).setTimeout = (fn: () => void, ms?: number, ...a: any[]) =>
      // The start delay shrinks with process uptime; the stream
      // debounce timers stay well below a second.
      ms !== undefined && ms >= 1000
        ? fakeTimer(startTimers, fn)
        : (real.setTimeout as any)(fn, ms, ...a)
    ;(global as any).setInterval = (
      fn: () => void,
      ms?: number,
      ...a: any[]
    ) =>
      ms === AUTO_POLL_INTERVAL_MS
        ? fakeTimer(pollTimers, fn)
        : (real.setInterval as any)(fn, ms, ...a)
    ;(global as any).clearTimeout = (t: unknown) => clear(t, real.clearTimeout)
    ;(global as any).clearInterval = (t: unknown) =>
      clear(t, real.clearInterval)
  })

  afterEach(() => {
    Object.assign(global, real)
    Date.now = realDateNow
  })

  it('waits for sensors, then runs what their data allows', async () => {
    const self: Record<string, any> = {
      navigation: {
        headingMagnetic: node(1.0),
        magneticVariation: node(0.1)
      }
    }
    const { app, streams, handled, status } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})

    status[0]!.should.contain('waiting for sensors')
    startTimers.length.should.equal(1)
    ;(streams['navigation.headingMagnetic'] === undefined).should.equal(true)

    startTimers[0]!.fn()
    status[status.length - 1]!.should.match(
      /^Auto mode: \d+ calculations? active$/
    )
    // Variation first: debounceImmediate passes only the first of a
    // synchronous burst, which must already carry both inputs.
    streams['navigation.magneticVariation'].push(0.1)
    streams['navigation.headingMagnetic'].push(1.0)
    await wait(300)
    emitted(handled, 'navigation.headingTrue').should.have.lengthOf.above(0)

    // A compass starts reporting true heading. The calculation steps
    // aside once the compass has kept reporting for FOREIGN_RECLAIM_MS.
    let second = 10
    const compassReports = () => {
      self['navigation'].headingTrue = besideOwn(
        1.1,
        'n2k.2',
        `2026-01-01T00:00:${second++}Z`
      )
    }
    for (let t = 0; t < FOREIGN_RECLAIM_MS; t += AUTO_POLL_INTERVAL_MS) {
      compassReports()
      pollTimers[0]!.fn()
      toggle(plugin, 'heading', 'heading').description.should.equal(
        'auto: active'
      )
      advanceClock(AUTO_POLL_INTERVAL_MS)
    }
    compassReports()
    pollTimers[0]!.fn()
    toggle(plugin, 'heading', 'heading').description.should.contain(
      'navigation.headingTrue already comes from another source'
    )
    const before = emitted(handled, 'navigation.headingTrue').length
    streams['navigation.headingMagnetic'].push(1.2)
    await wait(300)
    emitted(handled, 'navigation.headingTrue').length.should.equal(before)

    plugin.stop()
    pollTimers[0]!.cleared.should.equal(true)
  })

  it('does not count its own output as a sensor', async () => {
    const self: Record<string, any> = {
      navigation: {
        headingMagnetic: node(1.0),
        magneticVariation: node(0.1),
        headingTrue: node(1.1, 'derived-data')
      }
    }
    const { app, streams, handled } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()
    // Variation first: debounceImmediate passes only the first of a
    // synchronous burst, which must already carry both inputs.
    streams['navigation.magneticVariation'].push(0.1)
    streams['navigation.headingMagnetic'].push(1.0)
    await wait(100)
    emitted(handled, 'navigation.headingTrue').should.have.lengthOf.above(0)
    plugin.stop()
  })

  it('adds a new battery without restarting running calculations', async () => {
    const self: Record<string, any> = {
      navigation: {
        headingMagnetic: node(1.0),
        magneticVariation: node(0.1)
      }
    }
    const { app, streams, handled } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()
    // True heading debounces for 200 ms, so pushes are spaced wider.
    streams['navigation.magneticVariation'].push(0.1)
    streams['navigation.headingMagnetic'].push(1.0)
    await wait(300)

    self['electrical'] = {
      batteries: { house: { voltage: node(12.5), current: node(2) } }
    }
    metaPaths(handled).should.not.include('electrical.batteries.house.power')
    pollTimers[0]!.fn()
    toggle(plugin, 'electrical', 'batterPowerhouse').description.should.equal(
      'auto: active'
    )
    // A calculation auto mode starts publishes its meta, as in manual mode.
    metaPaths(handled).should.include('electrical.batteries.house.power')
    // The heading calculation kept its subscription and the variation it
    // had seen, so a new heading alone produces a value.
    const before = emitted(handled, 'navigation.headingTrue').length
    streams['navigation.headingMagnetic'].push(1.2)
    await wait(300)
    emitted(handled, 'navigation.headingTrue').length.should.equal(before + 1)
    plugin.stop()
  })

  it('cancels the start delay on stop', () => {
    const { app } = makeApp({})
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    plugin.stop()
    startTimers[0]!.cleared.should.equal(true)
  })

  it('skips the start delay on a restart long after boot', async () => {
    const realUptime = process.uptime
    process.uptime = () => 600
    try {
      const self = {
        navigation: {
          headingMagnetic: node(1.0),
          magneticVariation: node(0.1)
        }
      }
      const { app, status } = makeApp(self)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const plugin = require('../../src')(app)
      plugin.start({ mode: 'auto' })
      startTimers.length.should.equal(0)
      await wait(10)
      status[status.length - 1]!.should.match(/calculations? active$/)
      plugin.stop()
    } finally {
      process.uptime = realUptime
    }
  })

  it('reports an error in a poll as a plugin error', () => {
    const { app } = makeApp({})
    const errors: string[] = []
    app.setPluginError = (msg: string) => errors.push(msg)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    app.getSelfPath = () => {
      throw new Error('boom')
    }
    ;(() => startTimers[0]!.fn()).should.not.throw()
    errors.should.deep.equal(['Auto mode: boom'])
    plugin.stop()
  })

  it('keeps a saved configuration without mode in manual mode', () => {
    const { app, status } = makeApp({})
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({ heading: { heading: false } })
    startTimers.length.should.equal(0)
    status.length.should.equal(0)
    plugin.stop()
  })

  it('finds engines in the data model', () => {
    const self = {
      propulsion: { main: { revolutions: node(20) } },
      navigation: { speedThroughWater: node(3) }
    }
    const { app } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()
    const propulsion = plugin.schema().properties.propulsion.properties
    propulsion.mainstate.description.should.equal('auto: active')
    propulsion.propslipmain.description.should.contain(
      'auto: waiting for propulsion.main.transmission.gearRatio.value'
    )
    ;(propulsion.statestarboard === undefined).should.equal(true)
    plugin.stop()
  })

  it('shows the status of each calculation and the mode in the schema', () => {
    const self = { navigation: { headingMagnetic: node(1.0) } }
    const { app } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()
    const schema = plugin.schema()
    schema.properties.mode.default.should.equal('auto')
    schema.properties.default_ttl.default.should.equal(5)
    const heading = schema.properties.heading.properties.heading
    heading.description.should.equal(
      'auto: waiting for navigation.magneticVariation'
    )
    heading['x-autoState'].should.equal('waiting')
    // Config panels find the calculation checkboxes by the `[paths]`
    // list that ends the title.
    heading.title.should.match(/\s*\[(.+)\]$/)
    plugin.uiSchema()['ui:order'][0].should.equal('mode')
    plugin.stop()
  })

  it('defaults the mode from the saved configuration while stopped', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fresh = require('../../src')(makeApp({}, {}).app)
    fresh.schema().properties.mode.default.should.equal('auto')

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const existing = require('../../src')(
      makeApp({}, { enabled: false, configuration: { heading: {} } }).app
    )
    existing.schema().properties.mode.default.should.equal('manual')
    existing.schema().properties.default_ttl.default.should.equal(0)
  })

  // The compass sent headingTrue once and then only magnetic heading. The
  // data model keeps that value; True Heading takes the path over once
  // the compass has been silent for FOREIGN_RELEASE_MS.
  it('takes over a path whose source fell silent', async () => {
    const self: Record<string, any> = {
      navigation: {
        headingMagnetic: node(1.0),
        magneticVariation: node(0.1),
        headingTrue: node(6.0, 'n2k.2')
      }
    }
    const { app, streams, handled } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()
    toggle(plugin, 'heading', 'heading').description.should.contain(
      'already comes from another source'
    )

    advanceClock(FOREIGN_RELEASE_MS - AUTO_POLL_INTERVAL_MS)
    pollTimers[0]!.fn()
    toggle(plugin, 'heading', 'heading').description.should.contain(
      'already comes from another source'
    )

    advanceClock(AUTO_POLL_INTERVAL_MS)
    pollTimers[0]!.fn()
    toggle(plugin, 'heading', 'heading').description.should.equal(
      'auto: active'
    )
    streams['navigation.magneticVariation'].push(0.1)
    streams['navigation.headingMagnetic'].push(1.0)
    await wait(300)
    emitted(handled, 'navigation.headingTrue').should.deep.equal([1.1])
    plugin.stop()
  })

  // Switching from manual to auto mode in the form keeps the default_ttl
  // of 0 the form saved in manual mode.
  it('holds back duplicates when the saved TTL is 0', async () => {
    const self = {
      navigation: { headingMagnetic: node(1.0), magneticVariation: node(0.1) }
    }
    const { app, streams, handled } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({ mode: 'auto', default_ttl: 0 })
    startTimers[0]!.fn()
    streams['navigation.magneticVariation'].push(0.1)
    streams['navigation.headingMagnetic'].push(1.0)
    await wait(300)
    // The first repeat opens the TTL window (see createSkipFunction); the
    // second falls inside it.
    for (let i = 0; i < 2; i++) {
      streams['navigation.headingMagnetic'].push(1.0)
      await wait(300)
    }
    emitted(handled, 'navigation.headingTrue').should.have.lengthOf(2)
    plugin.stop()
  })

  it('stops the calculation objects it started, after a reload', () => {
    // Wrap the battery calculation so each object records its own stop.
    const modulePath = require.resolve('../../src/calcs/batteryPower')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const original = require(modulePath)
    const created: any[] = []
    const stopped: any[] = []
    require.cache[modulePath]!.exports = (app: any, plugin: any) =>
      original(app, plugin).map((calc: any) => {
        const wrapped = { ...calc, stop: () => stopped.push(wrapped) }
        created.push(wrapped)
        return wrapped
      })
    try {
      const self: Record<string, any> = {
        electrical: {
          batteries: { house: { voltage: node(12.5), current: node(2) } }
        }
      }
      const { app } = makeApp(self)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const plugin = require('../../src')(app)
      plugin.start({})
      startTimers[0]!.fn()
      const started = created.filter((c) => c.optionKey === 'batterPowerhouse')
      started.should.have.lengthOf(1)

      // A second battery reloads the calculations; the house battery
      // keeps running on the object it started with.
      self['electrical'].batteries.start = {
        voltage: node(12.8),
        current: node(1)
      }
      pollTimers[0]!.fn()
      created
        .filter((c) => c.optionKey === 'batterPowerhouse')
        .should.have.lengthOf(2)

      plugin.stop()
      stopped
        .map((c) => c.optionKey)
        .should.have.members(['batterPowerhouse', 'batterPowerstart'])
      stopped.should.include(started[0])
    } finally {
      require.cache[modulePath]!.exports = original
    }
  })

  it('uses groundWindCog without a compass and hands over to groundWind once headingTrue appears', async () => {
    const self: Record<string, any> = {
      navigation: {
        courseOverGroundTrue: node(1.0),
        speedOverGround: node(3.0)
      },
      environment: {
        wind: { speedApparent: node(5.0), angleApparent: node(0.5) }
      }
    }
    const { app, streams, handled } = makeApp(self)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const plugin = require('../../src')(app)
    plugin.start({})
    startTimers[0]!.fn()

    toggle(plugin, 'wind', 'groundWindCog').description.should.equal(
      'auto: active'
    )
    toggle(plugin, 'wind', 'groundWind').description.should.equal(
      'auto: waiting for navigation.headingTrue'
    )

    streams['navigation.courseOverGroundTrue'].push(1.0)
    streams['navigation.speedOverGround'].push(3.0)
    streams['environment.wind.speedApparent'].push(5.0)
    streams['environment.wind.angleApparent'].push(0.5)
    await wait(300)
    ;(
      emitted(handled, 'environment.wind.directionTrue')[0] as number
    ).should.be.closeTo(2.0459686742419585, 1e-9)
    ;(
      emitted(handled, 'environment.wind.angleTrueGround')[0] as number
    ).should.be.closeTo(1.0459686742419587, 1e-9)
    ;(
      emitted(handled, 'environment.wind.speedOverGround')[0] as number
    ).should.be.closeTo(2.769931974487608, 1e-9)

    self['navigation'].headingTrue = node(2.0)
    pollTimers[0]!.fn()
    toggle(plugin, 'wind', 'groundWind').description.should.equal(
      'auto: active'
    )
    toggle(plugin, 'wind', 'groundWindCog').description.should.contain(
      'already comes from another calculation'
    )

    streams['navigation.headingTrue'].push(2.0)
    streams['navigation.speedOverGround'].push(3.0)
    streams['environment.wind.speedApparent'].push(5.0)
    streams['environment.wind.angleApparent'].push(0.5)
    await wait(300)
    const dirs = emitted(handled, 'environment.wind.directionTrue')
    ;(dirs[dirs.length - 1] as number).should.be.closeTo(
      3.0459686742419585,
      1e-9
    )

    plugin.stop()
  })
})
