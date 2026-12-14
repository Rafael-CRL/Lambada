import { beforeEach, expect, test, vi } from 'vitest'
import type { TrackerEvent } from '../audio/tracker'
import { midiOf, parseNote } from '../domain/notes'
import { excerpt, studyById, type Study } from './catalog'
import type { StudyOptions } from './progress'

let now = 100
const scheduled = vi.fn(() => vi.fn())
vi.mock('../audio/clock', () => ({ clock: () => now, audioContext: () => ({ currentTime: now }) }))
vi.mock('../audio/synth', () => ({ scheduleNote: (...args: unknown[]) => scheduled(...args as []) }))
vi.mock('../audio/metronome', () => ({ Metronome: class { start() {} stop() {} dispose() {} } }))
vi.stubGlobal('window', globalThis)
vi.stubGlobal('requestAnimationFrame', () => 1)
vi.stubGlobal('cancelAnimationFrame', () => {})

const { GuidedController } = await import('./controller')
beforeEach(() => { now = 100; scheduled.mockClear() })

const sharp6 = () => excerpt(studyById('sustenidos-bemois')!, 0, 0)

function setup(id: string | Study, options: StudyOptions) {
  let pending: TrackerEvent[] = []
  const record = vi.fn()
  const finish = vi.fn()
  const view = vi.fn()
  const controller = new GuidedController({ study: typeof id === 'string' ? studyById(id)! : id, options, toleranceMs: 120,
    mic: options.mode === 'mic' ? { poll: () => { const events = pending; pending = []; return events } } as never : null,
    session: { record } as never, onView: view, onFinish: finish,
  })
  controller.start()
  return {
    controller, record, finish, view,
    tick: (t: number) => { now = t; controller.update() },
    play: (midi: number) => {
      pending = [{ type: 'note', midi, freq: 100, cents: 0, time: now, onsetTime: now }]
      controller.update()
    },
  }
}

test('tempo livre: correção não soma outra tentativa; pausa não aceita nota', () => {
  const s = setup(sharp6(), { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'both' })
  s.play(52)
  s.play(40)
  expect(s.record).toHaveBeenCalledTimes(1)
  expect(s.controller.judge.next).toBe(1)
  s.controller.pause()
  s.play(41)
  s.controller.resume()
  expect(s.record).toHaveBeenCalledTimes(1)
  for (const midi of [41, 42, 43, 44]) s.play(midi)
  expect(s.finish).toHaveBeenCalledTimes(1)
  expect(s.controller.judge.attempts).toBe(5)
  expect(s.controller.judge.correct).toBe(4)
  s.controller.dispose()
})

test('200 bpm: aguarda a janela do último ataque e registra todas as notas perdidas', () => {
  const s = setup(sharp6(), { mode: 'mic', tempo: 'metronome', bpm: 200, loops: 1, voice: 'both' })
  // quatro pulsos de contagem + folga; cinco notas e a pausa de troca de corda, 0,3 s cada
  const base = 100 + 4 * 0.3 + 0.15
  s.tick(base + 5 * 0.3)
  expect(s.finish).not.toHaveBeenCalled()
  s.tick(base + 6 * 0.3 + 0.01)
  expect(s.finish).toHaveBeenCalledTimes(1)
  expect(s.controller.judge.attempts).toBe(5)
  expect(s.record).toHaveBeenCalledTimes(5)
  s.controller.dispose()
})

