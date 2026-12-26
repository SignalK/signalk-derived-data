import * as chai from 'chai'
import {
  buildCatalog,
  configForSave,
  effectiveMode,
  incompleteRows,
  parseCalcTitle,
  toExtraField
} from '../src/configpanel/catalog'
import type { PluginSchema } from '../src/configpanel/catalog'
chai.should()

const modeProperty = (fallback: string) => ({
  title: 'Mode',
  type: 'string',
  oneOf: [
    { const: 'auto', title: 'Auto: run every calculation' },
    { const: 'manual', title: 'Manual: run the calculations ticked below' }
  ],
  description: 'Auto mode leaves out a calculation ...',
  default: fallback
})

// The shape the plugin publishes while auto mode runs, trimmed to one
// group with one active and one waiting calc plus an extra.
function autoSchema(fallback = 'auto'): PluginSchema {
  return {
    type: 'object',
    properties: {
      mode: modeProperty(fallback),
      default_ttl: { title: 'Default TTL', type: 'number', default: 5 },
      heading: {
        type: 'object',
        title: 'heading',
        properties: {
          heading: {
            title: 'True Heading [navigation.headingMagnetic(👍)]',
            type: 'boolean',
            default: false,
            description: 'auto: active',
            'x-autoState': 'active'
          },
          magneticVariation: {
            title:
              'Magnetic Variation [navigation.position(👍), navigation.datetime(❌)]',
            type: 'boolean',
            default: false,
            description: 'auto: waiting for navigation.datetime',
            'x-autoState': 'waiting'
          },
          magneticVariationSource: { title: 'Source', type: 'string' }
        }
      }
    }
  }
}

// The tank calculation: a unit with a default and calibration rows whose
// two numbers are both required, one of which has a default here.
function tankSchema(): PluginSchema {
  return {
    type: 'object',
    properties: {
      default_ttl: { title: 'Default TTL', type: 'number', default: 0 },
      tanks: {
        type: 'object',
        title: 'Tanks',
        properties: {
          'tankVolume_fuel.0': {
            title: 'Tank Volume [tanks.fuel.0.currentLevel(👍)]',
            type: 'boolean',
            default: false
          },
          volume_unit: {
            title: 'Input unit',
            type: 'string',
            enum: ['litres', 'gal', 'm3'],
            default: 'litres'
          },
          'calibrations.fuel.0': {
            title: 'Calibration entries',
            type: 'array',
            items: {
              type: 'object',
              required: ['level', 'volume'],
              properties: {
                level: { type: 'number', title: 'level' },
                volume: { type: 'number', title: 'volume' },
                active: { type: 'boolean', title: 'active', default: true }
              }
            }
          }
        }
      }
    }
  }
}

