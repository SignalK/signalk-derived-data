import * as chai from 'chai'
import {
  FOREIGN_LIVE_MS,
  FOREIGN_RECLAIM_MS,
  FOREIGN_RELEASE_MS,
  AUTO_POLL_INTERVAL_MS,
  ForeignSourceTracker,
  describeStatus,
  discoverInstances,
  foreignTimestamps,
  isAutoEligible,
  resolveMode,
  selectCalculations
} from '../src/auto'
import type { DataModel } from '../src/auto'
import type { Calculation } from '../src/types'
import { getPath } from './helpers'
chai.should()

function calc(
  optionKey: string,
  derivedFrom: string[],
  outputs: string[] | undefined,
  extra: Partial<Calculation> = {}
): Calculation {
  return {
    group: 'g',
    optionKey,
    title: optionKey,
    derivedFrom,
    outputs,
    calculator: () => undefined,
    ...extra
  }
}

function model(foreign: string[], values: string[] = []): DataModel {
  const foreignSet = new Set(foreign)
  const valueSet = new Set([...foreign, ...values])
  return {
    providedElsewhere: (p) => foreignSet.has(p),
    hasForeignValue: (p) => foreignSet.has(p),
    hasValue: (p) => valueSet.has(p)
  }
}

function active(status: Map<string, { state: string }>): string[] {
  return [...status.entries()]
    .filter(([, s]) => s.state === 'active')
    .map(([key]) => key)
}

describe('auto mode: resolveMode', () => {
  it('runs a fresh install (no configuration) in auto mode', () => {
    resolveMode(undefined).should.equal('auto')
    resolveMode({}).should.equal('auto')
  })

  it('keeps a saved configuration without mode in manual mode', () => {
    resolveMode({ heading: { heading: true } }).should.equal('manual')
  })

  it('honours an explicit mode', () => {
    resolveMode({ mode: 'auto', default_ttl: 0 }).should.equal('auto')
    resolveMode({ mode: 'manual' }).should.equal('manual')
  })
})

describe('auto mode: selectCalculations', () => {
  const variation = calc(
    'magneticVariation',
    ['navigation.position'],
    ['navigation.magneticVariation']
  )
  const heading = calc(
    'heading',
    ['navigation.headingMagnetic', 'navigation.magneticVariation'],
    ['navigation.headingTrue']
  )
  const leewayAngle = calc(
    'leewayAngle',
    ['navigation.headingTrue', 'navigation.courseOverGroundTrue'],
    ['navigation.leewayAngle']
  )

  it('follows chains through calculations it has chosen', () => {
    const status = selectCalculations(
      [leewayAngle, heading, variation],
      model([
        'navigation.position',
        'navigation.headingMagnetic',
        'navigation.courseOverGroundTrue'
      ])
    )
    active(status).should.have.members([
      'g/magneticVariation',
      'g/heading',
      'g/leewayAngle'
    ])
  })

  it('reports the inputs a calculation waits for', () => {
    const status = selectCalculations(
      [heading],
      model(['navigation.headingMagnetic'])
    )
    status.get('g/heading')!.should.deep.equal({
      state: 'waiting',
      missing: ['navigation.magneticVariation']
    })
  })

  it('leaves a path alone that another source already provides', () => {
    const status = selectCalculations(
      [heading],
      model([
        'navigation.headingMagnetic',
        'navigation.magneticVariation',
        'navigation.headingTrue'
      ])
    )
    status.get('g/heading')!.should.deep.equal({
      state: 'fromSensor',
      paths: ['navigation.headingTrue']
    })
  })

  it('never starts two calculations that only feed each other', () => {
    const belowKeel = calc(
      'belowKeel',
      ['environment.depth.belowSurface'],
      ['environment.depth.belowKeel']
    )
    const belowSurface = calc(
      'belowSurface',
      ['environment.depth.belowKeel'],
      ['environment.depth.belowSurface']
    )
    const status = selectCalculations([belowKeel, belowSurface], model([]))
    active(status).should.deep.equal([])
  })

  it('computes the other depth when a sensor provides one', () => {
    const belowKeel = calc(
      'belowKeel',
      ['environment.depth.belowSurface'],
      ['environment.depth.belowKeel']
    )
    const belowSurface = calc(
      'belowSurface',
      ['environment.depth.belowKeel'],
      ['environment.depth.belowSurface']
    )
    const status = selectCalculations(
      [belowKeel, belowSurface],
      model(['environment.depth.belowSurface'])
    )
    active(status).should.deep.equal(['g/belowKeel'])
    status.get('g/belowSurface')!.state.should.equal('fromSensor')
  })

  it('gives each output a single producer, preferring the earlier one', () => {
    const a = calc('vmgA', ['x'], ['performance.velocityMadeGood'])
    const b = calc('vmgB', ['x'], ['performance.velocityMadeGood'])
    const status = selectCalculations([a, b], model(['x']))
    active(status).should.deep.equal(['g/vmgA'])
    status.get('g/vmgB')!.should.deep.equal({
      state: 'fromCalculation',
      paths: ['performance.velocityMadeGood']
    })
  })

  it('waits for the vessel data a calculation requires', () => {
    const belowKeel = calc(
      'belowKeel',
      ['environment.depth.belowSurface'],
      ['environment.depth.belowKeel'],
      { requires: ['design.draft.value.maximum'] }
    )
    const without = selectCalculations(
      [belowKeel],
      model(['environment.depth.belowSurface'])
    )
    without.get('g/belowKeel')!.should.deep.equal({
      state: 'waiting',
      missing: ['design.draft.value.maximum']
    })
    const withDraft = selectCalculations(
      [belowKeel],
      model(['environment.depth.belowSurface'], ['design.draft.value.maximum'])
    )
    active(withDraft).should.deep.equal(['g/belowKeel'])
  })

  it('excludes calculations marked auto: false, deprecated, retired or without outputs', () => {
    const status = selectCalculations(
      [
        calc('windShift', ['x'], ['notifications.windShift'], {
          auto: false
        }),
        calc('old', ['x'], ['y'], { deprecated: true }),
        calc('retired', ['x'], ['z'], { retiredNote: 'use another plugin' }),
        calc('noOutputs', ['x'], undefined),
        calc('emptyOutputs', ['x'], [])
      ],
      model(['x'])
    )
    ;[...status.values()]
      .map((s) => s.state)
      .should.deep.equal([
        'excluded',
        'excluded',
        'excluded',
        'excluded',
        'excluded'
      ])
  })

  it('reads deprecation from the flag, not from the title', () => {
    isAutoEligible(
      calc('a', ['x'], ['y'], { title: 'DEPRECATED (use z)' })
    ).should.equal(true)
    isAutoEligible(calc('a', ['x'], ['y'], { deprecated: true })).should.equal(
      false
    )
  })
})

