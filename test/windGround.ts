// Tests marked with `// BUG: ...` lock the CURRENT (incorrect) behaviour
// of the module so the suite stays green today. A follow-up pass flips
// those assertions to the correct behaviour and fixes the implementations.

import * as chai from 'chai'
chai.should()

import { makeApp, makePlugin } from './helpers'

describe('windGround (extra branches)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calcs: any = require('../src/calcs/windGround')

  it('computes the expected values for a finite input vector', () => {
    const arr = calcs(makeApp(), makePlugin())
    const ground = arr[0]
    const out = ground.calculator(1.0, 3.0, 5.0, 0.5)
    out.should.have.lengthOf(3)
    out[0].path.should.equal('environment.wind.directionTrue')
    out[1].path.should.equal('environment.wind.angleTrueGround')
    out[2].path.should.equal('environment.wind.speedOverGround')
    out[0].value.should.be.closeTo(2.0459686742419585, 1e-9)
    out[1].value.should.be.closeTo(1.0459686742419587, 1e-9)
    out[2].value.should.be.closeTo(2.769931974487608, 1e-9)
  })

  // BUG: the path for ground-frame wind direction should be
  // environment.wind.directionGround, but this calculator writes to
  // environment.wind.directionTrue (water frame per the SK spec). The
  // deprecated sister calc uses the correct directionGround path.
  it('writes ground-frame direction to environment.wind.directionTrue (wrong path)', () => {
    const arr = calcs(makeApp(), makePlugin())
    const ground = arr[0]
    const out = ground.calculator(1.0, 3.0, 5.0, 0.5)
    out[0].path.should.equal('environment.wind.directionTrue')
  })

  it('uses awa as the angle when aws is effectively zero', () => {
    const arr = calcs(makeApp(), makePlugin())
    const ground = arr[0]
    const out = ground.calculator(1.0, 3.0, 1e-12, 0.5)
    out[1].value.should.be.closeTo(0.5, 1e-9)
  })

  it('computes angle and speed with null direction when headingTrue is non-finite', () => {
    const out = calcs(makeApp(), makePlugin())[0].calculator(
      null,
      3.0,
      5.0,
      0.5
    )
    ;(out[0].value === null).should.equal(true)
    out[1].value.should.be.closeTo(1.0459686742419587, 1e-9)
    out[2].value.should.be.closeTo(2.769931974487608, 1e-9)
  })

  it('deprecated calc returns null path when inputs are non-finite', () => {
    const arr = calcs(makeApp(), makePlugin())
    const deprecated = arr[1]
    const out = deprecated.calculator(null, 0.1)
    out.should.deep.equal([
      { path: 'environment.wind.directionGround', value: null }
    ])
  })

  it('deprecated calc returns a wrapped compass angle for finite inputs', () => {
    const arr = calcs(makeApp(), makePlugin())
    const deprecated = arr[1]
    const out = deprecated.calculator(2, 1)
    out[0].value.should.be.closeTo(3, 1e-9)
  })

  describe('groundWindCog', () => {
    const getCog = () =>
      calcs(makeApp(), makePlugin()).find(
        (c: any) => c.optionKey === 'groundWindCog'
      )

    it('derives ground wind from COG/SOG/AWS/AWA without headingTrue', () => {
      const cog = getCog()
      cog.derivedFrom.should.deep.equal([
        'navigation.courseOverGroundTrue',
        'navigation.speedOverGround',
        'environment.wind.speedApparent',
        'environment.wind.angleApparent'
      ])
      cog.outputs.should.deep.equal([
        'environment.wind.directionTrue',
        'environment.wind.angleTrueGround',
        'environment.wind.speedOverGround'
      ])
      const port = cog.calculator(0.5, 3.0, 5.0, -0.5)
      port[0].value.should.be.closeTo(
        2 * Math.PI + (0.5 - 1.0459686742419587),
        1e-9
      )
      port[1].value.should.be.closeTo(-1.0459686742419587, 1e-9)
      port[2].value.should.be.closeTo(2.769931974487608, 1e-9)
    })

    it('gives no direction at anchor, where a valid COG is only noise', () => {
      const cog = getCog()
      const ground = calcs(makeApp(), makePlugin())[0]
      for (const course of [0.3, 2.9, 5.5]) {
        const atAnchor = cog.calculator(course, 0.1, 6.0, 0.4)
        ;(atAnchor[0].value === null).should.equal(true)
        // The angle and speed do not depend on the course, and Ground Wind
        // from the heading keeps its direction.
        const fromHeading = ground.calculator(course, 0.1, 6.0, 0.4)
        atAnchor.slice(1).should.deep.equal(fromHeading.slice(1))
        fromHeading[0].value.should.be.closeTo(
          course + fromHeading[1].value,
          1e-9
        )
      }
    })

    it('uses the COG from 0.5 m/s upwards', () => {
      const cog = getCog()
      ;(cog.calculator(1.0, 0.49, 6.0, 0.4)[0].value === null).should.equal(
        true
      )
      const moving = cog.calculator(1.0, 0.5, 6.0, 0.4)
      moving[0].value.should.be.closeTo(1.0 + moving[1].value, 1e-9)
    })

    it('handles non-finite COG and non-finite wind/SOG inputs', () => {
      const cog = getCog()
      const noCog = cog.calculator(null, 0, 5.0, 0.5)
      ;(noCog[0].value === null).should.equal(true)
      noCog[1].value.should.be.closeTo(0.5, 1e-9)
      noCog[2].value.should.be.closeTo(5.0, 1e-9)
      for (const input of [
        [1.0, null, 5.0, 0.5],
        [1.0, 3.0, NaN, 0.5],
        [1.0, 3.0, 5.0, undefined]
      ]) {
        cog.calculator(...input).should.deep.equal([
          { path: 'environment.wind.directionTrue', value: null },
          { path: 'environment.wind.angleTrueGround', value: null },
          { path: 'environment.wind.speedOverGround', value: null }
        ])
      }
    })
  })
})
