import { audioContext } from '../audio/clock'
import type { Microphone } from '../audio/microphone'
import { scheduleNote } from '../audio/synth'
import { SOLFEGE } from '../config'
import { FrameLoop } from '../exercises/stage'
import { defaultJudgeOptions, SingJudge, type NoteResult } from './judge'

export interface RunView {
  phase: 'listening' | 'singing' | 'done'
  /** nota em foco: a que o piano toca ou a que se canta */
  index: number
  /** altura cantada agora (MIDI fracionário), ou null */
  live: number | null
  results: NoteResult[]
  /** sustentação cumprida da nota atual, 0–1 */
  hold: number
  /** a nota que acabou de ser julgada, mostrada durante a pausa; null fora dela */
  last: NoteResult | null
}

/** Um segundo e pouco: o suficiente para ouvir a nota de referência. */
const HEAR = 1.4
/** Duração da nota única no piano (s); com várias notas, uma semínima. */
const SINGLE = 2.2

/**
 * Uma tentativa: o piano toca a frase, depois a voz canta e o microfone confere
 * nota a nota. Sem microfone (`mic` nulo) só toca, para ouvir.
 */
export class SolfegeRun {
  private loop = new FrameLoop(() => this.tick())
  private judge: SingJudge
  private stops: (() => void)[] = []
  private t0 = 0
  private singAt = 0
  /** o microfone fica mudo até aqui (o piano soando) */
  private muteUntil = 0
  private lastEmit = -1
  private lastKey = ''
  private view: RunView
  private ended = false
  private beat: number
  /** leituras da voz dos últimos segundos, para o gráfico (null = sem voz ou microfone mudo) */
  readonly trace: { t: number; midi: number | null }[] = []
  private lastTarget: number | null = null

  constructor(private d: {
    targets: number[]
    bpm: number
    mic: Microphone | null
    tolerance: number
    hold: number
    onView: (v: RunView) => void
    onEnd: () => void
  }) {
    this.beat = d.targets.length === 1 ? SINGLE : 60 / d.bpm
    this.judge = new SingJudge(d.targets, defaultJudgeOptions(d.tolerance, d.hold))
    this.view = { phase: 'listening', index: 0, live: null, results: [], hold: 0, last: null }
  }

  start() {
    const ctx = audioContext()
    this.t0 = ctx.currentTime + 0.2
    this.d.targets.forEach((midi, i) => this.stops.push(scheduleNote(midi, this.t0 + i * this.beat, this.beat * 0.95, 'piano', 0.85)))
    this.singAt = this.t0 + this.d.targets.length * this.beat + SOLFEGE.afterPiano
    this.muteUntil = this.singAt
    this.loop.start()
  }

  /** Toca de novo a nota que se canta agora, sem contar o tempo em que o microfone a ouviria. */
  hearCurrent() {
    const target = this.judge.target
    if (target === null || this.view.phase !== 'singing') return
    const now = audioContext().currentTime
    this.stops.push(scheduleNote(target, now + 0.05, HEAR, 'piano', 0.85))
    this.muteUntil = now + 0.05 + HEAR + SOLFEGE.afterPiano
    this.judge.restartWindow(this.muteUntil)
  }

  /** O que o gráfico precisa desenhar agora. */
  frame() {
    const now = audioContext().currentTime
    const target = this.judge.target ?? this.lastTarget
    return {
      now, target, tolerance: this.judge.tolerance, hold: this.judge.hold, since: this.judge.streakSince,
      waiting: now < this.muteUntil, trace: this.trace,
    }
  }

  skip() {
    if (this.view.phase !== 'singing') return
    const now = audioContext().currentTime
    if (now < this.muteUntil) return // pausa entre notas: nada a pular
    this.afterNote(now, this.judge.skip(now))
    this.emit(true)
    if (this.judge.done) this.end()
  }

  /** Muda tolerância ou sustentação no meio da tentativa. */
  setOptions(patch: { tolerance?: number; hold?: number }) {
    this.judge.setOptions(patch)
  }

  dispose() {
    this.loop.stop()
    this.stops.forEach((stop) => stop())
    this.stops = []
  }

  private tick() {
    if (this.ended) return
    const now = audioContext().currentTime
    if (now < this.singAt) {
      const index = Math.min(this.d.targets.length - 1, Math.max(0, Math.floor((now - this.t0) / this.beat)))
      this.view = { ...this.view, phase: 'listening', index }
      this.emit()
      return
    }
    if (!this.d.mic) { this.end(); return }
    if (this.view.phase === 'listening') this.judge.restartWindow(Math.max(now, this.muteUntil))
    const midi = now < this.muteUntil ? null : this.d.mic.voicePitch()
    let result: NoteResult | null = null
    if (now >= this.muteUntil) result = this.judge.update(now, midi)
    if (result) this.afterNote(now, result)
    // durante a pausa, o resultado da nota anterior fica na tela
    const waiting = now < this.muteUntil
    this.trace.push({ t: now, midi: waiting ? null : midi })
    while (this.trace.length && this.trace[0].t < now - 6) this.trace.shift()
    this.lastTarget = this.judge.target ?? this.lastTarget
    this.view = {
      phase: 'singing', index: Math.min(this.judge.index, this.d.targets.length - 1), live: midi,
      results: [...this.judge.results], hold: waiting ? 0 : this.judge.holdProgress(now), last: waiting ? this.view.last : null,
    }
    this.emit(result !== null)
    if (this.judge.done && !waiting) this.end()
  }

  /** Uma nota foi julgada: pausa para ver o resultado, depois a próxima começa a valer. */
  private afterNote(now: number, result: NoteResult | null) {
    this.muteUntil = now + SOLFEGE.dwell
    // o gráfico recomeça a cada nota: o histórico da anterior não se mistura com a nova faixa
    this.trace.length = 0
    this.judge.restartWindow(this.muteUntil)
    this.view = { ...this.view, last: result, results: [...this.judge.results], index: Math.min(this.judge.index, this.d.targets.length - 1), hold: 0 }
  }

  private end() {
    if (this.ended) return
    this.ended = true
    this.loop.stop()
    this.view = { ...this.view, phase: 'done', live: null, hold: 0, last: null, results: [...this.judge.results] }
    this.d.onView(this.view)
    this.d.onEnd()
  }

  /** Muda a tela quando algo discreto muda, e a altura ao vivo uns 15 vezes por segundo. */
  private emit(force = false) {
    const key = `${this.view.phase}|${this.view.index}|${this.view.results.length}`
    const now = performance.now()
    if (!force && key === this.lastKey && now - this.lastEmit < 66) return
    this.lastKey = key
    this.lastEmit = now
    this.d.onView(this.view)
  }
}
