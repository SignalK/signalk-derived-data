import * as chai from 'chai'
import { getPath } from './helpers'
chai.should()
const expect = chai.expect

import { makePlugin } from './helpers'

describe('cpa_tcpa', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calcFactory: any = require('../src/calcs/cpa_tcpa')

  function cpaApp({
    vessels,
    handled = [],
    now
  }: {
    vessels: any
    handled?: any[]
    now?: string
  }): any {
    return {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: (p: string) =>
        p === 'navigation.datetime.value' ? now || undefined : undefined
    }
  }

  function cpaPlugin(traffic?: any): any {
    return makePlugin({
      traffic: {
        range: 1852,
        distanceToSelf: true,
        timelimit: 30,
        sendNotifications: true,
        notificationZones: [],
        ...traffic
      }
    })
  }

  function iso(offsetSec?: number): string {
    return new Date(Date.now() + (offsetSec || 0) * 1000).toISOString()
  }

  it('exposes the plug-and-play defaults (distanceToSelf on, range off, 30 min timelimit)', () => {
    const d = calcFactory(cpaApp({ vessels: {} }), cpaPlugin())
    const props = d.properties
    props.distanceToSelf.default.should.equal(true)
    props.range.default.should.equal(-1)
    props.timelimit.default.should.equal(1800)
    Object.keys(props)
      .slice(0, 3)
      .should.deep.equal(['distanceToSelf', 'range', 'timelimit'])
  })

  it('returns [] and emits nothing when no vessels are tracked', () => {
    const handled: any[] = []
    const app = cpaApp({ vessels: {}, handled })
    const d = calcFactory(app, cpaPlugin())
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    out.should.deep.equal([])
    handled.should.deep.equal([])
  })

  it('skips the self-vessel entry in the vessel list', () => {
    const handled: any[] = []
    const app = cpaApp({ vessels: { self: {} }, handled })
    const d = calcFactory(app, cpaPlugin())
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    out.should.deep.equal([])
  })

  it('emits a distanceToSelf delta for vessels in range', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin())
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    // handleMessage called immediately for distanceToSelf
    const distDelta = handled.find(
      (x: any) =>
        x.context === 'vessels.other' &&
        x.updates[0].values[0].path === 'navigation.distanceToSelf'
    )
    distDelta.should.exist
    out.should.be.an('array')
  })

  it('skips vessels outside the configured range', () => {
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 10, longitude: 10 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: false, range: 100 }))
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    out.should.deep.equal([])
  })

  it('cheap-reject skips distanceToSelf emission for far vessels when range>=0', () => {
    // When a positive range is configured, a vessel whose coarse lat/lon
    // delta already exceeds the range is filtered before the geolib call,
    // which also suppresses the per-tick distanceToSelf emission. Users who
    // want distances for arbitrarily-far vessels should set range < 0.
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 10, longitude: 10 }, // ~1500km away
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: 1852 }))
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    out.should.deep.equal([])
    handled.should.deep.equal([])
  })

  it('distanceToSelf is skipped on subsequent calls when the distance barely changes', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.01, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: -1 }))
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    handled
      .filter(
        (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
      )
      .should.have.length(1)
    // Second call at the exact same position: distance has not changed so
    // no new delta should be emitted.
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    handled
      .filter(
        (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
      )
      .should.have.length(1)
  })

  it('distanceToSelf re-emits once the accumulated change crosses the threshold', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.01, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: -1 }))
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    // Move self position enough to yield >1m change in computed distance.
    vessels.other.navigation.position.value = {
      latitude: 0.0105,
      longitude: 0
    }
    vessels.other.navigation.position.timestamp = iso()
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    handled
      .filter(
        (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
      )
      .should.have.length(2)
  })

  it('cheap-reject handles longitude wraparound across the ±180 meridian', () => {
    // Self at 179.9, vessel at -179.9 => great-circle arc is ~0.2deg
    // (~22km), well outside 1852m range, but the NAIVE abs(lon1-lon2)=359.8
    // would falsely accept the vessel into the cheap-reject window and fall
    // through to geolib (where the real distance also rejects it). The wrap
    // branch flips this so we still reject cheaply.
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0, longitude: -179.9 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: 1852 }))
    const out = d.calculator({ latitude: 0, longitude: 179.9 }, 0, 0)
    out.should.deep.equal([])
    handled.should.deep.equal([])
  })

  it('cheap-reject passes vessels across the date line that are within range', () => {
    // Self at 179.9995, vessel at -179.9995 => actual delta 0.001deg
    // (~111m), well inside 1852m range. The wrap-aware cheap reject must
    // NOT drop this vessel.
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0, longitude: -179.9995 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: 1852 }))
    d.calculator({ latitude: 0, longitude: 179.9995 }, 0, 0)
    const dist = handled.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
    )
    expect(dist).to.exist
  })

  it('cheap-reject is disabled when range < 0 and falls through to geolib', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 1, longitude: 0 }, // ~111 km away
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: -1 }))
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    // With range disabled, we still compute distance and emit distanceToSelf.
    const dist = handled.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
    )
    expect(dist).to.exist
    expect(dist.updates[0].values[0].value).to.be.greaterThan(100000)
  })

  it('emits null distanceToSelf + null CPA when the position is older than distanceToSelfTimelimit', () => {
    // Vessel position is 2 min old AND distanceToSelfTimelimit is 30s, so
    // it's past the long "vessel disappeared" window. Both CPA and the
    // previously-emitted distanceToSelf get nulled out.
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0001, longitude: 0 },
            timestamp: iso(-120) // 2 min ago
          },
          distanceToSelf: { value: 10 }
        }
      }
    }
    const app = cpaApp({ vessels })
    const d = calcFactory(
      app,
      cpaPlugin({ timelimit: 30, distanceToSelfTimelimit: 30 })
    )
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const nullCpa = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(nullCpa).to.exist
    expect(nullCpa.updates[0].values[0].value).to.equal(null)
  })

  it('keeps emitting distanceToSelf for an anchored vessel whose position is past timelimit but within distanceToSelfTimelimit', () => {
    // Position is 5 min old — past the 30s CPA freshness window but well
    // inside the 1 hour distanceToSelf window. Distance is still emitted
    // (so Freeboard SK keeps showing the boat) and CPA is nulled out
    // because the position is too old to project forward safely.
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0001, longitude: 0 },
            timestamp: iso(-300)
          },
          courseOverGroundTrue: { value: 0, timestamp: iso(-300) },
          speedOverGround: { value: 0, timestamp: iso(-300) }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(
      app,
      cpaPlugin({ timelimit: 30, distanceToSelfTimelimit: 3600 })
    )
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const distDelta = handled.find(
      (x: any) =>
        x.updates[0].values[0].path === 'navigation.distanceToSelf' &&
        typeof x.updates[0].values[0].value === 'number'
    )
    expect(distDelta).to.exist
    // 0.0001 deg of latitude is ~11.1 m; pin a tight range so a regression
    // that emits a stale or zero value (instead of recomputing) is caught.
    expect(distDelta.updates[0].values[0].value).to.be.within(10, 13)
    const cpaDelta = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(cpaDelta).to.exist
    expect(cpaDelta.updates[0].values[0].value).to.equal(null)
  })

  it('emits distanceToSelf for a long-stale vessel when distanceToSelfTimelimit is negative', () => {
    // distanceToSelfTimelimit: -1 disables the long cleanup gate, so a
    // 1-day-old position still produces a distance. CPA is still nulled
    // because timelimit (30s) governs CPA freshness independently.
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0005, longitude: 0 },
            timestamp: iso(-86400)
          },
          courseOverGroundTrue: { value: 0, timestamp: iso(-86400) },
          speedOverGround: { value: 0, timestamp: iso(-86400) }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const d = calcFactory(
      app,
      cpaPlugin({ timelimit: 30, distanceToSelfTimelimit: -1, range: -1 })
    )
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const distDelta = handled.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
    )
    expect(distDelta).to.exist
    // 0.0005 deg of latitude is ~55.6 m.
    expect(distDelta.updates[0].values[0].value).to.be.within(50, 60)
    const cpaDelta = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(cpaDelta).to.exist
    expect(cpaDelta.updates[0].values[0].value).to.equal(null)
  })

  it('prunes lastDistanceToSelf for vessels that drop out of the vessel tree', () => {
    // The post-loop sweep must clear cached entries for vessels no longer
    // in `vesselList`, otherwise a long-running plugin process accumulates
    // entries indefinitely on busy AIS feeds. The proof is that a vessel
    // re-appearing at the same position re-emits the distance (which would
    // be skipped by the epsilon dedupe if the cache had survived).
    const handled: any[] = []
    let vessels: any = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    const app: any = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const d = calcFactory(app, cpaPlugin({ distanceToSelf: true, range: -1 }))
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    handled
      .filter(
        (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
      )
      .should.have.length(1)
    // Vessel disappears entirely (e.g. dropped from AIS subscription).
    vessels = {}
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    // Re-appears at the SAME position. With the cache pruned by the
    // post-loop sweep, the epsilon dedupe sees a fresh entry and re-emits.
    vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 0, timestamp: iso() }
        }
      }
    }
    d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    handled
      .filter(
        (x: any) => x.updates[0].values[0].path === 'navigation.distanceToSelf'
      )
      .should.have.length(2)
  })

  it('pushes a null CPA delta when course/speed timestamps are older than the timelimit', () => {
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.0001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: 0, timestamp: iso(-120) },
          speedOverGround: { value: 0, timestamp: iso(-120) }
        }
      }
    }
    const app = cpaApp({ vessels })
    const d = calcFactory(app, cpaPlugin({ timelimit: 30 }))
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const cpaDelta = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(cpaDelta).to.exist
    expect(cpaDelta.updates[0].values[0].value).to.equal(null)
  })

  it('computes cpa/tcpa for converging vessels and fires an alert when inside a zone', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        mmsi: '123456789',
        name: 'Other',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: Math.PI, timestamp: iso() }, // south
          speedOverGround: { value: 5, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const plugin = cpaPlugin({
      notificationZones: [
        { range: 1852, timeLimit: 600, level: 'alert', active: true }
      ]
    })
    const d = calcFactory(app, plugin)
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const alert = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    alert.should.exist
    alert.updates[0].values[0].value.state.should.equal('alert')
  })

  it('clears the alarm for a previously-alarming vessel when cpa moves out of zone', () => {
    // First call fires an alarm; second call (vessel moved) clears it.
    const vesselsCloseIn = {
      other: {
        mmsi: '111',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: Math.PI, timestamp: iso() },
          speedOverGround: { value: 5, timestamp: iso() }
        }
      }
    }
    const vesselsMovedAway = {
      other: {
        mmsi: '111',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          // Moving away
          courseOverGroundTrue: { value: 0, timestamp: iso() },
          speedOverGround: { value: 5, timestamp: iso() }
        }
      }
    }
    let current = vesselsCloseIn
    const app: any = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: () => {},
      getPath: (p: string) => getPath({ vessels: current }, p),
      getSelfPath: () => undefined
    }
    const plugin = cpaPlugin({
      notificationZones: [
        { range: 1852, timeLimit: 600, level: 'alert', active: true }
      ]
    })
    const d = calcFactory(app, plugin)
    d.calculator({ latitude: 0, longitude: 0 }, 0, 5) // alarm
    current = vesselsMovedAway
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const clearDelta = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    clearDelta.should.exist
    clearDelta.updates[0].values[0].value.state.should.equal('normal')
  })

  it('honours sendNotifications = false by not producing alarm deltas', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: Math.PI, timestamp: iso() },
          speedOverGround: { value: 5, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const plugin = cpaPlugin({
      sendNotifications: false,
      notificationZones: [
        { range: 1852, timeLimit: 600, level: 'alert', active: true }
      ]
    })
    const d = calcFactory(app, plugin)
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const alarmDelta = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    expect(alarmDelta).to.be.undefined
  })

  it('stop() emits a clearing notification for every outstanding alarm', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        mmsi: '222',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: iso()
          },
          courseOverGroundTrue: { value: Math.PI, timestamp: iso() },
          speedOverGround: { value: 5, timestamp: iso() }
        }
      }
    }
    const app = cpaApp({ vessels, handled })
    const plugin = cpaPlugin({
      notificationZones: [
        { range: 1852, timeLimit: 600, level: 'alert', active: true }
      ]
    })
    const d = calcFactory(app, plugin)
    d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    handled.length = 0
    d.stop()
    handled
      .some(
        (x: any) =>
          x.updates[0].values[0].path.startsWith(
            'notifications.navigation.closestApproach.'
          ) && x.updates[0].values[0].value.state === 'normal'
      )
      .should.equal(true)
  })
})

