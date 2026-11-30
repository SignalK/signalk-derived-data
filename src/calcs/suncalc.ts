import { sunIsUp } from '@openwaters/almanac'
import { astronomyInput, sunTimes } from '../astronomy'
import { Calculation, Position } from '../types'

const factory = function (app: any, _plugin: any): Calculation {
  // environment.mode is also switched by hand (App Dock's day/night button).
  // Restating it every minute would undo that switch, so it is published only
  // when sunrise or sunset changes it; a manual switch then holds until then.
  //
  // Because index.ts runs calculator() on every input tick BEFORE
  // debounceImmediate(60000), a transition tick that falls inside a debounce
  // lockout window gets dropped downstream. Track pendingMode until Signal K's
  // self tree (app.getSelfPath) confirms the transition so it is never lost.
  let publishedMode: 'day' | 'night' | undefined
  let pendingMode: 'day' | 'night' | undefined

  return {
    group: 'sun',
    optionKey: 'Sun',
    title:
      'Sets environment.sun to nauticalDawn, dawn, sunrise, day, sunset, dusk, nauticalDusk or night. Sets environment.mode to day or night at sunrise and sunset.',
    derivedFrom: ['navigation.datetime', 'navigation.position'],
    defaults: ['', undefined],
    meta: {
      'environment.sun': {
        description:
          "Phase of the sun at the vessel's position, such as dawn, day, dusk or night."
      }
    },
    debounceDelay: 60 * 1000,
    calculator: function (datetime: string, position: Position) {
      const input = astronomyInput(datetime, position)
      if (!input) return

      const { date, observer } = input
      const times = sunTimes(date, observer)

      const transitions: [keyof typeof times, string][] = [
        ['nauticalDawn', 'nauticalDawn'],
        ['dawn', 'dawn'],
        ['sunrise', 'sunrise'],
        ['sunriseEnd', 'day'],
        ['sunsetStart', 'sunset'],
        ['sunset', 'sunset'],
        ['dusk', 'dusk'],
        ['nauticalDusk', 'nauticalDusk'],
        ['night', 'night']
      ]

      const latest = transitions
        .filter(([name]) => times[name] !== null && times[name]! <= date)
        .sort(([a], [b]) => times[a]!.getTime() - times[b]!.getTime())
        .at(-1)

      const isUp = sunIsUp(date, observer)
      const polarDay = times.sunrise === null && times.sunset === null && isUp
      const value = polarDay ? 'day' : (latest ? latest[1] : 'night')
      const mode: 'day' | 'night' = isUp ? 'day' : 'night'

      if (mode !== publishedMode) {
        publishedMode = mode
        pendingMode = mode
      }

      app.debug(`Setting sun to ${value} and mode to ${mode}`)
      const values: { path: string; value: string }[] = [
        { path: 'environment.sun', value }
      ]

      if (pendingMode !== undefined) {
        const currentMode = app.getSelfPath?.('environment.mode')
        if (currentMode === pendingMode) {
          pendingMode = undefined
        } else {
          values.push({ path: 'environment.mode', value: pendingMode })
          if (currentMode === undefined) {
            pendingMode = undefined
          }
        }
      }

      return values
    },
    tests: [
      // Early-return guards: invalid / missing position.
      {
        input: ['2024-06-21T12:00:00Z', null]
      },
      {
        input: ['2024-06-21T12:00:00Z', undefined]
      },
      {
        input: ['2024-06-21T12:00:00Z', { latitude: null, longitude: null }]
      }
    ]
  }
}

export = factory