describe('auto mode: preferred calculations', () => {
  // Real keys from PREFERRED_CALCULATIONS: Ground Wind is preferred for
  // environment.wind.directionTrue.
  const groundWind = calc(
    'groundWind',
    ['navigation.headingTrue', 'navigation.speedOverGround'],
    [
      'environment.wind.directionTrue',
      'environment.wind.angleTrueGround',
      'environment.wind.speedOverGround'
    ],
    { group: 'wind' }
  )
  const directionTrue = calc(
    'directionTrue',
    ['navigation.headingTrue', 'environment.wind.angleTrueWater'],
    ['environment.wind.directionTrue'],
    { group: 'wind' }
  )
  const heading = calc(
    'heading',
    ['navigation.headingMagnetic', 'navigation.magneticVariation'],
    ['navigation.headingTrue']
  )
  const sensors = [
    'navigation.headingMagnetic',
    'navigation.magneticVariation',
    'navigation.speedOverGround',
    'environment.wind.angleTrueWater'
  ]

  it('prefers the listed calculation whatever the load order', () => {
    // Both wait for the true heading from the chain; the fallback is
    // listed first and would otherwise win.
    const status = selectCalculations(
      [directionTrue, heading, groundWind],
      model(sensors)
    )
    active(status).should.have.members(['g/heading', 'wind/groundWind'])
    status.get('wind/directionTrue')!.should.deep.equal({
      state: 'fromCalculation',
      paths: ['environment.wind.directionTrue']
    })
  })

  it('runs the fallback when the preferred one lacks an input', () => {
    const status = selectCalculations(
      [groundWind, heading, directionTrue],
      model(sensors.filter((p) => p !== 'navigation.speedOverGround'))
    )
    active(status).should.have.members(['g/heading', 'wind/directionTrue'])
    status.get('wind/groundWind')!.state.should.equal('waiting')
  })

  // A wind instrument provides the ground wind angle but no true wind
  // direction. Ground Wind is skipped whole, so its true wind direction
  // does not mix with the instrument's angle, and the through-water
  // calculation provides the direction.
  it('skips a calculation whole when a sensor provides one output', () => {
    const status = selectCalculations(
      [groundWind, heading, directionTrue],
      model([...sensors, 'environment.wind.angleTrueGround'])
    )
    status.get('wind/groundWind')!.should.deep.equal({
      state: 'fromSensor',
      paths: ['environment.wind.angleTrueGround']
    })
    active(status).should.have.members(['g/heading', 'wind/directionTrue'])
  })

  it('leaves calculations without a preference in load order', () => {
    const a = calc('a', ['x'], ['shared'])
    const b = calc('b', ['x'], ['shared'])
    active(selectCalculations([b, a], model(['x']))).should.deep.equal(['g/b'])
  })

  it('falls back to groundWindCog only when heading-based alternatives cannot run', () => {
    const groundWindCog = calc(
      'groundWindCog',
      ['navigation.courseOverGroundTrue', 'navigation.speedOverGround'],
      groundWind.outputs!,
      { group: 'wind' }
    )
    const allSensors = [...sensors, 'navigation.courseOverGroundTrue']

    // With heading derived via a chain, groundWind wins even when
    // groundWindCog is loaded first with direct sensor inputs.
    const withCompass = selectCalculations(
      [groundWindCog, directionTrue, heading, groundWind],
      model(allSensors)
    )
    active(withCompass).should.have.members(['g/heading', 'wind/groundWind'])
    withCompass.get('wind/groundWindCog')!.state.should.equal('fromCalculation')

    // Without a compass, groundWindCog runs.
    const noCompass = selectCalculations(
      [groundWind, heading, directionTrue, groundWindCog],
      model([
        'navigation.courseOverGroundTrue',
        'navigation.speedOverGround',
        'environment.wind.angleTrueWater'
      ])
    )
    active(noCompass).should.deep.equal(['wind/groundWindCog'])
    noCompass.get('wind/groundWind')!.state.should.equal('waiting')
    noCompass.get('wind/directionTrue')!.state.should.equal('waiting')

    // When the 1st preference cannot run, the 2nd beats the 3rd regardless of load order.
    const missingGround = { ...groundWind, derivedFrom: ['missing.input'] }
    const middleWins = selectCalculations(
      [groundWindCog, directionTrue, heading, missingGround],
      model(allSensors)
    )
    active(middleWins).should.have.members(['g/heading', 'wind/directionTrue'])
    middleWins.get('wind/groundWindCog')!.should.deep.equal({
      state: 'fromCalculation',
      paths: ['environment.wind.directionTrue']
    })
  })
})