test('metrônomo mantém a última nota longa até o fim do compasso', () => {
  const s = setup('corda-6', { mode: 'practice', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
  s.tick(104.15 + 49)
  expect(s.finish).not.toHaveBeenCalled()
  s.tick(104.15 + 52)
  expect(s.finish).toHaveBeenCalledTimes(1)
  expect(s.record).not.toHaveBeenCalled()
  s.controller.dispose()
})

test('escuta agenda duas vozes e as cancela ao pausar', () => {
  const s = setup('andante', { mode: 'listen', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
  s.tick(103.15)
  expect(scheduled.mock.calls.length).toBeGreaterThan(0)
  const stop = scheduled.mock.results.at(-1)!.value
  s.controller.pause()
  expect(stop).toHaveBeenCalled()
  s.tick(110)
  expect(s.finish).not.toHaveBeenCalled()
  s.controller.resume()
  expect(s.record).not.toHaveBeenCalled()
  s.controller.dispose()
})

test('duas voltas contêm toda a forma musical duas vezes', () => {
  const s = setup('poco-andante-2', { mode: 'practice', tempo: 'metronome', bpm: 60, loops: 2, voice: 'both' })
  expect(s.controller.totalBeats).toBe(160)
  s.tick(102.15 + 80)
  expect(s.finish).not.toHaveBeenCalled()
  s.tick(102.15 + 160)
  expect(s.finish).toHaveBeenCalledTimes(1)
  s.controller.dispose()
})

test('revisão no fim: cada nota escrita guarda o pior resultado entre as repetições', () => {
  const s = setup(excerpt(studyById('corda-6')!, 0, 0), { mode: 'mic', tempo: 'free', bpm: 60, loops: 2, voice: 'both' })
  for (const midi of [40, 40, 40, 40, 40, 41, 40, 40, 40]) s.play(midi)
  expect(s.finish).toHaveBeenCalledTimes(1)
  const review = s.view.mock.calls.at(-1)![0].review
  expect(review).toEqual({ '0-0': 'ok', '0-1': 'err', '0-2': 'ok', '0-3': 'ok' })
  s.controller.dispose()
})

test('uma voz por vez: o microfone só espera as notas da voz escolhida', () => {
  const s = setup('andante', { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'bass' })
  expect(s.controller.notes.every((n) => n.voice === 'bass')).toBe(true)
  expect(s.controller.notes).toHaveLength(16)
  const upper = setup('andante', { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'upper' })
  expect(upper.controller.notes.every((n) => n.voice === 'upper')).toBe(true)
  s.controller.dispose()
  upper.controller.dispose()
})

test('em pausa, a revisão parcial já mostra onde houve erro', () => {
  const s = setup(excerpt(studyById('corda-6')!, 0, 1), { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'both' })
  for (const midi of [40, 41]) s.play(midi)
  expect(s.finish).not.toHaveBeenCalled()
  expect(s.view.mock.calls.at(-1)![0].review).toEqual({ '0-0': 'ok', '0-1': 'err' })
  s.controller.dispose()
})

test('contagem 1-2-3-4 junto com os cliques; a primeira nota vem no 1 seguinte', () => {
  const s = setup('corda-6', { mode: 'practice', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
  const count = () => s.view.mock.calls.at(-1)![0].countIn
  expect(count()).toEqual({ beat: 0, of: 4 })
  for (const beat of [1, 2, 3, 4]) { s.tick(100.15 + beat - 1 + 0.01); expect(count()).toEqual({ beat, of: 4 }) }
  s.tick(104.16)
  expect(count()).toBeNull()
  s.controller.dispose()
})

test('voltar ao início do trecho: mantém o que veio antes, conta de novo e julga o trecho outra vez', () => {
  const s = setup('corda-6', { mode: 'mic', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
  const base = 104.15
  // o trecho 3 começa no compasso 9 (batida 32); para no meio do compasso 10, tudo perdido até ali
  s.tick(base + 38)
  const before = s.controller.judge.results.size
  expect(before).toBeGreaterThan(32)
  s.controller.pause()
  s.controller.rewind()
  expect(s.controller.paused).toBe(false)
  expect(s.controller.judge.results.size).toBe(32)
  const view = () => s.view.mock.calls.at(-1)![0]
  expect(view().countIn).toEqual({ beat: 0, of: 4 })
  expect(view().bar).toBe(8)
  const entry = base + 38 + 4 + 0.15
  s.tick(entry - 0.5)
  expect(view().countIn).toEqual({ beat: 4, of: 4 })
  const first = s.controller.notes.findIndex((n) => n.at === 32)
  s.tick(entry)
  s.play(midiOf(parseNote(s.controller.notes[first].note!)) - 12)
  expect(view().countIn).toBeNull()
  expect(s.controller.judge.results.get(first)).toBe('correct')
  expect(s.finish).not.toHaveBeenCalled()
  s.controller.dispose()
})

test('voltar ao início do trecho no tempo livre: a próxima nota esperada é a primeira do trecho', () => {
  const s = setup('corda-6', { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'both' })
  for (const n of s.controller.notes.slice(0, 18)) s.play(midiOf(parseNote(n.note!)) - 12)
  expect(s.controller.judge.next).toBe(18)
  s.controller.rewind()
  // nota 18 está no compasso 5, primeiro do trecho 2 (notas 16 em diante)
  expect(s.controller.judge.next).toBe(16)
  expect(s.controller.judge.attempts).toBe(16)
  s.controller.dispose()
})

test('reiniciar outro trecho pela seta: volta ao início dele e julga dali em diante de novo', () => {
  const s = setup('corda-6', { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'both' })
  for (const n of s.controller.notes.slice(0, 36)) s.play(midiOf(parseNote(n.note!)) - 12)
  // está no trecho 3; a seta do trecho 2 (compassos 5–8) volta à nota 16
  s.controller.rewind({ from: 4, to: 7 })
  expect(s.controller.judge.next).toBe(16)
  expect(s.controller.judge.attempts).toBe(16)
  s.controller.dispose()
})

test('no pulso: desvio médio dos ataques certos (atrasado é positivo)', () => {
  const s = setup('corda-6', { mode: 'mic', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
  const base = 104.15
  for (const n of s.controller.notes.slice(0, 6)) {
    s.tick(base + n.at + 0.03)
    s.play(midiOf(parseNote(n.note!)) - 12)
  }
  expect(s.view.mock.calls.at(-1)![0].timing).toEqual({ mean: 30, spread: 0 })
  const free = setup('corda-6', { mode: 'mic', tempo: 'free', bpm: 60, loops: 1, voice: 'both' })
  for (const n of free.controller.notes.slice(0, 6)) free.play(midiOf(parseNote(n.note!)) - 12)
  expect(free.view.mock.calls.at(-1)![0].timing).toBeNull()
  s.controller.dispose()
  free.controller.dispose()
})

test('a primeira nota depois da contagem aceita ataque adiantado como as outras; antes da janela é contagem', () => {
  const firstAt = (offset: number) => {
    now = 100
    const s = setup('corda-6', { mode: 'mic', tempo: 'metronome', bpm: 80, loops: 1, voice: 'both' })
    const entry = 100 + 4 * 0.75 + 0.15
    const midi = midiOf(parseNote(s.controller.notes[0].note!)) - 12
    s.tick(entry + offset)
    s.play(midi)
    s.tick(entry + 1)
    const result = s.controller.judge.results.get(0)
    s.controller.dispose()
    return result
  }
  expect(firstAt(-0.06)).toBe('correct')
  expect(firstAt(-0.03)).toBe('correct')
  expect(firstAt(0)).toBe('correct')
  expect(firstAt(0.06)).toBe('correct')
  // tocar no "4" da contagem não vale como a primeira nota: ela fica sem resposta e passa
  expect(firstAt(-0.75)).toBe('wrong')
})

test('em loop: o trecho se repete até parar; cada volta tem seu acerto', () => {
  const s = setup(excerpt(studyById('corda-6')!, 0, 0), { mode: 'mic', tempo: 'free', bpm: 60, loops: 0, voice: 'both' })
  const lap = s.controller.notes.slice(0, 4).map((n) => midiOf(parseNote(n.note!)) - 12)
  for (const midi of lap) s.play(midi)
  // segunda volta com um erro na primeira nota
  s.play(lap[0] + 1)
  for (const midi of lap) s.play(midi)
  for (const midi of lap) s.play(midi)
  expect(s.finish).not.toHaveBeenCalled()
  const view = () => s.view.mock.calls.at(-1)![0]
  expect(view().lap).toBe(4)
  expect(view().lastLap).toBe(1)
  s.controller.stop()
  expect(s.finish).toHaveBeenCalledTimes(1)
  expect(view().done).toBe(true)
  // a revisão mostra a volta mais recente de cada nota
  expect(Object.values(view().review).every((m) => m === 'ok')).toBe(true)
  expect(s.controller.judge.attempts).toBe(12)
  expect(s.controller.judge.correct).toBe(11)
  s.controller.dispose()
})
