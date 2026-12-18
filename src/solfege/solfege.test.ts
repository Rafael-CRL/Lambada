import { describe, expect, it } from 'vitest'
import { midiOf, parseNote } from '../domain/notes'
import { defaultJudgeOptions, SingJudge } from './judge'
import { generatePhrase, phraseStudy, rangePool, type Direction, type Leap, type Size } from './phrases'

const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const LOW = midiOf(parseNote('E2'))
const HIGH = midiOf(parseNote('C4'))

describe('rangePool', () => {
  it('são as naturais de E2 a C4', () => {
    const pool = rangePool()
    expect(pool[0]).toBe(LOW)
    expect(pool.at(-1)).toBe(HIGH)
    expect(pool).toHaveLength(13)
  })
})

describe('generatePhrase', () => {
  const sizes: [Size, number, number][] = [['note', 1, 1], ['bar1', 1, 4], ['bar2', 2, 4], ['bar4', 4, 4]]
  for (const [size, bars, per] of sizes) {
    for (const direction of ['up', 'down', 'mix'] as Direction[]) {
      for (const leap of ['step', 'third', 'free'] as Leap[]) {
        it(`${size} ${direction} ${leap}: dentro da extensão, sem repetir`, () => {
          for (let seed = 1; seed <= 150; seed++) {
            const phrase = generatePhrase({ size, direction, leap }, seeded(seed))
            expect(phrase).toHaveLength(bars)
            phrase.forEach((bar) => expect(bar).toHaveLength(per))
            const notes = phrase.flat()
            notes.forEach((m) => { expect(m).toBeGreaterThanOrEqual(LOW); expect(m).toBeLessThanOrEqual(HIGH) })
            for (let i = 1; i < notes.length; i++) expect(notes[i]).not.toBe(notes[i - 1])
            if (size !== 'note' && direction !== 'mix') {
              for (const bar of phrase) for (let i = 1; i < bar.length; i++) expect(Math.sign(bar[i] - bar[i - 1])).toBe(direction === 'up' ? 1 : -1)
            }
          }
        })
      }
    }
  }
  it('graus conjuntos: cada nota é a vizinha na escala', () => {
    const pool = rangePool()
    const bar = generatePhrase({ size: 'bar1', direction: 'up', leap: 'step' }, seeded(7))[0]
    for (let i = 1; i < bar.length; i++) expect(pool.indexOf(bar[i]) - pool.indexOf(bar[i - 1])).toBe(1)
  })
  it('a primeira nota de um compasso cai na região confortável (C3–F3) quando cabe', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const first = generatePhrase({ size: 'bar1', direction: 'up', leap: 'step' }, seeded(seed))[0][0]
      expect(first).toBeGreaterThanOrEqual(midiOf(parseNote('C3')))
      expect(first).toBeLessThanOrEqual(midiOf(parseNote('F3')))
    }
  })
})

describe('phraseStudy', () => {
  it('escreve uma oitava acima do som, como o violão', () => {
    const s = phraseStudy([[LOW, LOW + 1, LOW + 3, LOW + 5]])
    expect(s.bars[0].map((n) => n.note)).toEqual(['E3', 'F3', 'G3', 'A3'])
  })
  it('uma nota é uma semibreve', () => {
    const s = phraseStudy([[LOW]])
    expect(s.bars[0][0]).toMatchObject({ note: 'E3', figure: 'whole', beat: 0 })
  })
})

