import type { Calculation, CalculationFactory } from '../types'

const factory: CalculationFactory = function (app, plugin): Calculation {
  return {
    group: 'depth',
    optionKey: 'belowTransducer',
    title: 'Depth Below Transducer (depth.surfaceToTransducer)',
    derivedFrom: ['environment.depth.belowSurface'],
    outputs: ['environment.depth.belowTransducer'],
    // Without the offset it would publish the surface depth as the
    // transducer depth. Auto mode does not read the transducerOffset
    // setting, which defaults to 0 and cannot be told apart from unset.
    requires: ['environment.depth.surfaceToTransducer.value'],
    properties: {
      transducerOffset: {
        type: 'number',
        title:
          'Depth of the transducer below the waterline in meters, used when environment.depth.surfaceToTransducer is not set',
        default: 0
      }
    },
    calculator: function (depthBelowSurface: unknown) {
      // surfaceToTransducer is read on every call, not cached like
      // design.draft.maximum, because it can arrive as a delta after
      // the plugin starts.
      const surfaceToTransducer = app.getSelfPath(
        'environment.depth.surfaceToTransducer.value'
      )
      const depthProps = plugin.properties?.['depth'] as
        { transducerOffset?: unknown } | undefined
      // Need to check if number, because 0 is a valid value but also falsy
      const offset =
        typeof surfaceToTransducer === 'number'
          ? surfaceToTransducer
          : typeof depthProps?.transducerOffset === 'number'
            ? depthProps.transducerOffset
            : 0

      if (typeof depthBelowSurface !== 'number') {
        return undefined
      }

      const value = depthBelowSurface - offset
      if (Number.isNaN(value)) {
        return undefined
      }

      return [{ path: 'environment.depth.belowTransducer', value }]
    }
  }
}

module.exports = factory
