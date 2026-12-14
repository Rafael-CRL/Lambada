import { db } from '../db/db'
import type { Tempo } from '../exercises/types'
import { currentStudyId, type Study } from './catalog'

export type StudyMode = 'mic' | 'practice' | 'listen'
/** Nas peças a duas vozes: as duas juntas, ou só a de hastes para cima / para baixo. */
export type StudyVoice = 'both' | 'upper' | 'bass'
/** `loops`: voltas completas (1, 2, 4) ou 0 = em loop até parar. */
export interface StudyOptions { bpm: number; tempo: Tempo; mode: StudyMode; loops: number; voice: StudyVoice }
export interface VoiceProgress { bestAccuracy?: number; bestBpm?: number }
export interface StudyProgress {
  practiced: number
  bestAccuracy?: number
  bestBpm?: number
  /** Peças a duas vozes: o domínio de cada voz; a peça só fica dominada com as duas. */
  voices?: Partial<Record<'upper' | 'bass', VoiceProgress>>
  at: number
}
export type GuidedProgress = Record<string, StudyProgress>

export function defaultOptions(study: Study): StudyOptions {
  return { bpm: 60, tempo: study.polyphonic ? 'metronome' : 'free', mode: study.polyphonic ? 'practice' : 'mic', loops: 1, voice: 'both' }
}
export function normalizeOptions(study: Study, saved: Partial<StudyOptions>): StudyOptions {
  const defaults = defaultOptions(study)
  const mode = ['mic', 'practice', 'listen'].includes(saved.mode ?? '') ? saved.mode! : defaults.mode
  const voice: StudyVoice = !study.polyphonic ? 'both' : saved.voice === 'upper' || saved.voice === 'bass' ? saved.voice : 'both'
  return {
    bpm: Number.isFinite(saved.bpm) ? Math.max(30, Math.min(200, saved.bpm!)) : defaults.bpm,
    mode,
    tempo: mode !== 'mic' ? 'metronome' : saved.tempo === 'metronome' ? 'metronome' : 'free',
    // 0 = em loop, até parar
    loops: [0, 1, 2, 4].includes(saved.loops ?? 1) ? saved.loops ?? 1 : 1,
    // O microfone ouve uma nota por vez: nas duas vozes juntas, ele confere a de cima.
    voice: study.polyphonic && mode === 'mic' && voice === 'both' ? 'upper' : voice,
  }
}
export async function loadStudyOptions(study: Study): Promise<StudyOptions> {
  const rec = await db.meta.get(`study-options:${study.id}`)
  return normalizeOptions(study, (rec?.value as Partial<StudyOptions>) ?? defaultOptions(study))
}
export async function saveStudyOptions(id: string, options: StudyOptions) {
  await db.meta.put({ key: `study-options:${id}`, value: options })
}
/**
 * Práticas de antes da fusão (uma por linha e por corda) somam-se à prática que as contém.
 * Só a contagem passa: acerto e BPM de um trecho curto não valem para o estudo inteiro.
 */
export function migrateProgress(saved: GuidedProgress): GuidedProgress {
  const out: GuidedProgress = {}
  for (const [id, p] of Object.entries(saved)) {
    const current = currentStudyId(id)
    const own = current === id ? p : { practiced: p.practiced, at: p.at }
    const prev = out[current]
    out[current] = prev ? { ...(current === id ? own : prev), practiced: prev.practiced + p.practiced, at: Math.max(prev.at, p.at) } : own
  }
  return out
}
export async function loadGuidedProgress(): Promise<GuidedProgress> {
  return migrateProgress((await db.meta.get('guided-progress'))?.value as GuidedProgress ?? {})
}
/**
 * Ouvir não é praticar; prática sem avaliação nunca gera acerto ou BPM dominado.
 * Um trecho (`partial`) conta como prática, mas só o estudo inteiro mede domínio.
 */
export async function saveGuidedResult(id: string, options: StudyOptions, accuracy?: number, partial = false) {
  if (options.mode === 'listen') return
  await db.transaction('rw', db.meta, async () => {
    const progress = await loadGuidedProgress()
    const prev = progress[id]
    const measured = options.mode === 'mic' && accuracy !== undefined && !partial
    const masteredBpm = measured && accuracy >= 0.9 && options.tempo === 'metronome' ? options.bpm : undefined
    const merge = (old: VoiceProgress | undefined): VoiceProgress => ({
      bestAccuracy: measured ? Math.max(old?.bestAccuracy ?? 0, accuracy) : old?.bestAccuracy,
      bestBpm: masteredBpm === undefined ? old?.bestBpm : Math.max(old?.bestBpm ?? 0, masteredBpm),
    })
    if (options.voice === 'both') {
      progress[id] = { ...prev, practiced: (prev?.practiced ?? 0) + 1, at: Date.now(), ...merge(prev) }
    } else {
      // Cada voz guarda o seu; a peça vale o que a voz mais fraca já alcançou.
      const voices = { ...prev?.voices, [options.voice]: merge(prev?.voices?.[options.voice]) }
      const both = voices.upper && voices.bass
      progress[id] = {
        practiced: (prev?.practiced ?? 0) + 1, at: Date.now(), voices,
        bestAccuracy: both && voices.upper!.bestAccuracy !== undefined && voices.bass!.bestAccuracy !== undefined ? Math.min(voices.upper!.bestAccuracy, voices.bass!.bestAccuracy) : undefined,
        bestBpm: both && voices.upper!.bestBpm && voices.bass!.bestBpm ? Math.min(voices.upper!.bestBpm, voices.bass!.bestBpm) : undefined,
      }
    }
    await db.meta.put({ key: 'guided-progress', value: progress })
  })
}