describe('config panel catalog', () => {
  describe('parseCalcTitle', () => {
    it('splits the title from the paths and drops the status emoji', () => {
      parseCalcTitle('Air density [a.b(👍), c.d(❌)]').should.deep.equal({
        title: 'Air density',
        paths: ['a.b', 'c.d'],
        deprecated: false
      })
    })

    it('flags a deprecated calc', () => {
      parseCalcTitle('❗DEPRECATED ETA [a.b(👍)]').deprecated.should.equal(true)
    })

    it('keeps a title without a path list as is', () => {
      parseCalcTitle('Settings').should.deep.equal({
        title: 'Settings',
        paths: [],
        deprecated: false
      })
    })
  })

  describe('toExtraField', () => {
    it('reads oneOf options with labels as an enum', () => {
      const field = toExtraField('mode', modeProperty('auto'))
      field.type.should.equal('enum')
      if (field.type !== 'enum') return
      field.enum.should.deep.equal(['auto', 'manual'])
      field.labels!.should.deep.equal([
        'Auto: run every calculation',
        'Manual: run the calculations ticked below'
      ])
    })

    it('labels a oneOf option without a title with its value', () => {
      const field = toExtraField('x', { oneOf: [{ const: 3 }] })
      if (field.type !== 'enum') throw new Error('expected enum')
      field.labels!.should.deep.equal(['3'])
    })

    it('ignores oneOf entries without a const', () => {
      toExtraField('x', {
        type: 'string',
        oneOf: [{ title: 'no const' }]
      }).type.should.equal('string')
    })

    it('keeps a plain enum without labels', () => {
      const field = toExtraField('x', { enum: ['a', 'b'] })
      if (field.type !== 'enum') throw new Error('expected enum')
      ;(field.labels === undefined).should.equal(true)
    })
  })

  describe('buildCatalog', () => {
    it('takes the mode out of the globals', () => {
      const catalog = buildCatalog(autoSchema(), {})
      catalog.mode!.key.should.equal('mode')
      catalog.globals.map((g) => g.key).should.deep.equal(['default_ttl'])
    })

    it('reads the auto status of each calc', () => {
      const [heading, variation] = buildCatalog(autoSchema(), {}).groups[0]!
        .calcs
      heading!.autoState!.should.equal('active')
      heading!.autoDescription!.should.equal('active')
      variation!.autoState!.should.equal('waiting')
      variation!.autoDescription!.should.equal(
        'waiting for navigation.datetime'
      )
      variation!.extras
        .map((e) => e.key)
        .should.deep.equal(['magneticVariationSource'])
    })

    it('leaves the auto status out in manual mode', () => {
      const schema = autoSchema('manual')
      const group = schema.properties!.heading!.properties!
      for (const toggle of Object.values(group)) {
        delete toggle.description
        delete toggle['x-autoState']
      }
      const [heading] = buildCatalog(schema, {}).groups[0]!.calcs
      ;(heading!.autoState === undefined).should.equal(true)
      ;(heading!.autoDescription === undefined).should.equal(true)
    })

    it('ignores an auto state it does not know', () => {
      const schema = autoSchema()
      schema.properties!.heading!.properties!.heading!['x-autoState'] =
        'somethingNew'
      const [heading] = buildCatalog(schema, {}).groups[0]!.calcs
      ;(heading!.autoState === undefined).should.equal(true)
    })

    it('keeps the note of a group whose calculations are all retired', () => {
      const group = buildCatalog(
        {
          properties: {
            traffic: {
              type: 'object',
              title: 'Traffic',
              description: 'Moved to another plugin',
              properties: {}
            }
          }
        },
        {}
      ).groups[0]!
      group.description!.should.equal('Moved to another plugin')
      group.calcs.should.deep.equal([])
    })

    it('has no mode for a plugin version without one', () => {
      const schema = autoSchema()
      delete schema.properties!.mode
      ;(buildCatalog(schema, {}).mode === undefined).should.equal(true)
    })
  })

  describe('effectiveMode', () => {
    it('falls back to the schema default when the config has no mode', () => {
      const catalog = buildCatalog(autoSchema('auto'), {})
      effectiveMode(catalog, {})!.should.equal('auto')
    })

    it('prefers the mode the user picked', () => {
      const catalog = buildCatalog(autoSchema('auto'), {})
      effectiveMode(catalog, { mode: 'manual' })!.should.equal('manual')
    })

    it('is undefined without a mode field or for an unknown value', () => {
      const schema = autoSchema()
      delete schema.properties!.mode
      ;(effectiveMode(buildCatalog(schema, {}), {}) === undefined).should.equal(
        true
      )
      ;(
        effectiveMode(buildCatalog(autoSchema(), {}), { mode: 'turbo' }) ===
        undefined
      ).should.equal(true)
    })
  })

  describe('configForSave', () => {
    // A fresh install runs in auto mode with an empty configuration. The
    // plugin reads a non-empty configuration without `mode` as manual, so
    // changing only the TTL must not switch the boat to manual mode.
    it('writes the default mode when the user only changed another setting', () => {
      const catalog = buildCatalog(autoSchema('auto'), {})
      configForSave(catalog, { default_ttl: 10 }).should.deep.equal({
        default_ttl: 10,
        mode: 'auto'
      })
    })

    it('keeps the mode the user picked', () => {
      const catalog = buildCatalog(autoSchema('auto'), {})
      configForSave(catalog, { mode: 'manual' }).should.deep.equal({
        mode: 'manual'
      })
    })

    it('leaves the config alone for a plugin version without a mode', () => {
      const schema = autoSchema()
      delete schema.properties!.mode
      configForSave(buildCatalog(schema, {}), {
        default_ttl: 10
      }).should.deep.equal({ default_ttl: 10 })
    })

    // The panel shows a default as the current value, and some calculations
    // do not apply it themselves: a tank without a unit counts in m3 while
    // the panel shows litres.
    it('writes the defaults the panel shows for calculation settings', () => {
      const catalog = buildCatalog(tankSchema(), {})
      configForSave(catalog, {
        tanks: { 'tankVolume_fuel.0': true }
      }).should.deep.equal({
        tanks: { 'tankVolume_fuel.0': true, volume_unit: 'litres' }
      })
    })

    it('fills the defaults of list rows', () => {
      const catalog = buildCatalog(tankSchema(), {})
      configForSave(catalog, {
        tanks: {
          volume_unit: 'gal',
          'calibrations.fuel.0': [
            { level: 0, volume: 0, active: undefined },
            { level: 1, volume: 9, active: false }
          ]
        }
      }).should.deep.equal({
        tanks: {
          volume_unit: 'gal',
          'calibrations.fuel.0': [
            { level: 0, volume: 0, active: true },
            { level: 1, volume: 9, active: false }
          ]
        }
      })
    })

    it('leaves unset globals to the plugin', () => {
      const catalog = buildCatalog(tankSchema(), {})
      configForSave(catalog, {}).should.not.have.property('default_ttl')
    })

    it('keeps settings the panel does not know and does not modify its input', () => {
      const catalog = buildCatalog(tankSchema(), {})
      const config = {
        other: { a: 1 },
        tanks: { legacy: 7, volume_unit: 'm3', 'calibrations.fuel.0': null }
      }
      const before = structuredClone(config)
      configForSave(catalog, config).should.deep.equal(before)
      config.should.deep.equal(before)
    })
  })

  describe('incompleteRows', () => {
    const rows = (entries: unknown[]) =>
      incompleteRows(buildCatalog(tankSchema(), {}), {
        tanks: { 'calibrations.fuel.0': entries }
      })

    it('accepts complete rows, including zeros', () => {
      rows([{ level: 0, volume: 0 }]).should.deep.equal([])
    })

    it('names the calculation, the row and the missing value', () => {
      rows([{ level: 0, volume: 0 }, { level: 0.5 }]).should.deep.equal([
        {
          group: 'tanks',
          optionKey: 'tankVolume_fuel.0',
          message: 'Tank Volume, Calibration entries, row 2: enter volume'
        }
      ])
    })

    it('has nothing to check without rows', () => {
      incompleteRows(buildCatalog(tankSchema(), {}), {}).should.deep.equal([])
    })
  })
})