describe('cpa_tcpa — remaining branches', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calcFactory: any = require('../src/calcs/cpa_tcpa')

  function makeVessels(withTimestamp = true) {
    return {
      other: {
        mmsi: '555',
        navigation: {
          position: withTimestamp
            ? {
                value: { latitude: 0.001, longitude: 0 },
                timestamp: new Date().toISOString()
              }
            : { value: { latitude: 0.001, longitude: 0 } },
          courseOverGroundTrue: {
            value: Math.PI,
            timestamp: new Date().toISOString()
          },
          speedOverGround: {
            value: 5,
            timestamp: new Date().toISOString()
          },
          distanceToSelf: { value: 10 }
        }
      }
    }
  }

  it('falls back to Date.now when a vessel has no position timestamp', () => {
    const vessels = makeVessels(false)
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: () => {},
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const d = calcFactory(
      app,
      makePlugin({
        traffic: {
          range: 1852,
          distanceToSelf: true,
          timelimit: 30,
          sendNotifications: true,
          notificationZones: []
        }
      })
    )
    // secondsSinceVesselUpdate returns ~Date.now()/1000, which is a huge
    // number that exceeds timelimit and triggers the stale branch.
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const nullCpa = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(nullCpa).to.exist
    expect(nullCpa.updates[0].values[0].value).to.equal(null)
  })

  it('uses app.getSelfPath("navigation.datetime.value") for the clock when provided', () => {
    const vessels = makeVessels()
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: () => {},
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: (p: string) =>
        p === 'navigation.datetime.value' ? new Date().toISOString() : undefined
    }
    const d = calcFactory(
      app,
      makePlugin({
        traffic: {
          range: 1852,
          distanceToSelf: false,
          timelimit: 30,
          sendNotifications: true,
          notificationZones: []
        }
      })
    )
    expect(() =>
      d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    ).to.not.throw()
  })

  it('does not push a null CPA delta when course/speed are already null and stale', () => {
    const vessels = {
      other: {
        mmsi: '777',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: new Date().toISOString()
          },
          courseOverGroundTrue: {
            value: null,
            timestamp: new Date(Date.now() - 120000).toISOString()
          },
          speedOverGround: {
            value: null,
            timestamp: new Date(Date.now() - 120000).toISOString()
          }
        }
      }
    }
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: () => {},
      getPath: (p: string): any => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const d = calcFactory(app, makePlugin())
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 0)
    const cpaDelta = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    expect(cpaDelta).to.be.undefined
  })

  it('escalates to the highest zone level when several zones match', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        mmsi: '333',
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: new Date().toISOString()
          },
          courseOverGroundTrue: {
            value: Math.PI,
            timestamp: new Date().toISOString()
          },
          speedOverGround: { value: 5, timestamp: new Date().toISOString() }
        }
      }
    }
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const plugin = makePlugin({
      traffic: {
        range: 1852,
        distanceToSelf: false,
        timelimit: 30,
        sendNotifications: true,
        notificationZones: [
          // Order matters. First zone escalates the running max,
          // second zone's lower index keeps the running max (covers the
          // `: notificationLevelIndex` branch of the ternary).
          { range: 1852, timeLimit: 600, level: 'warn', active: true },
          { range: 1852, timeLimit: 600, level: 'alert', active: true },
          // Inactive zone: covers the filter drop.
          { range: 1852, timeLimit: 600, level: 'emergency', active: false }
        ]
      }
    })
    const d = calcFactory(app, plugin)
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const alarmDelta = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    expect(alarmDelta).to.exist
    alarmDelta.updates[0].values[0].value.state.should.equal('warn')
  })

  it('falls back to "(unknown)" when a vessel has neither name nor mmsi', () => {
    const handled: any[] = []
    const vessels = {
      other: {
        // no name, no mmsi
        navigation: {
          position: {
            value: { latitude: 0.001, longitude: 0 },
            timestamp: new Date().toISOString()
          },
          courseOverGroundTrue: {
            value: Math.PI,
            timestamp: new Date().toISOString()
          },
          speedOverGround: { value: 5, timestamp: new Date().toISOString() }
        }
      }
    }
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const plugin = makePlugin({
      traffic: {
        range: 1852,
        distanceToSelf: false,
        timelimit: 30,
        sendNotifications: true,
        notificationZones: [
          { range: 1852, timeLimit: 600, level: 'alert', active: true }
        ]
      }
    })
    const d = calcFactory(app, plugin)
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const alarm = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    alarm.updates[0].values[0].value.message.should.include('(unknown)')
  })

  it('clears alarms for vessels that disappeared between calls', () => {
    const handled: any[] = []
    let vessels: any = makeVessels()
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    const plugin = makePlugin({
      traffic: {
        range: 1852,
        distanceToSelf: false,
        timelimit: 30,
        sendNotifications: true,
        notificationZones: [
          { range: 1852, timeLimit: 600, level: 'alert', active: true }
        ]
      }
    })
    const d = calcFactory(app, plugin)
    d.calculator({ latitude: 0, longitude: 0 }, 0, 5) // triggers alarm
    vessels = {} // vessel disappears entirely
    const out = d.calculator({ latitude: 0, longitude: 0 }, 0, 5)
    const clearDelta = out.find((x: any) =>
      x.updates[0].values[0].path.startsWith(
        'notifications.navigation.closestApproach.'
      )
    )
    expect(clearDelta).to.exist
    clearDelta.updates[0].values[0].value.state.should.equal('normal')
  })
})