describe('auto mode: describeStatus', () => {
  it('explains each state', () => {
    describeStatus({ state: 'active' }).should.equal('auto: active')
    describeStatus({ state: 'waiting', missing: ['a', 'b'] }).should.equal(
      'auto: waiting for a, b'
    )
    describeStatus({ state: 'fromSensor', paths: ['a'] }).should.contain(
      'a already comes from another source'
    )
    describeStatus({ state: 'fromCalculation', paths: ['a'] }).should.contain(
      'a already comes from another calculation'
    )
    describeStatus({ state: 'excluded' }).should.equal(
      'auto: never enabled automatically'
    )
  })
})

describe('auto mode: discoverInstances', () => {
  it('reads engines, batteries and tanks from the data model', () => {
    const self = {
      propulsion: {
        port: { revolutions: { value: 10, $source: 'n2k' } },
        starboard: { revolutions: { value: 12, $source: 'n2k' } }
      },
      electrical: {
        batteries: { house: { voltage: { value: 12.6, $source: 'n2k' } } }
      },
      tanks: {
        fuel: { 0: { currentLevel: { value: 0.5, $source: 'n2k' } } },
        freshWater: { bow: { currentLevel: { value: 0.8, $source: 'n2k' } } }
      }
    }
    discoverInstances((p) => getPath(self, p)).should.deep.equal({
      engines: ['port', 'starboard'],
      batteries: ['house'],
      tanks: ['fuel.0', 'freshWater.bow']
    })
  })

  it('returns empty lists on a boat without them', () => {
    discoverInstances(() => undefined).should.deep.equal({
      engines: [],
      batteries: [],
      tanks: []
    })
  })
})

describe('auto mode: foreignTimestamps', () => {
  it('reads the source and timestamp of a leaf', () => {
    foreignTimestamps(
      { value: 1, $source: 'n2k.1', timestamp: 'T1' },
      'derived-data'
    ).should.deep.equal(['T1'])
    foreignTimestamps(
      { value: 1, $source: 'derived-data', timestamp: 'T1' },
      'derived-data'
    ).should.deep.equal([])
    foreignTimestamps(undefined, 'derived-data').should.deep.equal([])
    foreignTimestamps(null, 'derived-data').should.deep.equal([])
  })

  it('counts a value without timestamp as present', () => {
    foreignTimestamps({ value: 1, $source: 'n2k.1' }, 'own').should.deep.equal([
      ''
    ])
    foreignTimestamps({ value: 1 }, 'own').should.deep.equal([''])
  })

  it('sees another source next to its own', () => {
    foreignTimestamps(
      {
        value: 1,
        $source: 'derived-data',
        timestamp: 'T2',
        values: {
          'derived-data': { value: 1, timestamp: 'T2' },
          'n2k.1': { value: 1, timestamp: 'T1' }
        }
      },
      'derived-data'
    ).should.deep.equal(['T1'])
  })

  it('looks below a branch and skips meta', () => {
    const moon = {
      meta: { description: 'x' },
      phase: { value: 0.5, $source: 'derived-data', timestamp: 'T1' },
      times: { rise: { value: 'x', $source: 'derived-data', timestamp: 'T1' } }
    }
    foreignTimestamps(moon, 'derived-data').should.deep.equal([])
    moon.times.rise.$source = 'astro-plugin'
    foreignTimestamps(moon, 'derived-data').should.deep.equal(['T1'])
  })
})

