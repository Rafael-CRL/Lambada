import { audioContext } from '../audio/clock'
import { Metronome } from '../audio/metronome'
import type { Microphone } from '../audio/microphone'
import { scheduleNote } from '../audio/synth'
import { DETECTION } from '../config'
import { defaultSpelling, midiOf, nameOctave, parseNote } from '../domain/notes'
import { displayPosition } from '../domain/scales'
import type { StudySession } from '../engine/session'
import type { Feedback, FretFeedback } from '../exercises/controller'
import { ExerciseClock, FrameLoop } from '../exercises/stage'
import { passageAt, timeline, type Study, type TimelineNote } from './catalog'
import { GuidedJudge } from './judge'
import type { StudyOptions } from './progress'

export interface GuidedView {
  bar: number
  visit: number
  beat: number
  progress: number
  /** Contagem antes da primeira nota, como o músico conta: tempo atual (0 = ainda não começou) de `of`. */
  countIn: { beat: number; of: number } | null
  attempts: number
  correct: number
  feedback: Feedback | null
  fret: FretFeedback | null
  marks: Record<string, 'ok' | 'err' | 'oct'>
  /** Cada nota escrita com o pior resultado entre as voltas (repetições e ritornelos) até agora. */
  review: Record<string, 'ok' | 'err' | 'oct'>
  /** Em loop: a volta atual (1, 2, 3…) e o acerto da volta anterior; fora do loop, volta 1 e null. */
  lap: number
  lastLap: number | null
  /** Ataques certos no tempo: desvio médio do pulso (ms, + atrasado) e dispersão média; null no tempo livre ou sem acertos. */
  timing: { mean: number; spread: number } | null
  done: boolean
}
export const EMPTY_VIEW: GuidedView = { bar: 0, visit: 0, beat: 0, progress: 0, countIn: null, attempts: 0, correct: 0, feedback: null, fret: null, marks: {}, review: {}, lap: 1, lastLap: null, timing: null, done: false }
const MARK = { correct: 'ok', 'wrong-octave': 'oct', wrong: 'err' } as const
const SEVERITY = { ok: 0, oct: 1, err: 2 }

/** Partitura fixa: mesmo relógio, microfone e metrônomo das outras atividades. */
export class GuidedController {
  private clock = new ExerciseClock()
  private loop = new FrameLoop(() => this.update())
  private metro: Metronome | null = null
  private base = 0
  private cursor = 0
  private scheduled = 0
  private sounds: { end: number; stop: () => void }[] = []
  private done = false
  private started = false
  private lastView = -Infinity
  private feedbackKey = 0
  private feedback: Feedback | null = null
  private fret: FretFeedback | null = null
  readonly notes: TimelineNote[] = []
  readonly judge: GuidedJudge
  /** Batidas geradas até agora: em loop, cresce uma volta de cada vez. */
  totalBeats = 0
  private laps = 0
  private score: TimelineNote[]
  private lapBeats: number
  /** Em loop (`loops: 0`): repete até `stop()`. */
  get looping() { return this.d.options.loops === 0 }
  private readyAt = 0
  /** Tempo (em batidas) em que a prática (re)começa: 0, ou o início do trecho ao voltar. */
  private from = 0
  /** Quando essa batida soa: até lá, a tela mostra a contagem. */
  private get entry() { return this.base + this.from * this.spb }

  constructor(private d: {
    study: Study; options: StudyOptions; mic: Microphone | null; session: StudySession | null;
    toleranceMs: number; onView: (view: GuidedView) => void; onFinish: () => void;
  }) {
    this.score = timeline(d.study).filter((n) => n.note !== null && (d.options.voice === 'both' || n.voice === d.options.voice))
    this.lapBeats = d.study.order.length * d.study.meter
    for (let i = 0; i < (this.looping ? 2 : d.options.loops); i++) this.addLap()
    this.judge = new GuidedJudge(this.notes, d.toleranceMs / 1000)
  }
  /** Mais uma volta da partitura no fim da fila (o juiz lê o mesmo array). */
  private addLap() {
    const lap = this.laps++
    const length = this.lapBeats
    this.notes.push(...this.score.map((n) => ({ ...n, at: n.at + lap * length, end: n.end + lap * length, visit: n.visit + lap * this.d.study.order.length })))
    this.totalBeats = length * this.laps
  }
  /** Em loop: encerra a prática e mostra o resultado. */
  stop() {
    if (!this.started || this.done) return
    if (this.paused) this.clock.resume()
    this.stopping = true
    this.update()
  }
  private stopping = false
  private get count() { return this.d.study.unmetered ? 4 : this.d.study.meter }
  private get free() { return this.d.options.mode === 'mic' && this.d.options.tempo === 'free' }
  private get spb() { return 60 / this.d.options.bpm }
  private timeOf = (n: TimelineNote) => this.base + n.at * this.spb
  get paused() { return this.clock.paused }

