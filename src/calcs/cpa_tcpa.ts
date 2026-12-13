import * as geolib from 'geolib'
import * as geoutils from 'geolocation-utils'
import type {
  Calculation,
  CalculationFactory,
  SignalKDelta,
  SignalKValue
} from '../types'

const notificationLevels = ['normal', 'alert', 'warn', 'alarm', 'emergency']

// 1deg of latitude is ~111319 m everywhere; 1deg of longitude is that times
// cos(lat). max(dLatDeg*M, dLonDeg*M*cos(lat)) is a strict lower bound on
// the great-circle distance, so a vessel whose coarse delta exceeds the
// configured range cannot possibly be within range.
const METERS_PER_DEG = 111319

// Minimum change (m) that triggers a new distanceToSelf emission. Smaller
// wobble on the GPS fix no longer causes a per-tick duplicate delta for
// every visible AIS target.
const DISTANCE_TO_SELF_EPSILON = 1

// Default cleanup window (seconds) after which an AIS vessel's
// distanceToSelf is dropped. 1h survives normal Class A/B reporting gaps
// for anchored/moored vessels while still pruning truly-disappeared ones.
const DEFAULT_DISTANCE_TO_SELF_TIMELIMIT_SEC = 3600

// An AIS report can be seconds or minutes older than own ship's position, so
// a target is carried on at its course and speed to own ship's position time
// before CPA/TCPA is computed. It is carried for no longer than this (s), one
// missed Class B report, since it may have turned since. Same rule as the
// Collision Alerts plugin.
const MAX_DEAD_RECKONING_SEC = 60

// Own speed (m/s, ~0.2 kn) below which own ship counts as stationary when its
// course over ground is unknown. A GNSS without a course solution still
// reports speed noise (0, 0.03, 0.05 m/s ...) while anchored; with only
// `speed === 0` counting as stopped, CPA would flip between a value and null
// and the alarm between alert and normal on every tick. Assuming a stationary
// own ship ignores its real motion over TCPA: at 0.05 m/s that is about
// +/-11 m on a 100 m CPA, at 0.5 m/s about +/-100 m, so keep this small.
const STATIONARY_SPEED_MS = 0.1

interface VesselLike {
  location: { lon: number; lat: number }
  speed: number
  heading: number
}

interface CpaResult {
  time: number
  distance: number
}

