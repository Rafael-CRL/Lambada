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

  constructor(private d: {
    targets: number[]
    bpm: number
    mic: Microphone | null
    tolerance: number
    onView: (v: RunView) => void
    onEnd: () => void
  }) {
    this.beat = d.targets.length === 1 ? SINGLE : 60 / d.bpm
    this.judge = new SingJudge(d.targets, defaultJudgeOptions(d.tolerance))
    this.view = { phase: 'listening', index: 0, live: null, results: [] }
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

  skip() {
    if (this.view.phase !== 'singing') return
    this.judge.skip(audioContext().currentTime)
    this.view = { ...this.view, index: Math.min(this.judge.index, this.d.targets.length - 1), results: [...this.judge.results] }
    this.emit(true)
    if (this.judge.done) this.end()
  }

  /** Muda a tolerância no meio da tentativa. */
  setTolerance(cents: number) {
    this.judge.setTolerance(cents)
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
    if (now >= this.muteUntil) this.judge.update(now, midi)
    this.view = { phase: 'singing', index: Math.min(this.judge.index, this.d.targets.length - 1), live: midi, results: [...this.judge.results] }
    this.emit()
    if (this.judge.done) this.end()
  }

  private end() {
    if (this.ended) return
    this.ended = true
    this.loop.stop()
    this.view = { ...this.view, phase: 'done', live: null, results: [...this.judge.results] }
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