  start() {
    if (this.started) return
    this.started = true
    const count = this.count
    this.base = this.clock.now() + (this.free ? 0 : count * this.spb + 0.15)
    this.readyAt = this.base
    if (!this.free) {
      this.metro = new Metronome(this.d.options.bpm, this.d.study.unmetered ? 1 : this.d.study.meter)
      this.metro.start(this.clock.toApp(this.base), -count, this.looping ? Infinity : this.totalBeats - 1)
    }
    this.update()
    this.loop.start()
  }
  pause() {
    this.clock.pause()
    this.metro?.stop()
    this.stopSounds()
    // sons agendados no lookahead precisam voltar ao retomar
    this.scheduled = this.notes.findIndex((n) => this.timeOf(n) > this.clock.now())
    if (this.scheduled < 0) this.scheduled = this.notes.length
  }
  resume() {
    if (this.done) return
    this.clock.resume()
    this.metro?.start(this.clock.toApp(this.base), Math.ceil((this.clock.now() - this.base) / this.spb), this.looping ? Infinity : this.totalBeats - 1)
  }
  /**
   * Volta ao início do trecho em que a prática está, sem perder o que veio antes:
   * as notas do trecho em diante são julgadas de novo e a contagem dá a entrada.
   */
  rewind(range?: { from: number; to: number }) {
    if (!this.started || this.done) return
    const { order, meter } = this.d.study
    const visits = order.length * this.laps
    const barAt = (v: number) => order[v % order.length]
    const current = Math.min(visits - 1, Math.floor(this.cursor / meter))
    const passage = range ?? passageAt(this.d.study, barAt(current))
    const inside = (v: number) => barAt(v) >= passage.from && barAt(v) <= passage.to
    // Início de uma passagem pelo trecho: a última até aqui, ou a primeira, se ainda não chegou nele.
    const starts = Array.from({ length: visits }, (_, v) => v).filter((v) => inside(v) && !(v > 0 && inside(v - 1) && barAt(v - 1) === barAt(v) - 1))
    if (!starts.length) return
    const visit = starts.filter((v) => v <= current).at(-1) ?? starts[0]
    const from = visit * meter
    this.notes.forEach((n, i) => { if (n.at >= from) { this.judge.results.delete(i); this.judge.resolved.delete(i) } })
    this.stopSounds()
    if (this.paused) this.clock.resume()
    this.feedback = null
    this.fret = null
    this.from = from
    this.cursor = from
    if (!this.free) {
      this.base = this.clock.now() + this.count * this.spb + 0.15 - from * this.spb
      this.metro?.start(this.clock.toApp(this.base), from - this.count, this.looping ? Infinity : this.totalBeats - 1)
    }
    this.readyAt = this.entry
    this.scheduled = this.notes.findIndex((n) => n.at >= from)
    if (this.scheduled < 0) this.scheduled = this.notes.length
    this.lastView = -Infinity
    this.update()
  }
  private stopSounds() { this.sounds.forEach((s) => s.stop()); this.sounds = [] }