const factory: CalculationFactory = function (app, plugin): Calculation {
  // Per-instance state — not module scope — so the plugin can be stopped
  // and restarted cleanly (and so tests that share `require` don't leak
  // alarm/distance caches between suites).
  const alarmSent: Record<string, boolean> = {}
  // Last distanceToSelf value emitted per vessel, keyed by vessel id. Reset
  // to `undefined` when we emit a null delta (stale branch) so a subsequent
  // re-appearance is treated as a fresh emission.
  const lastDistanceToSelf: Record<string, number | undefined> = {}
  // Vessels this instance has sent a non-null closestApproach for. Only those
  // are cleared when own motion becomes unknown; a CPA already in the tree
  // from before a restart is left alone, since at startup position usually
  // arrives before course and speed.
  const cpaSent = new Set<string>()

  // Parses a SignalK timestamp (ISO string on the node, or undefined) and
  // returns true when older than `timelimitSec`. Missing/unparseable
  // timestamps are treated as stale so misconfigured feeders don't produce
  // phantom "fresh" data.
  function isStale(
    currentMs: number,
    timestampRaw: string | undefined,
    timelimitSec: number
  ): boolean {
    if (!timestampRaw) return true
    const t = new Date(timestampRaw).getTime()
    if (!Number.isFinite(t)) return false // non-parsing node (object) -> not stale
    return Math.floor((currentMs - t) / 1000) > timelimitSec
  }

  // Resolve the per-tick reference clock once, using the self vessel's
  // reported navigation.datetime when present (lets the plugin stay honest
  // when the host clock drifts vs. GPS time) and falling back to Date.now().
  function currentTimeMs(): number {
    const s = app.getSelfPath('navigation.datetime.value') as string | undefined
    return s ? new Date(s).getTime() : Date.now()
  }

  // The time own ship's position was observed, which the target is carried
  // on to. Falls back to the plugin clock when the position has no usable
  // timestamp.
  function selfPositionTimeMs(currentMs: number): number {
    const s = app.getSelfPath('navigation.position.timestamp') as
      string | undefined
    const t = s ? new Date(s).getTime() : NaN
    return Number.isFinite(t) ? t : currentMs
  }

  // Seconds a target reported at `timestampRaw` is carried on to
  // `referenceMs`: 0 for a report without a usable time or from after it.
  function reportAgeSec(
    referenceMs: number,
    timestampRaw: string | undefined
  ): number {
    const t = timestampRaw ? new Date(timestampRaw).getTime() : NaN
    if (!Number.isFinite(t)) return 0
    const age = Math.min((referenceMs - t) / 1000, MAX_DEAD_RECKONING_SEC)
    return age > 0 ? age : 0
  }

  return {
    group: 'traffic',
    optionKey: 'CPA',
    title:
      'DEPRECATED (turn this off and install the Collision Alerts plugin from the App Store) Calculates closest point of approach distance and time. (based on navigation.position for vessels)',
    retiredNote:
      'CPA/TCPA collision alarms are now provided by the Collision Alerts plugin: install it from the App Store.',
    derivedFrom: [
      'navigation.position',
      'navigation.courseOverGroundTrue',
      'navigation.speedOverGround'
    ],
    // Own course and speed start as null so the calc runs as soon as there
    // is a position. The combined stream otherwise waits for all three, and
    // a GNSS with no course solution (often at anchor) never sends COG.
    defaults: [undefined, null, null],
    properties: {
      distanceToSelf: {
        type: 'boolean',
        title:
          'Calculate distance to self for all vessels within RANGE and TIME limit',
        default: true
      },
      range: {
        type: 'number',
        title:
          'Calculate for all vessels within this range (m), negative to disable filter',
        default: -1
      },
      timelimit: {
        type: 'number',
        title:
          'Discard other vessel data if older than this (in seconds), negative to disable filter',
        default: 1800
      },
      distanceToSelfTimelimit: {
        type: 'number',
        title:
          'Discard distanceToSelf if vessel position is older than this (in seconds), negative to disable filter. Lets anchored/moored vessels keep a distance even when their AIS reports are minutes apart.',
        default: DEFAULT_DISTANCE_TO_SELF_TIMELIMIT_SEC
      },
      sendNotifications: {
        type: 'boolean',
        title:
          'Global send dangerous targets notifications. You must also enable "Calculates closest point of approach distance and time..."',
        default: true
      },
      notificationZones: {
        type: 'array',
        title:
          'Dangerous targets notification zone (CPA limit / TCPA limit => Notification level)',
        items: {
          type: 'object',
          required: ['range', 'timeLimit', 'level'],
          properties: {
            range: {
              type: 'number',
              title: 'Dangerous targets notification CPA limit (m)',
              description: ' ',
              default: 1852
            },
            timeLimit: {
              type: 'number',
              title: 'Dangerous targets notification TCPA limit (s)',
              description: ' ',
              default: 600
            },
            level: {
              type: 'string',
              title: 'Notification level of notification for this zone',
              enum: notificationLevels,
              default: 'alert'
            },
            active: {
              type: 'boolean',
              title:
                'Send notification for this zone. You must also enable "Global send dangerous targets notifications..."',
              default: true
            }
          }
        }
      }
    },
    debounceDelay: 5 * 1000,
    stop: function () {
      Object.keys(alarmSent).forEach(function (vessel) {
        app.handleMessage(plugin.id, {
          context: 'vessels.' + app.selfId,
          updates: [
            {
              values: [
                {
                  path: 'notifications.navigation.closestApproach.' + vessel,
                  value: {
                    state: 'normal',
                    timestamp: new Date().toISOString()
                  }
                }
              ]
            }
          ]
        })
      })
      app.debug('stopped')
    },
    calculator: function (
      selfPosition: { latitude: number; longitude: number },
      selfCourse: number | null,
      selfSpeed: number | null
    ) {
      const traffic = (plugin.properties?.traffic ?? {}) as {
        range: number
        timelimit: number
        distanceToSelf?: boolean
        distanceToSelfTimelimit?: number
        sendNotifications?: boolean
        notificationZones: Array<{
          range: number
          timeLimit: number
          level: string
          active?: boolean
        }>
      }
      const range = traffic.range
      const rangeActive = range >= 0
      const timelimit = traffic.timelimit
      const distanceToSelfEnabled = traffic.distanceToSelf
      // distanceToSelfTimelimit decouples "vessel disappeared" cleanup from
      // the (much shorter) CPA freshness window. An anchored or moored
      // vessel may only emit an AIS position every few minutes, well past
      // `timelimit`, but we still want to show its distance until the boat
      // genuinely drops off the network. Negative disables the time-based
      // cleanup; the post-loop sweep below still prunes vessels that drop
      // out of the vessel list, which keeps `lastDistanceToSelf` bounded.
      const distanceToSelfTimelimit =
        traffic.distanceToSelfTimelimit ??
        DEFAULT_DISTANCE_TO_SELF_TIMELIMIT_SEC
      const distanceToSelfStaleActive = distanceToSelfTimelimit >= 0
      const sendNotifications =
        traffic.sendNotifications === undefined || traffic.sendNotifications
      const notificationZones = traffic.notificationZones
      const selfId = app.selfId
      const selfLat = selfPosition.latitude
      const selfLon = selfPosition.longitude
      const cosSelfLat = Math.cos((selfLat * Math.PI) / 180)
      // When own ship is (nearly) stationary its course has (almost) no
      // effect on CPA, so a missing course is fine and own ship is taken as
      // stopped. Otherwise CPA needs both; without them only distanceToSelf
      // is sent. NaN counts as unknown.
      const selfCourseKnown = Number.isFinite(selfCourse)
      const selfMotionKnown =
        Number.isFinite(selfSpeed) &&
        (selfCourseKnown || selfSpeed! < STATIONARY_SPEED_MS)
      const selfVessel: VesselLike = {
        location: { lon: selfLon, lat: selfLat },
        speed: selfCourseKnown ? selfSpeed! : 0, // meters/second
        heading: selfCourseKnown ? geoutils.radToDeg(selfCourse!) : 0 // degrees
      }
      const vesselList = app.getPath('vessels') as
        Record<string, unknown> | undefined
      const deltas: SignalKDelta[] = []
      const currentlyActiveNotifications: Record<string, boolean> = {}
      const currentMs = currentTimeMs()
      const selfPositionMs = selfPositionTimeMs(currentMs)

      // Scratch object mutated per vessel — `geoutils.cpa` treats its inputs
      // as read-only, so reusing one allocation across the loop saves a
      // per-vessel `{ location: {}, ... }` allocation on every tick.
      const otherVessel: VesselLike = {
        location: { lon: 0, lat: 0 },
        speed: 0,
        heading: 0
      }

      for (const vessel in vesselList) {
        let cpa: number | null | undefined
        let tcpa: number | null | undefined
        if (vessel == selfId) {
          continue
        }

        const vesselData = vesselList[vessel] as
          | {
              navigation?: Record<string, unknown>
              mmsi?: string
              name?: string
            }
          | undefined
        if (!vesselData) {
          continue
        }
        const nav = vesselData.navigation as
          | {
              position?: {
                value?: { latitude: number; longitude: number }
                timestamp?: string
              }
              courseOverGroundTrue?: { value?: number; timestamp?: string }
              speedOverGround?: { value?: number; timestamp?: string }
              distanceToSelf?: { value?: number | null }
            }
          | undefined
        if (!nav) {
          continue
        }
        const posNode = nav.position
        const posTimestamp = posNode && posNode.timestamp

        // Two-tier staleness on position:
        //   1) `distanceToSelfTimelimit` (long, default 1h) is the
        //      "vessel disappeared" gate — if the position is older than
        //      that, drop both distanceToSelf and CPA.
        //   2) `timelimit` (short, default 30s) is the CPA freshness gate
        //      — if the position is older than that but still within the
        //      long window, we keep emitting distanceToSelf (so anchored/
        //      moored vessels stay visible) and null out CPA.
        if (
          distanceToSelfStaleActive &&
          isStale(currentMs, posTimestamp, distanceToSelfTimelimit)
        ) {
          app.debug('old position of vessel, not calculating')
          const currentDistanceToSelf =
            nav.distanceToSelf && nav.distanceToSelf.value
          if (currentDistanceToSelf !== null) {
            deltas.push({
              context: 'vessels.' + vessel,
              updates: [
                {
                  values: [
                    CPA_TCPA(null, null),
                    {
                      path: 'navigation.distanceToSelf',
                      value: null
                    }
                  ]
                }
              ]
            })
            delete lastDistanceToSelf[vessel]
            cpaSent.delete(vessel)
          }
          continue
        } // old data from vessel, not calculating

        const positionStaleForCpa = isStale(currentMs, posTimestamp, timelimit)

        const vesselPos = posNode && posNode.value
        if (typeof vesselPos !== 'undefined') {
          // Cheap lower-bound filter: when a positive range is configured,
          // skip vessels whose coarse lat/lon delta already exceeds it.
          // Avoids the geolib haversine call (and the distanceToSelf emit)
          // for clearly-out-of-range AIS targets on busy feeds. range<0
          // disables the range filter entirely so we keep the old full-fat
          // path for that opt-in.
          if (rangeActive) {
            const dLatMeters =
              Math.abs(vesselPos.latitude - selfLat) * METERS_PER_DEG
            if (dLatMeters > range) continue
            // Longitude wraps at ±180 — take the shorter of the two arcs so
            // a vessel at -179.9 vs self at 179.9 is treated as ~0.2deg apart
            // (the actual great-circle distance) instead of ~359.8deg.
            let dLonDeg = Math.abs(vesselPos.longitude - selfLon)
            if (dLonDeg > 180) dLonDeg = 360 - dLonDeg
            const dLonMeters = dLonDeg * METERS_PER_DEG * cosSelfLat
            if (dLonMeters > range) continue
          }

          const distance = geolib.getDistance(
            {
              latitude: selfLat,
              longitude: selfLon
            },
            { latitude: vesselPos.latitude, longitude: vesselPos.longitude }
          )

          if (distanceToSelfEnabled) {
            const previous = lastDistanceToSelf[vessel]
            if (
              previous === undefined ||
              Math.abs(distance - previous) >= DISTANCE_TO_SELF_EPSILON
            ) {
              app.debug('distance of ' + vessel + ' to self: ' + distance)
              app.handleMessage(plugin.id, {
                context: 'vessels.' + vessel,
                updates: [
                  {
                    values: [
                      {
                        path: 'navigation.distanceToSelf',
                        value: distance
                      }
                    ]
                  }
                ]
              })
              lastDistanceToSelf[vessel] = distance
            }
          }

          if (distance >= range && rangeActive) {
            app.debug('distance outside range, dont calculate')
            continue
          } // if distance outside range, don't calculate

          if (!selfMotionKnown) {
            app.debug('own course or speed unknown, not calculating CPA')
            if (cpaSent.delete(vessel)) {
              deltas.push({
                context: 'vessels.' + vessel,
                updates: [
                  {
                    values: [CPA_TCPA(null, null)]
                  }
                ]
              })
            }
            continue
          }

          if (
            positionStaleForCpa ||
            isStale(
              currentMs,
              nav.courseOverGroundTrue?.timestamp,
              timelimit
            ) ||
            isStale(currentMs, nav.speedOverGround?.timestamp, timelimit)
          ) {
            app.debug('old course data from vessel, not calculating CPA')
            const vCourseVal = app.getPath(
              'vessels.' + vessel + '.navigation.courseOverGroundTrue.value'
            )
            const vSpeedVal = app.getPath(
              'vessels.' + vessel + '.navigation.speedOverGround.value'
            )
            if (vCourseVal !== null || vSpeedVal !== null) {
              deltas.push({
                context: 'vessels.' + vessel,
                updates: [
                  {
                    values: [CPA_TCPA(null, null)]
                  }
                ]
              })
            }
            cpaSent.delete(vessel)
            continue
          }
          const vesselCourse =
            nav.courseOverGroundTrue && nav.courseOverGroundTrue.value
          const vesselSpeed = nav.speedOverGround && nav.speedOverGround.value
          if (vesselCourse !== undefined && vesselSpeed !== undefined) {
            otherVessel.location.lon = vesselPos.longitude
            otherVessel.location.lat = vesselPos.latitude
            otherVessel.speed = vesselSpeed // meters/second
            otherVessel.heading = geoutils.radToDeg(vesselCourse) // degrees

            const carriedSec = reportAgeSec(selfPositionMs, posTimestamp)
            if (carriedSec > 0 && vesselSpeed > 0) {
              const now = geoutils.moveTo(otherVessel.location, {
                distance: vesselSpeed * carriedSec,
                heading: otherVessel.heading
              })
              otherVessel.location.lon = now.lon
              otherVessel.location.lat = now.lat
            }

            const obj = geoutils.cpa(selfVessel, otherVessel) as CpaResult
            tcpa = obj.time
            cpa = obj.distance

            if (sendNotifications) {
              let alarmDelta: SignalKDelta | undefined
              let notificationLevelIndex = 0
              if (cpa != null && tcpa != null && tcpa > 0) {
                for (let zi = 0; zi < notificationZones.length; zi++) {
                  const zone = notificationZones[zi]!
                  if (zone.active !== true) continue
                  if (cpa <= zone.range && tcpa <= zone.timeLimit) {
                    const zoneLevel = notificationLevels.indexOf(zone.level)
                    if (zoneLevel > notificationLevelIndex) {
                      notificationLevelIndex = zoneLevel
                    }
                  }
                }
              }
              if (notificationLevelIndex > 0) {
                const mmsi = vesselData.mmsi
                app.debug('sending CPA alarm for ' + vessel)
                let vesselName = vesselData.name
                if (!vesselName) {
                  vesselName = mmsi || '(unknown)'
                }
                const cpaPositions = getCpaPositions(
                  selfVessel,
                  otherVessel,
                  tcpa!
                )
                alarmDelta = {
                  context: 'vessels.' + selfId,
                  updates: [
                    {
                      values: [
                        {
                          path:
                            'notifications.navigation.closestApproach.' +
                            vessel,
                          value: {
                            state: notificationLevels[notificationLevelIndex],
                            method: ['visual', 'sound'],
                            message: `Crossing vessel ${vesselName} ${cpa!.toFixed(
                              2
                            )} m away in ${(tcpa! / 60).toFixed(2)}  minutes`,
                            other: `vessels.${vessel}`,
                            cpaPositions,
                            timestamp: new Date().toISOString()
                          }
                        }
                      ]
                    }
                  ]
                }

                alarmSent[vessel] = true
                currentlyActiveNotifications[vessel] = true
              } else {
                if (alarmSent[vessel]) {
                  app.debug(`Clearing alarm for ${vessel}`)
                  alarmDelta = normalAlarmDelta(selfId, vessel)
                  delete alarmSent[vessel]
                }
              }
              if (alarmDelta) {
                deltas.push(alarmDelta) // send notification
              }
            }
          }
          app.debug(vessel + ' TCPA: ' + tcpa + ' CPA: ' + cpa)

          if (cpa != null) {
            cpaSent.add(vessel)
          } else {
            cpaSent.delete(vessel)
          }

          deltas.push({
            context: 'vessels.' + vessel,
            updates: [
              {
                values: [CPA_TCPA(cpa ?? null, tcpa ?? null)]
              }
            ]
          })
        }
      }

      Object.keys(alarmSent)
        .filter((vessel) => !currentlyActiveNotifications[vessel])
        .forEach((vessel) => {
          app.debug(`Clearing alarm for ${vessel}`)
          deltas.push(normalAlarmDelta(selfId, vessel))
          delete alarmSent[vessel]
        })

      // Drop dedupe-cache entries for vessels that have dropped out of
      // the vessel tree entirely. The time-based stale gate above also
      // does this when it fires, but it's gated by
      // `distanceToSelfStaleActive`; this sweep keeps the cache bounded
      // even when the operator sets `distanceToSelfTimelimit < 0` and on
      // busy AIS feeds where transient targets accumulate over time.
      if (vesselList) {
        for (const vessel of Object.keys(lastDistanceToSelf)) {
          if (!(vessel in vesselList)) {
            delete lastDistanceToSelf[vessel]
          }
        }
        for (const vessel of cpaSent) {
          if (!(vessel in vesselList)) {
            cpaSent.delete(vessel)
          }
        }
      }

      return deltas
    }
  }
}

function CPA_TCPA(cpa: number | null, tcpa: number | null): SignalKValue {
  return {
    path: 'navigation.closestApproach',
    value:
      cpa != null
        ? {
            distance: cpa,
            timeTo: tcpa
          }
        : null,
    timestamp: new Date().toISOString()
  }
}

function normalAlarmDelta(selfId: string, vessel: string): SignalKDelta {
  return {
    context: 'vessels.' + selfId,
    updates: [
      {
        values: [
          {
            path: 'notifications.navigation.closestApproach.' + vessel,
            value: {
              state: 'normal',
              timestamp: new Date().toISOString(),
              other: `vessels.${vessel}`
            }
          }
        ]
      }
    ]
  }
}

function getCpaPositions(
  selfVessel: VesselLike,
  otherVessel: VesselLike,
  seconds: number
): { self: unknown; other: unknown } {
  return {
    self: geoutils.moveTo(selfVessel.location, {
      distance: selfVessel.speed * seconds,
      heading: selfVessel.heading
    }),
    other: geoutils.moveTo(otherVessel.location, {
      distance: otherVessel.speed * seconds,
      heading: otherVessel.heading
    })
  }
}

module.exports = factory
