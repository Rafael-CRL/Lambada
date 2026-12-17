import { SOLFEGE } from '../config'

export type NoteStatus = 'ok' | 'oct' | 'err' | 'none'

export interface NoteResult {
  /** nota pedida (MIDI soando) */
  target: number
  status: NoteStatus
  /** altura mediana cantada (MIDI fracionário); null se nada foi ouvido */
  sung: number | null
  /** desvio da altura cantada para a pedida (cents) */
  cents: number | null
}

export interface JudgeOptions { tolerance: number; hold: number; grace: number; offGrace: number; timeout: number }
export const defaultJudgeOptions = (tolerance: number = SOLFEGE.defaultTolerance, hold: number = SOLFEGE.hold): JudgeOptions => ({ tolerance, hold, grace: SOLFEGE.grace, offGrace: SOLFEGE.offGrace, timeout: SOLFEGE.noteTimeout })

/** Janela final (s) usada para dizer o que foi cantado numa nota perdida. */
const LAST_HEARD = 1.2

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * Confere nota a nota se a voz alcançou a altura: a nota vale quando fica dentro
 * da tolerância por `hold` segundos SEGUIDOS. Sair da altura (nota errada, deslize)
 * zera a contagem quase na hora (`offGrace`); só uma falha de leitura (respiro,
 * consoante) tem a folga maior de `grace`. Passar pela altura no meio de um erro não vale.
 * Sem acerto em `timeout` s, ou ao pular, a nota fica com o que foi ouvido.
 * Depois de uma nota, a seguinte só começa a contar quando a voz sai da altura
 * dela: segurar o som anterior não pode valer a próxima nota.
 */
export class SingJudge {
  readonly results: NoteResult[] = []
  private windowStart = 0
  private streakStart: number | null = null
  private lastIn = 0
  private streak: number[] = []
  private heard: { time: number; midi: number }[] = []
  private armed = true

  constructor(private targets: number[], private o: JudgeOptions, time = 0) {
    this.windowStart = time
  }

  get index() { return this.results.length }
  get done() { return this.results.length >= this.targets.length }
  get target(): number | null { return this.done ? null : this.targets[this.index] }
  get tolerance() { return this.o.tolerance }
  get hold() { return this.o.hold }
  /** Desde quando a voz está sustentando a altura certa (s), ou null. */
  get streakSince(): number | null { return this.streakStart }
  get reached() { return this.results.filter((r) => r.status === 'ok').length }

  /** Uma leitura (MIDI fracionário, ou null sem voz) no instante `time` (s). Devolve o resultado da nota se ela acabou agora. */
  update(time: number, midi: number | null): NoteResult | null {
    const target = this.target
    if (target === null) return null
    const cents = midi === null ? null : (midi - target) * 100
    const inTol = cents !== null && Math.abs(cents) <= this.o.tolerance
    if (midi !== null) this.heard.push({ time, midi })
    if (!this.armed) {
      if (!inTol) this.armed = true
      return this.timedOut(time)
    }
    if (inTol) {
      if (this.streakStart === null) this.streakStart = time
      this.lastIn = time
      this.streak.push(cents!)
      if (time - this.streakStart >= this.o.hold) {
        const c = median(this.streak)
        return this.finish(time, { target, status: 'ok', sung: target + c / 100, cents: c })
      }
    } else if (this.streakStart !== null && time - this.lastIn > (midi === null ? this.o.grace : this.o.offGrace)) {
      this.streakStart = null
      this.streak = []
    }
    return this.timedOut(time)
  }

  setOptions(patch: Partial<Pick<JudgeOptions, 'tolerance' | 'hold'>>) {
    this.o = { ...this.o, ...patch }
  }

  /** Quanto da sustentação já foi cumprido na nota atual (0–1). */
  holdProgress(time: number): number {
    return this.streakStart === null ? 0 : Math.min(1, (time - this.streakStart) / this.o.hold)
  }

  /** Recomeça a contagem da nota atual (depois de ouvir a referência): o tempo de espera não conta. */
  restartWindow(time: number) {
    this.windowStart = time
    this.streakStart = null
    this.streak = []
    this.heard = []
  }

  /** Pula a nota: fica com o que foi ouvido. */
  skip(time: number): NoteResult | null {
    return this.target === null ? null : this.finish(time, this.missed(this.target, time))
  }

  private timedOut(time: number): NoteResult | null {
    const target = this.target
    if (target === null || time - this.windowStart < this.o.timeout) return null
    return this.finish(time, this.missed(target, time))
  }

  /** O que foi cantado: o último trecho (a cauda da nota anterior não conta); sem leitura nele, tudo o que se ouviu. */
  private missed(target: number, time: number): NoteResult {
    if (!this.heard.length) return { target, status: 'none', sung: null, cents: null }
    const recent = this.heard.filter((h) => h.time >= time - LAST_HEARD)
    const sung = median((recent.length ? recent : this.heard).map((h) => h.midi))
    const d = sung - target
    const octaves = Math.round(d / 12)
    const rest = (d - 12 * octaves) * 100
    return { target, status: octaves !== 0 && Math.abs(rest) <= this.o.tolerance ? 'oct' : 'err', sung, cents: d * 100 }
  }

  private finish(time: number, r: NoteResult): NoteResult {
    this.results.push(r)
    this.windowStart = time
    this.streakStart = null
    this.streak = []
    this.heard = []
    this.armed = false
    return r
  }
}
