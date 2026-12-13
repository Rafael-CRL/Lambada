import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, test } from 'vitest'
import { db, getLastPlace } from '../db/db'
import { midiAt } from '../domain/fretboard'
import { midiOf, parseNote } from '../domain/notes'
import { FIGURE_BEATS } from '../domain/rhythm'
import { StudySession } from '../engine/session'
import { buildConfig, modeKey } from '../exercises/types'
import { parseHash, routeHash } from '../app/router'
import { currentStudyId, excerpt, STUDIES, studyById, timeline } from './catalog'
import { GuidedJudge } from './judge'
import { loadGuidedProgress, loadStudyOptions, migrateProgress, normalizeOptions, saveGuidedResult, saveStudyOptions } from './progress'

beforeEach(async () => { await Promise.all([db.meta.clear(), db.sessions.clear(), db.itemStats.clear()]) })

describe('transcrição do livro, páginas 26–34', () => {
  test('15 práticas: uma por corda, as combinadas, os arpejos, as alterações e as três peças', () => {
    expect(STUDIES.map((s) => s.id)).toEqual(['corda-6', 'corda-5', 'corda-4', 'graves-combinadas', 'arpejo-1', 'arpejo-2',
      'corda-3', 'corda-2', 'corda-1', 'agudas-combinadas', 'sustenidos-bemois', 'bequadros', 'andante', 'poco-andante-2', 'poco-andante-3'])
    expect(STUDIES.filter((s) => s.kind === 'piece').map((s) => s.id)).toEqual(['andante', 'poco-andante-2', 'poco-andante-3'])
  })
  test('seções cobrem os compassos em ordem, sem buraco nem sobreposição', () => {
    for (const study of STUDIES.filter((s) => s.sections)) {
      const covered = study.sections!.flatMap((s) => Array.from({ length: s.to - s.from + 1 }, (_, i) => s.from + i))
      expect(covered, study.id).toEqual(study.bars.map((_, i) => i))
    }
  })
  test('compassos completos, posições corretas e alturas explícitas em toda a transcrição', () => {
    for (const study of STUDIES) {
      for (const bar of study.bars) {
        expect(Math.max(...bar.map((n) => n.beat + FIGURE_BEATS[n.figure])), study.id).toBe(study.meter)
        if (!study.polyphonic) expect(bar.reduce((sum, n) => sum + FIGURE_BEATS[n.figure], 0), study.id).toBe(study.meter)
        for (const n of bar) {
          expect(n.beat).toBeGreaterThanOrEqual(0)
          if (n.note) {
            expect(midiOf(parseNote(n.note)) - 12).toBeGreaterThanOrEqual(40)
            if (n.position) {
              expect(midiAt(n.position), `${study.id}: ${n.note}`).toBe(midiOf(parseNote(n.note)) - 12)
              expect(n.position.fret).toBeGreaterThanOrEqual(0)
              expect(n.position.fret).toBeLessThanOrEqual(4)
            }
          }
        }
      }
      expect(study.order.every((i) => study.bars[i])).toBe(true)
      const notes = timeline(study)
      expect(notes.map((n) => n.at)).toEqual(notes.map((n) => n.at).sort((a, b) => a - b))
      expect(Math.max(...notes.map((n) => n.end))).toBe(study.order.length * study.meter)
    }
  })
  test('cada corda: três linhas em degraus e a nota final, uma vez cada', () => {
    const s = studyById('corda-6')!
    expect(s.sections!.map((x) => [x.title, x.from, x.to])).toEqual([['notas repetidas', 0, 3], ['pares', 4, 7], ['mudanças de nota', 8, 12]])
    expect(s.order).toEqual(s.bars.map((_, i) => i))
    expect(s.bars.slice(0, 4).map((b) => b[0].note)).toEqual(['E3', 'F3', 'G3', 'F3'])
    expect(s.bars[12].map((n) => [n.note, n.figure])).toEqual([['E3', 'whole']])
    expect(studyById('corda-3')!.sections!.map((x) => x.to - x.from + 1)).toEqual([4, 3, 5])
  })
  test('trecho: só os compassos escolhidos, na ordem escrita', () => {
    const s = excerpt(studyById('agudas-combinadas')!, 2, 4)
    expect(s.order).toEqual([2, 3, 4])
    expect(timeline(s)[0].bar).toBe(2)
  })
  test('ids antigos levam à prática que os contém', () => {
    expect(['corda-6-1', 'corda-3-3', 'sustenidos-4', 'bemois-1', 'bequadro-bemol-2', 'andante'].map(currentStudyId))
      .toEqual(['corda-6', 'corda-3', 'sustenidos-bemois', 'sustenidos-bemois', 'bequadros', 'andante'])
    expect(studyById('corda-1-2')?.id).toBe('corda-1')
  })
  test('alterações: uma corda por compasso, com pausa para trocar de corda', () => {
    const s = studyById('sustenidos-bemois')!
    expect(s.bars).toHaveLength(12)
    expect(s.bars[0].map((n) => n.note)).toEqual(['E3', 'F3', 'F#3', 'G3', 'G#3', null])
    expect(s.bars[3].map((n) => [n.note, n.figure])).toEqual([['G4', 'quarter'], ['G#4', 'quarter'], ['A4', 'quarter'], ['A#4', 'quarter'], [null, 'half']])
    expect(s.bars[6][0].note).toBe('Ab5')
  })
  test('Andante mantém o baixo longo e o acorde final simultâneo', () => {
    const s = studyById('andante')!
    expect(s.polyphonic).toBe(true)
    expect(s.bars[0].map((n) => n.note)).toEqual(['A3', 'A4', 'B4', 'C5', 'B4', 'A4'])
    expect(s.bars[0][0].figure).toBe('dotted-half')
    expect(s.bars[0].map((n) => n.beat)).toEqual([0, 0.5, 1, 1.5, 2, 2.5])
    expect(s.bars[7].map((n) => [n.note, n.beat, n.figure])).toEqual([['A3', 0, 'dotted-half'], ['A4', 0, 'dotted-half']])
  })
  test('Poco Andante executa A A B B A e termina no Fine nas duas métricas', () => {
    for (const meter of [2, 3]) {
      const s = studyById(`poco-andante-${meter}`)!
      expect(s.order).toHaveLength(40)
      expect(s.order.slice(16, 24)).toEqual([8, 9, 10, 11, 12, 13, 14, 15])
      expect(s.order.slice(-8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      expect(s.bars[0].filter((n) => n.note === 'C5')).toHaveLength(meter - 1)
      expect(s.bars[7].filter((n) => n.note).map((n) => n.note)).toEqual(['C4'])
    }
  })
  test('bequadros preservam Dó♭ e Fá♭ escritos e a corda indicada', async () => {
    const study = studyById('bequadros')!
    const bar = study.bars[7]
    const pool = bar.flatMap((n) => n.note ? [n.note] : [])
    const config = { ...buildConfig('notes', {}, 'solta'), pool, guided: { id: study.id, title: study.title } }
    const session = await StudySession.open(config, 'solta', false)
    expect(session.byId.has('Cb5')).toBe(true)
    expect(bar[4].position).toEqual({ string: 2, fret: 0 })
    expect(bar[5].natural).toBe(true)
    expect(modeKey(config)).toContain(`study:${study.id}:`)
  })
})

describe('julgamento das notas fixas', () => {
  const notes = () => timeline(excerpt(studyById('sustenidos-bemois')!, 0, 0)).filter((n) => n.note)
  test('tempo livre espera a correção e conta só a primeira tentativa', () => {
    const judge = new GuidedJudge(notes(), 0.12)
    expect(judge.answer(52, 0, true, (n) => n.at)?.result).toBe('wrong-octave')
    expect(judge.next).toBe(0)
    expect(judge.answer(40, 1, true, (n) => n.at)?.first).toBe(false)
    expect(judge.next).toBe(1)
    expect(judge.attempts).toBe(1)
    expect(judge.correct).toBe(0)
  })
  test('no tempo, aceita apenas ataques dentro da tolerância e não duplica erros', () => {
    const judge = new GuidedJudge(notes(), 0.12)
    expect(judge.answer(40, -0.2, false, (n) => n.at)).toBeNull()
    expect(judge.answer(40, 0.08, false, (n) => n.at)?.result).toBe('correct')
    expect(judge.miss(0)).toBe(false)
    expect(judge.miss(1)).toBe(true)
    expect(judge.miss(1)).toBe(false)
    expect(judge.attempts).toBe(2)
    expect(judge.correct).toBe(1)
  })
})

describe('progresso e navegação', () => {
  test('rotas diretas, retorno seguro para id inválido e continuar da home', async () => {
    expect(parseHash('#/estudo/andante')).toEqual({ name: 'study', id: 'andante', run: 0 })
    expect(parseHash('#/estudo/inexistente')).toEqual({ name: 'studies' })
    expect(parseHash(routeHash({ name: 'study', id: 'corda-6', run: 123 }))).toEqual({ name: 'study', id: 'corda-6', run: 123 })
    expect(parseHash('#/estudo/corda-6-1')).toMatchObject({ name: 'study', id: 'corda-6-1' })
    await db.meta.put({ key: 'lastActivity', value: 'study:andante' })
    expect(await getLastPlace()).toEqual({ kind: 'study', id: 'andante' })
  })
  test('opções por estudo; na polifonia o microfone confere uma voz por vez', async () => {
    const s = studyById('andante')!
    expect(normalizeOptions(s, { mode: 'mic', tempo: 'free', bpm: 75, loops: 2, voice: 'both' }))
      .toEqual({ mode: 'mic', tempo: 'free', bpm: 75, loops: 2, voice: 'upper' })
    expect(normalizeOptions(s, { mode: 'listen', voice: 'bass' }).voice).toBe('bass')
    expect(normalizeOptions(studyById('corda-6')!, { mode: 'mic', voice: 'bass' }).voice).toBe('both')
    const options = normalizeOptions(s, { mode: 'mic', tempo: 'metronome', bpm: 75, loops: 2, voice: 'bass' })
    await saveStudyOptions(s.id, options)
    expect(await loadStudyOptions(s)).toEqual(options)
    expect((await loadStudyOptions(studyById('corda-6')!)).bpm).toBe(60)
  })
  test('peça a duas vozes: cada voz guarda o seu domínio; a peça vale a voz mais fraca', async () => {
    const options = { mode: 'mic' as const, tempo: 'metronome' as const, bpm: 70, loops: 1 }
    await saveGuidedResult('andante', { ...options, voice: 'upper' }, 1)
    expect((await loadGuidedProgress()).andante).toMatchObject({ practiced: 1, bestBpm: undefined, voices: { upper: { bestBpm: 70, bestAccuracy: 1 } } })
    await saveGuidedResult('andante', { ...options, voice: 'bass', bpm: 60 }, 0.95)
    expect((await loadGuidedProgress()).andante).toMatchObject({ practiced: 2, bestBpm: 60, bestAccuracy: 0.95 })
  })
  test('ouvir não conta como prática; metrônomo sem mic não fabrica acerto', async () => {
    await saveGuidedResult('andante', { mode: 'listen', tempo: 'metronome', bpm: 60, loops: 1, voice: 'both' })
    expect(await loadGuidedProgress()).toEqual({})
    await saveGuidedResult('andante', { mode: 'practice', tempo: 'metronome', bpm: 80, loops: 1, voice: 'both' })
    expect((await loadGuidedProgress()).andante).toMatchObject({ practiced: 1, bestAccuracy: undefined, bestBpm: undefined })
  })
  test('BPM dominado exige microfone, tempo medido e pelo menos 90%', async () => {
    const options = { mode: 'mic' as const, tempo: 'metronome' as const, bpm: 60, loops: 1, voice: 'both' as const }
    await saveGuidedResult('corda-6', options, 0.9)
    await saveGuidedResult('corda-6', { ...options, bpm: 100 }, 0.8)
    await saveGuidedResult('corda-6', { ...options, tempo: 'free', bpm: 120 }, 1)
    expect((await loadGuidedProgress())['corda-6']).toMatchObject({ practiced: 3, bestBpm: 60, bestAccuracy: 1 })
  })
  test('trecho conta como prática, mas não mede domínio', async () => {
    await saveGuidedResult('corda-5', { mode: 'mic', tempo: 'metronome', bpm: 90, loops: 1, voice: 'both' }, 1, true)
    expect((await loadGuidedProgress())['corda-5']).toMatchObject({ practiced: 1, bestAccuracy: undefined, bestBpm: undefined })
  })
  test('progresso antigo: contagens somam na prática nova; acerto e BPM de uma linha não passam', () => {
    expect(migrateProgress({
      'corda-6-1': { practiced: 2, at: 10, bestAccuracy: 1, bestBpm: 80 },
      'corda-6-3': { practiced: 1, at: 30 },
      'corda-6': { practiced: 1, at: 20, bestBpm: 60 },
      andante: { practiced: 4, at: 5 },
    })).toEqual({ 'corda-6': { practiced: 4, at: 30, bestBpm: 60 }, andante: { practiced: 4, at: 5 } })
  })
})