describe('auto mode: ForeignSourceTracker', () => {
  const poll = AUTO_POLL_INTERVAL_MS
  const path = 'navigation.headingTrue'

  it('has the hysteresis thresholds in a sensible order', () => {
    FOREIGN_LIVE_MS.should.be.at.least(poll)
    FOREIGN_RECLAIM_MS.should.be.at.least(poll)
    FOREIGN_RELEASE_MS.should.be.above(FOREIGN_LIVE_MS)
  })

  it('reports no source for a path without foreign values', () => {
    new ForeignSourceTracker().provides(path, [], false, 0).should.equal(false)
  })

  // The compass sent headingTrue once and then only magnetic heading:
  // the data model keeps the old value, which must not block True
  // Heading for good.
  it('releases a path whose source stopped updating', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], false, 0).should.equal(true)
    tracker
      .provides(path, ['T1'], false, FOREIGN_RELEASE_MS - 1)
      .should.equal(true)
    tracker
      .provides(path, ['T1'], false, FOREIGN_RELEASE_MS)
      .should.equal(false)
  })

  it('holds a path while its source keeps updating', () => {
    const tracker = new ForeignSourceTracker()
    for (let i = 0; i < 20; i++) {
      tracker.provides(path, [`T${i}`], false, i * poll).should.equal(true)
    }
  })

  // A source with a skewed clock, or a log the server replays, carries
  // timestamps far from now; what counts is that they move.
  it('judges a source by its timestamps moving, not by their age', () => {
    const tracker = new ForeignSourceTracker()
    const now = Date.parse('2026-06-01T12:00:00Z')
    tracker
      .provides(path, ['2001-01-01T00:00:00Z'], false, now)
      .should.equal(true)
    tracker
      .provides(path, ['2001-01-01T00:00:01Z'], false, now + 10 * poll)
      .should.equal(true)
  })

  it('hands the path back to a source that resumes and keeps reporting', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], false, 0)
    tracker
      .provides(path, ['T1'], false, FOREIGN_RELEASE_MS)
      .should.equal(false)
    // The calculation now writes the path; the source comes back.
    const back = FOREIGN_RELEASE_MS + poll
    tracker.provides(path, ['T2'], true, back).should.equal(false)
    tracker.provides(path, ['T3'], true, back + poll).should.equal(false)
    tracker
      .provides(path, ['T4'], true, back + FOREIGN_RECLAIM_MS)
      .should.equal(true)
  })

  // The source of the stale value sends one more value, as the compass
  // did, and falls silent again. The calculation keeps the path instead
  // of handing it over and leaving that value standing.
  it('does not hand the path back for a single stray value', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], true, 0).should.equal(false)
    tracker.provides(path, ['T2'], true, 10 * poll).should.equal(false)
    for (let t = 11 * poll; t < 30 * poll; t += poll) {
      tracker.provides(path, ['T2'], true, t).should.equal(false)
    }
  })

  // A source that reports in bursts with gaps longer than
  // FOREIGN_LIVE_MS never builds a run long enough to take the path back.
  it('does not flap with a source that reports in short bursts', () => {
    const tracker = new ForeignSourceTracker()
    let t = 0
    for (let burst = 0; burst < 5; burst++) {
      tracker.provides(path, [`B${burst}a`], true, t).should.equal(false)
      tracker.provides(path, [`B${burst}b`], true, t + poll).should.equal(false)
      t += poll + FOREIGN_LIVE_MS
    }
  })

  it('keeps holding when an update falls between two polls', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], false, 0)
    // The source updated only every other poll.
    tracker.provides(path, ['T1'], false, poll).should.equal(true)
    tracker.provides(path, ['T2'], false, 2 * poll).should.equal(true)
    tracker.provides(path, ['T2'], false, 3 * poll).should.equal(true)
  })

  it('forgets a path whose foreign value is gone', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], true, 0)
    tracker.provides(path, [], true, poll).should.equal(false)
    // Seen again, the source starts a new run.
    tracker.provides(path, ['T1'], true, 2 * poll).should.equal(false)
  })

  it('answers the same within one poll', () => {
    const tracker = new ForeignSourceTracker()
    tracker.provides(path, ['T1'], true, 0)
    tracker.provides(path, ['T2'], true, poll)
    tracker.provides(path, ['T3'], true, 2 * poll).should.equal(true)
    tracker.provides(path, ['T3'], true, 2 * poll).should.equal(true)
  })
})