describe('SingJudge', () => {
  const E2 = LOW
  const opts = defaultJudgeOptions(50, 0.35)
  /** frames a 60 Hz */
  const feed = (j: SingJudge, from: number, to: number, midi: number | null) => {
    let last = null
    for (let t = from; t <= to + 1e-9; t += 1 / 60) { const r = j.update(t, midi); if (r) last = r }
    return last
  }

  it('a nota vale depois de segurar a altura pelo tempo mínimo', () => {
    const j = new SingJudge([E2], opts, 0)
    expect(feed(j, 0, 0.3, E2)).toBeNull()
    const r = feed(j, 0.3, 0.5, E2)
    expect(r).toMatchObject({ status: 'ok' })
    expect(Math.abs(r!.cents!)).toBeLessThan(1)
    expect(j.done).toBe(true)
  })
  it('afinação dentro da tolerância conta, fora não', () => {
    const near = new SingJudge([E2], opts, 0)
    expect(feed(near, 0, 0.6, E2 + 0.4)?.status).toBe('ok')
    const far = new SingJudge([E2], opts, 0)
    expect(feed(far, 0, 0.6, E2 + 0.7)).toBeNull()
    expect(far.skip(0.7)).toMatchObject({ status: 'err' })
  })
  it('tolerância de 25 cents é mais rigorosa', () => {
    const j = new SingJudge([E2], defaultJudgeOptions(25, 0.35), 0)
    expect(feed(j, 0, 0.6, E2 + 0.4)).toBeNull()
  })
  it('sustentação padrão: 1 s seguido; menos que isso não vale', () => {
    const j = new SingJudge([E2], defaultJudgeOptions(50), 0)
    expect(feed(j, 0, 0.9, E2)).toBeNull()
    expect(feed(j, 0.9, 1.1, E2)?.status).toBe('ok')
  })
  it('passar pela altura num deslize ou no meio de um erro não vale', () => {
    const j = new SingJudge([E2 + 5], defaultJudgeOptions(50), 0)
    // desliza de E2 a A2 em 1 s: cruza a nota (A2 ± 50 ¢) em ~0,2 s
    let r = null
    for (let t = 0; t <= 1.5; t += 1 / 60) { const midi = E2 + Math.min(7, t * 7) ; r = j.update(t, midi) ?? r }
    expect(r).toBeNull()
  })
  it('um quadro errado no meio da nota zera a contagem; um respiro curto não', () => {
    const blip = new SingJudge([E2], defaultJudgeOptions(50), 0)
    feed(blip, 0, 0.8, E2)
    feed(blip, 0.8, 1, E2 + 3) // erra por 0,2 s: zera
    expect(feed(blip, 1, 1.8, E2)).toBeNull()
    expect(feed(blip, 1.8, 2.2, E2)?.status).toBe('ok')
    const breath = new SingJudge([E2], defaultJudgeOptions(50), 0)
    feed(breath, 0, 0.5, E2)
    feed(breath, 0.5, 0.6, null) // respiro curto
    expect(feed(breath, 0.6, 1.2, E2)?.status).toBe('ok')
  })
  it('progresso da sustentação sobe e zera ao sair da altura', () => {
    const j = new SingJudge([E2], defaultJudgeOptions(50), 0)
    feed(j, 0, 0.5, E2)
    expect(j.holdProgress(0.5)).toBeCloseTo(0.5, 1)
    feed(j, 0.5, 0.8, E2 + 3)
    expect(j.holdProgress(0.8)).toBe(0)
  })
  it('uma falha curta de leitura não zera a contagem; uma longa zera', () => {
    const short = new SingJudge([E2], opts, 0)
    feed(short, 0, 0.2, E2); feed(short, 0.2, 0.3, null)
    expect(feed(short, 0.3, 0.5, E2)?.status).toBe('ok')
    const long = new SingJudge([E2], opts, 0)
    feed(long, 0, 0.2, E2); feed(long, 0.2, 0.5, null)
    expect(feed(long, 0.5, 0.7, E2)).toBeNull()
  })
  it('não há limite de tempo: a nota espera até ser alcançada', () => {
    const j = new SingJudge([E2], opts, 0)
    expect(feed(j, 0, 60, E2 + 3)).toBeNull()
    expect(feed(j, 60, 60.5, null)).toBeNull()
    expect(feed(j, 60.5, 62, E2)?.status).toBe('ok')
  })
  it('ao pular, a nota fica com o que foi ouvido; sem nada ouvido, "none"', () => {
    const heard = new SingJudge([E2], opts, 0)
    feed(heard, 0, 3, E2 + 3)
    expect(heard.skip(3)).toMatchObject({ status: 'err', cents: expect.closeTo(300, 0) })
    const silent = new SingJudge([E2], opts, 0)
    feed(silent, 0, 3, null)
    expect(silent.skip(3)).toMatchObject({ status: 'none', sung: null })
  })
  it('o que "cantou" mostra o último trecho, não a cauda da nota anterior', () => {
    const j = new SingJudge([E2 + 2], opts, 0)
    feed(j, 0, 2, E2) // ainda na nota anterior
    feed(j, 2, 4, E2 + 5)
    expect(j.skip(4)).toMatchObject({ status: 'err', sung: expect.closeTo(E2 + 5, 1) })
  })
  it('a mesma nota uma oitava acima é "oct", não acerto', () => {
    const j = new SingJudge([E2], opts, 0)
    feed(j, 0, 1, E2 + 12)
    expect(j.skip(1.1)).toMatchObject({ status: 'oct' })
  })
  it('segurar a nota anterior não vale a próxima (mesmo a meio tom, na borda da tolerância)', () => {
    const j = new SingJudge([E2, E2 + 1], opts, 0)
    feed(j, 0, 0.5, E2 + 0.5) // acerta a 1ª, 50 cents acima; a 2ª está a 50 cents dali
    expect(j.index).toBe(1)
    expect(feed(j, 0.5, 1.5, E2 + 0.5)).toBeNull()
    expect(j.index).toBe(1)
  })
  it('segue a frase: sai da nota, canta a próxima', () => {
    const j = new SingJudge([E2, E2 + 2, E2 + 4], opts, 0)
    feed(j, 0, 0.5, E2)
    feed(j, 0.5, 0.6, null)
    feed(j, 0.6, 1.2, E2 + 2)
    feed(j, 1.2, 1.3, null)
    feed(j, 1.3, 2, E2 + 4)
    expect(j.results.map((r) => r.status)).toEqual(['ok', 'ok', 'ok'])
    expect(j.reached).toBe(3)
  })
  it('pular registra a nota e passa para a seguinte', () => {
    const j = new SingJudge([E2, E2 + 2], opts, 0)
    expect(j.skip(1)).toMatchObject({ status: 'none' })
    expect(j.target).toBe(E2 + 2)
  })
})