  update() {
    if (!this.started || this.done) return
    const now = this.clock.now()
    // Mesmo em pausa, esvazia eventos; uma nota tocada no intervalo não vira resposta.
    const index = this.free ? this.judge.next : this.nextTimed(now)
    const target = this.notes[index]
    const events = this.d.mic?.poll(target ? midiOf(parseNote(target.note!)) - 12 : null) ?? []
    if (this.paused) return
    let answered = false
    for (const event of events) {
      if (event.type !== 'note') continue
      const time = this.clock.fromApp(event.onsetTime)
      // A primeira nota aceita o mesmo adiantamento que as outras (a janela do juiz); antes disso é contagem.
      if (time < this.entry - this.judge.tolerance) continue
      const answer = this.judge.answer(event.midi, time, this.free, this.timeOf)
      if (!answer) continue
      answered = true
      const note = this.notes[answer.index]
      if (answer.first) this.d.session?.record(note.note!, answer.result, this.free ? Math.max(0, time - this.readyAt) : this.spb)
      if (answer.result === 'correct') {
        this.readyAt = now
        // A nota tocada, na grafia da partitura; a cor diz se acertou.
        this.feedback = { kind: 'ok', text: nameOctave(parseNote(note.note!)), key: ++this.feedbackKey }
        this.fret = null
      } else {
        const expected = nameOctave(parseNote(note.note!))
        const heard = nameOctave(defaultSpelling(event.midi + 12))
        const octave = answer.result === 'wrong-octave'
        this.feedback = { kind: octave ? 'oct' : 'err', text: heard, detail: `${octave ? 'oitava errada · ' : ''}pedida: ${expected}`, key: ++this.feedbackKey }
        const position = note.position ?? displayPosition('solta', midiOf(parseNote(note.note!)) - 12, true)
        if (position) this.fret = { target: position, played: displayPosition('solta', event.midi, true), targetName: expected, playedName: heard }
      }
    }
    if (!this.free && this.d.options.mode === 'mic') {
      const grace = DETECTION.attackIgnore + DETECTION.stableTime + 0.12
      this.notes.forEach((n, i) => {
        if (now > this.timeOf(n) + this.judge.tolerance + grace && this.judge.miss(i)) {
          this.d.session?.record(n.note!, 'wrong', this.spb)
          this.feedback = { kind: 'err', text: 'passou', detail: `pedida: ${nameOctave(parseNote(n.note!))}`, key: ++this.feedbackKey }
        }
      })
    }
    if (this.d.options.mode === 'listen') this.schedule()
    // Em loop, a fila ganha a volta seguinte antes de a atual acabar.
    if (this.looping) {
      const position = this.free ? (this.notes[this.judge.next]?.at ?? this.totalBeats) : (now - this.base) / this.spb
      if (position >= this.totalBeats - this.lapBeats) this.addLap()
    }
    const beat = this.free ? (this.notes[this.judge.next]?.at ?? this.totalBeats) : Math.max(this.from, (now - this.base) / this.spb)
    this.cursor = beat
    const last = this.notes[this.notes.length - 1]
    const grace = DETECTION.attackIgnore + DETECTION.stableTime + 0.12
    const endTime = Math.max(this.base + this.totalBeats * this.spb,
      this.d.options.mode === 'mic' && last ? this.timeOf(last) + this.judge.tolerance + grace + 0.001 : -Infinity)
    const ended = this.stopping || (!this.looping && (this.free ? this.judge.next < 0 : now >= endTime))
    // Uma resposta atualiza a tela na hora: a pausa logo depois já mostra o erro na partitura.
    if (now - this.lastView >= 0.04 || ended || answered) {
      this.lastView = now
      const visit = Math.min(this.d.study.order.length * this.laps - 1, Math.floor(beat / this.d.study.meter))
      const marks: GuidedView['marks'] = {}
      for (const [i, result] of this.judge.results) if (this.notes[i].visit === visit) marks[this.notes[i].key] = MARK[result]
      // Revisão: o pior resultado entre as voltas; em loop, o da volta mais recente (o loop serve para limpar o trecho).
      const review: GuidedView['review'] = {}
      for (const [i, result] of [...this.judge.results].sort((a, b) => a[0] - b[0])) {
        const key = this.notes[i].key
        if (this.looping || !review[key] || SEVERITY[MARK[result]] > SEVERITY[review[key]]) review[key] = MARK[result]
      }
      const lap = Math.floor(beat / this.lapBeats) + 1
      const lastLap = this.lapAccuracy(lap - 1)
      this.d.onView({ bar: this.d.study.order[visit % this.d.study.order.length], visit, beat: beat % this.d.study.meter,
        progress: ended ? 1 : this.looping ? (beat % this.lapBeats) / this.lapBeats : this.free ? this.judge.resolved.size / this.notes.length : beat / this.totalBeats,
        lap: this.looping ? Math.min(lap, this.laps) : 1, lastLap: this.looping ? lastLap : null,
        // Conta 1, 2, 3, 4 junto com os cliques; a primeira nota vem no "1" seguinte.
        countIn: !this.free && now < this.entry ? { beat: Math.max(0, Math.floor((now - (this.entry - this.count * this.spb)) / this.spb + 1e-6) + 1), of: this.count } : null,
        attempts: this.judge.attempts, correct: this.judge.correct, feedback: this.feedback, fret: this.fret, marks, review, done: ended,
        timing: this.timing(),
      })
    }
    if (ended) { this.done = true; this.loop.stop(); this.metro?.stop(); this.stopSounds(); this.d.onFinish() }
  }
  /** Acerto de uma volta (1, 2…) já tocada; null se ela não teve notas julgadas. */
  private lapAccuracy(lap: number): number | null {
    if (lap < 1) return null
    let judged = 0, ok = 0
    for (const [i, result] of this.judge.results) {
      if (Math.floor(this.notes[i].at / this.lapBeats) + 1 !== lap) continue
      judged++
      if (result === 'correct') ok++
    }
    return judged ? ok / judged : null
  }
  private timing(): GuidedView['timing'] {
    const offsets = this.judge.offsets
    if (this.free || offsets.length < 4) return null
    const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length
    return { mean: Math.round(mean * 1000), spread: Math.round((offsets.reduce((a, b) => a + Math.abs(b - mean), 0) / offsets.length) * 1000) }
  }
  private nextTimed(now: number) {
    let index = -1
    this.notes.forEach((n, i) => {
      if (this.judge.resolved.has(i)) return
      if (index < 0 || Math.abs(this.timeOf(n) - now) < Math.abs(this.timeOf(this.notes[index]) - now)) index = i
    })
    return index
  }
  private schedule() {
    const ctx = audioContext()
    this.sounds = this.sounds.filter((s) => s.end > ctx.currentTime)
    while (this.scheduled < this.notes.length) {
      const n = this.notes[this.scheduled]
      const at = this.clock.toApp(this.timeOf(n))
      if (at > ctx.currentTime + 0.15) break
      if (at >= ctx.currentTime - 0.04) {
        const duration = (n.end - n.at) * this.spb
        this.sounds.push({ end: at + duration, stop: scheduleNote(midiOf(parseNote(n.note!)) - 12, Math.max(ctx.currentTime, at), duration, 'guitar', 0.55) })
      }
      this.scheduled++
    }
  }
  get beat() { return this.cursor }
  dispose() { this.done = true; this.loop.stop(); this.metro?.dispose(); this.stopSounds() }
}
