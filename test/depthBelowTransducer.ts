import * as chai from 'chai'
chai.should()
const expect = chai.expect

import { makeApp, makePlugin } from './helpers'

describe('depthBelowTransducer', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const calc: any = require('../src/calcs/depthBelowTransducer')

  it('subtracts surfaceToTransducer from belowSurface', () => {
    const app = makeApp({
      selfPaths: {
        environment: { depth: { surfaceToTransducer: { value: 0.5 } } }
      }
    })
    const d = calc(app, makePlugin())
    const out = d.calculator(10)
    out.should.deep.equal([
      { path: 'environment.depth.belowTransducer', value: 9.5 }
    ])
  })

  it('uses the configured offset when surfaceToTransducer is missing', () => {
    const d = calc(
      makeApp(),
      makePlugin({ depth: { belowTransducer: true, transducerOffset: 0.5 } })
    )
    const out = d.calculator(10)
    out.should.deep.equal([
      { path: 'environment.depth.belowTransducer', value: 9.5 }
    ])
  })

  it('prefers surfaceToTransducer over the configured offset', () => {
    const app = makeApp({
      selfPaths: {
        environment: { depth: { surfaceToTransducer: { value: 0.8 } } }
      }
    })
    const d = calc(
      app,
      makePlugin({ depth: { belowTransducer: true, transducerOffset: 0.5 } })
    )
    const out = d.calculator(10)
    out.should.deep.equal([
      { path: 'environment.depth.belowTransducer', value: 9.2 }
    ])
  })

  it('uses a surfaceToTransducer of 0 instead of the configured offset', () => {
    // 0 is a valid offset but also falsy, so a `||` fallback would skip it.
    const app = makeApp({
      selfPaths: {
        environment: { depth: { surfaceToTransducer: { value: 0 } } }
      }
    })
    const d = calc(
      app,
      makePlugin({ depth: { belowTransducer: true, transducerOffset: 0.5 } })
    )
    const out = d.calculator(10)
    out.should.deep.equal([
      { path: 'environment.depth.belowTransducer', value: 10 }
    ])
  })

  it('defaults the offset to 0 when neither is set', () => {
    const d = calc(makeApp(), makePlugin())
    const out = d.calculator(7.5)
    out.should.deep.equal([
      { path: 'environment.depth.belowTransducer', value: 7.5 }
    ])
  })

  it('reads surfaceToTransducer on every call', () => {
    // Unlike design.draft.maximum, surfaceToTransducer can arrive as a
    // delta after the plugin starts, so it is not cached.
    const selfPaths: any = {
      environment: { depth: { surfaceToTransducer: { value: 0.5 } } }
    }
    const d = calc(makeApp({ selfPaths }), makePlugin())
    d.calculator(10)[0].value.should.equal(9.5)
    selfPaths.environment.depth.surfaceToTransducer.value = 1
    d.calculator(10)[0].value.should.equal(9)
  })

  it('returns undefined when belowSurface is not a number', () => {
    const d = calc(makeApp(), makePlugin())
    expect(d.calculator(null)).to.equal(undefined)
    expect(d.calculator(undefined)).to.equal(undefined)
    expect(d.calculator('x')).to.equal(undefined)
  })

  it('returns undefined when belowSurface is NaN', () => {
    const d = calc(makeApp(), makePlugin())
    expect(d.calculator(NaN)).to.equal(undefined)
  })

  it('exposes the offset as a number option in the depth group', () => {
    const d = calc(makeApp(), makePlugin())
    d.group.should.equal('depth')
    d.optionKey.should.equal('belowTransducer')
    d.properties.transducerOffset.type.should.equal('number')
    d.properties.transducerOffset.default.should.equal(0)
  })
})
