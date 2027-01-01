import { formatCompassAngle } from '../utils'
import type { Calculation, CalculationFactory } from '../types'

const selfData: Record<string, unknown> = {}

// At anchor or barely moving, the GPS course is mostly noise. Below this speed
// over ground (m/s, about 1 kn) no wind direction is derived from it.
const MIN_SOG_FOR_COG = 0.5

function calculateGroundWind(
  orientation: number,
  sog: number,
  aws: number,
  awa: number
) {
  let angle: number | null = null
  let speed: number | null = null
  let dir: number | null = null

  if (Number.isFinite(sog) && Number.isFinite(aws) && Number.isFinite(awa)) {
    const apparentX = Math.cos(awa) * aws
    const apparentY = Math.sin(awa) * aws
    const gx = apparentX - sog
    angle = aws < 1e-9 ? awa : Math.atan2(apparentY, gx)
    speed = Math.sqrt(apparentY * apparentY + gx * gx)
    if (Number.isFinite(orientation)) {
      dir = formatCompassAngle(orientation + angle)
    }
  }

  return [
    { path: 'environment.wind.directionTrue', value: dir },
    { path: 'environment.wind.angleTrueGround', value: angle },
    { path: 'environment.wind.speedOverGround', value: speed }
  ]
}

const factory: CalculationFactory = function (_app, _plugin): Calculation[] {
  return [
    {
      group: 'wind',
      optionKey: 'groundWind',
      title: 'Ground Wind Direction Angle and Speed =>',
      derivedFrom: [
        'navigation.headingTrue',
        'navigation.speedOverGround',
        'environment.wind.speedApparent',
        'environment.wind.angleApparent'
      ],
      debounceDelay: 200,
      outputs: [
        'environment.wind.directionTrue',
        'environment.wind.angleTrueGround',
        'environment.wind.speedOverGround'
      ],
      calculator: calculateGroundWind,
      tests: [
        {
          input: [3, 2, null, null],
          selfData,
          expected: [
            { path: 'environment.wind.directionTrue', value: null },
            { path: 'environment.wind.angleTrueGround', value: null },
            { path: 'environment.wind.speedOverGround', value: null }
          ]
        }
      ]
    },
    {
      group: 'wind',
      optionKey: 'groundWindDirection',
      title: 'DEPRECATED (use Ground Wind Direction)',
      deprecated: true,
      derivedFrom: [
        'navigation.headingTrue',
        'environment.wind.angleTrueGround'
      ],
      meta: {
        'environment.wind.directionGround': {
          units: 'rad',
          description:
            'Deprecated: use environment.wind.directionTrue, which the Ground Wind Direction calculation writes. Direction the wind comes from relative to true north, based on the wind over ground: the true heading plus environment.wind.angleTrueGround.'
        }
      },
      debounceDelay: 200,
      outputs: ['environment.wind.directionGround'],
      calculator: function (headingTrue: number, gwa: number) {
        if (!Number.isFinite(headingTrue) || !Number.isFinite(gwa)) {
          return [{ path: 'environment.wind.directionGround', value: null }]
        }

        const wdg = formatCompassAngle(headingTrue + gwa)

        return [{ path: 'environment.wind.directionGround', value: wdg }]
      },
      tests: [
        {
          input: [2, null],
          selfData,
          expected: [{ path: 'environment.wind.directionGround', value: null }]
        }
      ]
    },
    {
      group: 'wind',
      optionKey: 'groundWindCog',
      title: 'Ground Wind Direction Angle and Speed (from COG) =>',
      derivedFrom: [
        'navigation.courseOverGroundTrue',
        'navigation.speedOverGround',
        'environment.wind.speedApparent',
        'environment.wind.angleApparent'
      ],
      debounceDelay: 200,
      outputs: [
        'environment.wind.directionTrue',
        'environment.wind.angleTrueGround',
        'environment.wind.speedOverGround'
      ],
      calculator: (cogTrue: number, sog: number, aws: number, awa: number) =>
        calculateGroundWind(
          sog >= MIN_SOG_FOR_COG ? cogTrue : NaN,
          sog,
          aws,
          awa
        ),
      tests: [
        {
          input: [1.0, 3.0, 5.0, 0.5],
          selfData,
          expected: [
            {
              path: 'environment.wind.directionTrue',
              value: 2.0459686742419585
            },
            {
              path: 'environment.wind.angleTrueGround',
              value: 1.0459686742419587
            },
            {
              path: 'environment.wind.speedOverGround',
              value: 2.769931974487608
            }
          ]
        }
      ]
    }
  ]
}

module.exports = factory