describe('cpa_tcpa — target position age', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calcFactory: any = require('../src/calcs/cpa_tcpa')

  // Metres per degree on the sphere geolocation-utils uses. Near the
  // equator this turns metres north/east into degrees closely enough.
  const M_PER_DEG = (6378137 * Math.PI) / 180
  const T0 = Date.parse('2026-11-20T12:00:00Z')
  const WEST = (3 * Math.PI) / 2

  function at(ms: number): string {
    return new Date(ms).toISOString()
  }

  // A target crossing westward at 5 m/s, reported at `reportedMs` while
  // `eastM` east and 1000 m north of the origin.
  function target(eastM: number, reportedMs: number): any {
    return {
      other: {
        navigation: {
          position: {
            value: { latitude: 1000 / M_PER_DEG, longitude: eastM / M_PER_DEG },
            timestamp: at(reportedMs)
          },
          courseOverGroundTrue: { value: WEST, timestamp: at(reportedMs) },
          speedOverGround: { value: 5, timestamp: at(reportedMs) }
        }
      }
    }
  }

  function setup(
    vessels: any,
    selfPaths: Record<string, string | undefined>,
    timelimit = 600
  ): any {
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: () => {},
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: (p: string) => selfPaths[p]
    }
    return calcFactory(
      app,
      makePlugin({
        traffic: {
          range: -1,
          distanceToSelf: false,
          timelimit,
          sendNotifications: false,
          notificationZones: []
        }
      })
    )
  }

  function ownAt(ms: number): Record<string, string> {
    return {
      'navigation.datetime.value': at(ms),
      'navigation.position.timestamp': at(ms)
    }
  }

  // Own ship heading north at 5 m/s, `northM` north of the origin.
  function closestApproach(calc: any, northM = 0): any {
    const out = calc.calculator(
      { latitude: northM / M_PER_DEG, longitude: 0 },
      0,
      5
    )
    const delta = out.find(
      (x: any) => x.updates[0].values[0].path === 'navigation.closestApproach'
    )
    return delta.updates[0].values[0].value
  }

  it('carries an old target report on to own ship time before computing CPA', () => {
    // Reported 40 s ago 200 m east: by now it is 0 m east. Taken as it was
    // reported, it would give CPA 566 m in 120 s.
    const old = closestApproach(setup(target(200, T0 - 40_000), ownAt(T0)))
    const fresh = closestApproach(setup(target(0, T0), ownAt(T0)))
    old.distance.should.be.closeTo(707.1, 1)
    old.timeTo.should.be.closeTo(100, 0.5)
    old.distance.should.be.closeTo(fresh.distance, 0.5)
    old.timeTo.should.be.closeTo(fresh.timeTo, 0.1)
  })

  it('keeps CPA steady and counts TCPA down while the target report ages', () => {
    const vessels = target(200, T0)
    const selfPaths: Record<string, string> = ownAt(T0)
    const calc = setup(vessels, selfPaths)
    const first = closestApproach(calc, 0)
    first.distance.should.be.closeTo(565.7, 1)
    first.timeTo.should.be.closeTo(120, 0.5)
    for (let s = 10; s <= 50; s += 10) {
      Object.assign(selfPaths, ownAt(T0 + s * 1000))
      const later = closestApproach(calc, 5 * s)
      later.distance.should.be.closeTo(first.distance, 1)
      later.timeTo.should.be.closeTo(first.timeTo - s, 0.5)
    }
  })

  it('carries a target on for at most 60 s', () => {
    // Reported 5 min ago 500 m east: carried 60 s, it is 200 m east.
    const old = closestApproach(setup(target(500, T0 - 300_000), ownAt(T0)))
    const carried60 = closestApproach(setup(target(200, T0), ownAt(T0)))
    old.distance.should.be.closeTo(carried60.distance, 0.5)
    old.timeTo.should.be.closeTo(carried60.timeTo, 0.1)
  })

  it('falls back to the plugin clock when own position has no timestamp', () => {
    const old = closestApproach(
      setup(target(200, T0 - 40_000), {
        'navigation.datetime.value': at(T0)
      })
    )
    old.distance.should.be.closeTo(707.1, 1)
    old.timeTo.should.be.closeTo(100, 0.5)
  })

  it('does not move a target reported after own ship position time', () => {
    const ahead = closestApproach(setup(target(200, T0 + 2000), ownAt(T0)))
    ahead.distance.should.be.closeTo(565.7, 1)
    ahead.timeTo.should.be.closeTo(120, 0.5)
  })

  it('does not move a target whose position timestamp does not parse', () => {
    const vessels = target(200, T0)
    vessels.other.navigation.position.timestamp = 'not a time'
    const unknown = closestApproach(setup(vessels, ownAt(T0)))
    unknown.distance.should.be.closeTo(565.7, 1)
    unknown.timeTo.should.be.closeTo(120, 0.5)
  })
})

