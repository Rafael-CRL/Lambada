import { describe, expect, it } from 'vitest'
import { chunk, firstRow, scoreLayout, type LayoutInput } from './pages'

const exercise = (overrides: Partial<LayoutInput> = {}): LayoutInput => ({
  weights: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 1], phrase: 4, minStep: 32, timeSig: true, systemHeight: 130,
  groups: [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11, 12]], ...overrides,
})

describe('partitura em linhas contínuas', () => {
  it('uma linha por parte; a nota final fica na última linha', () => {
    expect(chunk([[0, 1, 2, 3], [4, 5, 6, 7, 8]], 4)).toEqual([[0, 1, 2, 3], [4, 5, 6, 7, 8]])
    expect(chunk([[0, 1, 2, 3, 4]], 2)).toEqual([[0, 1], [2, 3], [4]])
  })
  it('no computador: frase inteira por linha, pauta bem maior que antes (≥ 12 px entre linhas)', () => {
    const l = scoreLayout(976, 460, exercise())
    expect(l.systems.map((s) => s.length)).toEqual([4, 4, 5])
    expect(l.scale).toBeGreaterThanOrEqual(1.2)
    expect(l.rows).toBeGreaterThanOrEqual(2)
  })
  it('no celular quebra a frase em linhas menores em vez de encolher a pauta', () => {
    const l = scoreLayout(343, 500, exercise())
    expect(Math.max(...l.systems.map((s) => s.length))).toBeLessThan(4)
    expect(l.scale).toBeGreaterThanOrEqual(0.8)
  })
  it('tela baixa: reduz a pauta para mostrar a linha seguinte junto da atual', () => {
    const l = scoreLayout(976, 260, exercise())
    expect(l.rows).toBe(2)
  })
  it('a linha tocada fica em cima e a próxima já aparece', () => {
    expect([0, 1, 2, 3].map((r) => firstRow(r, 2, 5))).toEqual([0, 1, 2, 3])
    expect([0, 1, 2, 3, 4].map((r) => firstRow(r, 3, 5))).toEqual([0, 0, 2, 2, 2])
  })
  it('nunca passa do fim nem fica negativo', () => {
    expect(firstRow(4, 2, 5)).toBe(3)
    expect(firstRow(0, 9, 3)).toBe(0)
  })
})
