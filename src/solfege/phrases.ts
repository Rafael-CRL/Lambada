import { SOLFEGE } from '../config'
import { defaultSpelling, midiOf, noteId, parseNote } from '../domain/notes'
import type { Study, WrittenNote } from '../guided/catalog'

/** Tamanho do trecho a solfejar. */
export type Size = 'note' | 'bar1' | 'bar2' | 'bar4'
export type Direction = 'up' | 'down' | 'mix'
export type Leap = 'step' | 'third' | 'free'

export interface PhraseOptions { size: Size; direction: Direction; leap: Leap }

export const SIZES: { value: Size; label: string; bars: number }[] = [
  { value: 'note', label: '1 nota', bars: 1 },
  { value: 'bar1', label: '1 compasso', bars: 1 },
  { value: 'bar2', label: '2 compassos', bars: 2 },
  { value: 'bar4', label: '4 compassos', bars: 4 },
]
export const DIRECTIONS: { value: Direction; label: string }[] = [
  { value: 'up', label: 'Subindo' }, { value: 'down', label: 'Descendo' }, { value: 'mix', label: 'Misto' },
]
export const LEAPS: { value: Leap; label: string }[] = [
  { value: 'step', label: 'Graus conjuntos' }, { value: 'third', label: 'Terças' }, { value: 'free', label: 'Livre' },
]
/** Tipos de frase prontos: direção e saltos juntos, numa escolha só. */
export const PRESETS: { id: string; label: string; direction: Direction; leap: Leap; hint: string }[] = [
  { id: 'up', label: 'Escala ↑', direction: 'up', leap: 'step', hint: 'subindo, de grau em grau' },
  { id: 'down', label: 'Escala ↓', direction: 'down', leap: 'step', hint: 'descendo, de grau em grau' },
  { id: 'thirds', label: 'Terças', direction: 'mix', leap: 'third', hint: 'saltos de terça, subindo e descendo' },
  { id: 'mix', label: 'Misto', direction: 'mix', leap: 'step', hint: 'sobe e desce, de grau em grau' },
  { id: 'free', label: 'Saltos', direction: 'mix', leap: 'free', hint: 'saltos de tamanhos variados' },
]
export const presetOf = (o: Pick<PhraseOptions, 'direction' | 'leap'>) => PRESETS.find((p) => p.direction === o.direction && p.leap === o.leap)

export const DEFAULT_PHRASE: PhraseOptions = { size: 'bar1', direction: 'up', leap: 'step' }

const NATURAL_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11])
const NOTES_PER_BAR = 4

/** Notas naturais (Dó maior) da extensão, em MIDI soando, da mais grave à mais aguda. */
export function rangePool(low = SOLFEGE.low, high = SOLFEGE.high): number[] {
  const out: number[] = []
  for (let m = midiOf(parseNote(low)); m <= midiOf(parseNote(high)); m++) if (NATURAL_PITCH_CLASSES.has(m % 12)) out.push(m)
  return out
}

type Rng = () => number
const int = (rng: Rng, from: number, to: number) => from + Math.floor(rng() * (to - from + 1))
const pick = <T,>(rng: Rng, list: T[]): T => list[Math.floor(rng() * list.length)]

/** Tamanho do salto (em graus da escala) para este ajuste. */
function stepOf(leap: Leap, rng: Rng): number {
  return leap === 'step' ? 1 : leap === 'third' ? 2 : int(rng, 1, 4)
}

/**
 * Sorteia o trecho: compassos de MIDI soando. Uma nota: qualquer uma da extensão.
 * Várias: a primeira nota prefere a região confortável; "subindo" e "descendo"
 * são compassos que sobem ou descem, "misto" é um passeio que muda de direção.
 * Nunca repete a mesma nota em seguida.
 */
export function generatePhrase(o: PhraseOptions, rng: Rng = Math.random, pool: number[] = rangePool()): number[][] {
  if (o.size === 'note') return [[pick(rng, pool)]]
  const bars = SIZES.find((s) => s.value === o.size)!.bars
  const comfort = pool.map((m, i) => ({ m, i })).filter(({ m }) => m >= midiOf(parseNote(SOLFEGE.comfortLow)) && m <= midiOf(parseNote(SOLFEGE.comfortHigh))).map(({ i }) => i)
  const last = pool.length - 1
  const out: number[][] = []
  let prev: number | null = null // índice da última nota do compasso anterior

  for (let b = 0; b < bars; b++) {
    const indices: number[] = []
    if (o.direction === 'mix') {
      let idx = prev === null ? pick(rng, comfort.length ? comfort : pool.map((_, i) => i)) : prev
      let d = rng() < 0.5 ? 1 : -1
      for (let k = 0; k < NOTES_PER_BAR; k++) {
        if (k > 0 || prev !== null) {
          if (rng() < 0.4) d = -d
          let s = stepOf(o.leap, rng)
          if (idx + d * s < 0 || idx + d * s > last) { d = -d; if (idx + d * s < 0 || idx + d * s > last) s = 1 }
          idx += d * s
        }
        indices.push(idx)
      }
    } else {
      const d = o.direction === 'up' ? 1 : -1
      const steps = Array.from({ length: NOTES_PER_BAR - 1 }, () => stepOf(o.leap, rng))
      const total = steps.reduce((a, c) => a + c, 0)
      let starts = pool.map((_, i) => i).filter((i) => i + d * total >= 0 && i + d * total <= last)
      if (prev === null) {
        const comfy = starts.filter((i) => comfort.includes(i))
        if (comfy.length) starts = comfy
      } else {
        const near = starts.filter((i) => Math.abs(i - prev!) <= 3 && i !== prev)
        starts = near.length ? near : starts.filter((i) => i !== prev).sort((a, c) => Math.abs(a - prev!) - Math.abs(c - prev!)).slice(0, 2)
      }
      let idx = pick(rng, starts)
      indices.push(idx)
      for (const s of steps) { idx += d * s; indices.push(idx) }
    }
    prev = indices[indices.length - 1]
    out.push(indices.map((i) => pool[i]))
  }
  return out
}

/** A frase como estudo (para a mesma partitura do Estudo guiado): escrita à moda do violão, uma oitava acima do som. */
export function phraseStudy(bars: number[][]): Study {
  const single = bars.length === 1 && bars[0].length === 1
  const written: WrittenNote[][] = bars.map((bar) => bar.map((midi, i) => ({ note: noteId(defaultSpelling(midi + 12)), beat: i, figure: single ? 'whole' : 'quarter' })))
  return { id: 'solfejo', title: 'Solfejo', group: '', kind: 'exercise', page: 0, meter: 4, bars: written, order: bars.map((_, i) => i), hint: '', phrase: 4 }
}

export const flat = (bars: number[][]): number[] => bars.flat()