describe('cpa_tcpa — own course or speed missing', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calcFactory: any = require('../src/calcs/cpa_tcpa')

  const M_PER_DEG = (6378137 * Math.PI) / 180
  const SOUTH = Math.PI

  // A vessel 1112 m north and 100 m east of the origin, heading south at
  // 5 m/s: it passes 100 m from a boat stopped at the origin in 222.4 s.
  function southbound(): any {
    const now = new Date().toISOString()
    return {
      other: {
        mmsi: '230000001',
        navigation: {
          position: {
            value: { latitude: 1112 / M_PER_DEG, longitude: 100 / M_PER_DEG },
            timestamp: now
          },
          courseOverGroundTrue: { value: SOUTH, timestamp: now },
          speedOverGround: { value: 5, timestamp: now }
        }
      }
    }
  }

  function setup(vessels: any, handled: any[] = []): any {
    const app = {
      debug: () => {},
      error: () => {},
      selfId: 'self',
      handleMessage: (_: unknown, delta: unknown) => handled.push(delta),
      getPath: (p: string) => getPath({ vessels }, p),
      getSelfPath: () => undefined
    }
    return calcFactory(
      app,
      makePlugin({
        traffic: {
          range: -1,
          distanceToSelf: true,
          timelimit: 30,
          sendNotifications: true,
          notificationZones: [
            { range: 1852, timeLimit: 600, level: 'alert', active: true }
          ]
        }
      })
    )
  }

  function valuesAt(deltas: any[], path: string): any[] {
    return deltas
      .flatMap((d: any) => d.updates.flatMap((u: any) => u.values))
      .filter((v: any) => v.path === path)
  }

  function alarms(deltas: any[]): any[] {
    return valuesAt(deltas, 'notifications.navigation.closestApproach.other')
  }

  const origin = { latitude: 0, longitude: 0 }

  it('seeds own course and speed with null so it runs on position alone', () => {
    const calc = setup({})
    calc.defaults.should.deep.equal([undefined, null, null])
  })

  it('computes CPA for a stopped boat with no course', () => {
    const out = setup(southbound()).calculator(origin, null, 0)
    const cpa = valuesAt(out, 'navigation.closestApproach')[0].value
    cpa.distance.should.be.closeTo(100, 1)
    cpa.timeTo.should.be.closeTo(222.4, 0.5)
    alarms(out)[0].value.state.should.equal('alert')
  })

  it('gives the same CPA at speed 0 whatever the own course', () => {
    const results = [null, 0, 2].map(
      (cog) =>
        valuesAt(
          setup(southbound()).calculator(origin, cog, 0),
          'navigation.closestApproach'
        )[0].value
    )
    // Each setup dead-reckons the target from its own clock, so compare with a
    // tolerance instead of exact equality.
    for (const r of results.slice(1)) {
      r.distance.should.be.closeTo(results[0].distance, 0.01)
      r.timeTo.should.be.closeTo(results[0].timeTo, 0.01)
    }
  })

  it('sends distanceToSelf but no CPA when own speed is missing', () => {
    const handled: any[] = []
    const out = setup(southbound(), handled).calculator(origin, null, null)
    valuesAt(handled, 'navigation.distanceToSelf')[0].value.should.be.closeTo(
      1116,
      2
    )
    out.should.deep.equal([])
  })

  it('sends distanceToSelf but no CPA when moving with no course', () => {
    const handled: any[] = []
    const out = setup(southbound(), handled).calculator(origin, null, 3)
    valuesAt(handled, 'navigation.distanceToSelf').should.have.length(1)
    out.should.deep.equal([])
  })

  it('clears an earlier CPA and its alarm when own course is lost', () => {
    const vessels = southbound()
    const calc = setup(vessels)
    const first = calc.calculator(origin, 0, 3)
    alarms(first)[0].value.state.should.equal('alert')
    // The server now holds the CPA that was sent.
    vessels.other.navigation.closestApproach = {
      value: valuesAt(first, 'navigation.closestApproach')[0].value
    }
    const out = calc.calculator(origin, null, 3)
    expect(valuesAt(out, 'navigation.closestApproach')[0].value).to.equal(null)
    alarms(out)[0].value.state.should.equal('normal')
  })

  function cpaOf(out: any[]): any {
    return valuesAt(out, 'navigation.closestApproach')[0]?.value
  }

  // A GNSS without a course solution at anchor reports speed noise rather
  // than a clean 0; below the threshold own ship is taken as stopped.
  for (const speed of [0.03, 0.0999]) {
    it(`takes own ship as stopped at ${speed} m/s with no course`, () => {
      // Own speed taken at face value, heading north, would bring TCPA
      // in by about 4 s.
      const out = setup(southbound()).calculator(origin, null, speed)
      cpaOf(out).distance.should.be.closeTo(100, 1)
      cpaOf(out).timeTo.should.be.closeTo(222.4, 0.5)
      alarms(out)[0].value.state.should.equal('alert')
    })
  }

  for (const speed of [0.1, 0.5]) {
    it(`skips CPA at ${speed} m/s with no course`, () => {
      setup(southbound()).calculator(origin, null, speed).should.deep.equal([])
    })
  }

  it('keeps CPA and alarm steady while speed noise alternates 0 and 0.03 m/s with no course', () => {
    const vessels = southbound()
    const calc = setup(vessels)
    for (const speed of [0, 0.03, 0, 0.03]) {
      const out = calc.calculator(origin, null, speed)
      cpaOf(out).distance.should.be.closeTo(100, 1)
      alarms(out)[0].value.state.should.equal('alert')
    }
  })

  it('treats NaN own speed as unknown', () => {
    setup(southbound()).calculator(origin, 0, NaN).should.deep.equal([])
  })

  it('treats NaN own course as unknown when moving', () => {
    setup(southbound()).calculator(origin, NaN, 3).should.deep.equal([])
  })

  it('computes CPA for a stopped boat whose course is NaN', () => {
    cpaOf(
      setup(southbound()).calculator(origin, NaN, 0)
    ).distance.should.be.closeTo(100, 1)
  })

  it('leaves a CPA it did not send alone when own motion is unknown', () => {
    // After a plugin restart position arrives before course and speed, so
    // the first run has no own motion; the CPA in the tree is from the
    // previous run and must not be blanked.
    const vessels = southbound()
    vessels.other.navigation.closestApproach = {
      value: { distance: 100, timeTo: 222 }
    }
    setup(vessels).calculator(origin, null, null).should.deep.equal([])
  })

  it('does not clear the CPA twice after stale target data cleared it', () => {
    const vessels = southbound()
    const calc = setup(vessels)
    calc.calculator(origin, 0, 3)
    vessels.other.navigation.speedOverGround.timestamp = new Date(
      Date.now() - 60000
    ).toISOString()
    expect(cpaOf(calc.calculator(origin, 0, 3))).to.equal(null)
    expect(cpaOf(calc.calculator(origin, null, 3))).to.equal(undefined)
  })

  it('forgets a sent CPA once the target leaves the vessel list', () => {
    const vessels = southbound()
    const calc = setup(vessels)
    calc.calculator(origin, 0, 3)
    const other = vessels.other
    delete vessels.other
    calc.calculator(origin, 0, 3)
    vessels.other = other
    expect(cpaOf(calc.calculator(origin, null, 3))).to.equal(undefined)
  })
})
