import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { goBack, navigate } from '../app/router'
import { ensureAudioRunning } from '../audio/clock'
import { Microphone } from '../audio/microphone'
import { db, loadSettings, type Settings } from '../db/db'
import { nameOctave, parseNote } from '../domain/notes'
import { StudySession } from '../engine/session'
import { MicMeter } from '../exercises/MicMeter'
import { FeedbackLine, FretHint } from '../exercises/parts'
import { startGuidedStudy } from '../exercises/start'
import { buildConfig } from '../exercises/types'
import { Button, cx, ProgressBar, Segmented, Stepper } from '../ui/controls'
import { IconArrowRight, IconGear, IconPause, IconPlay, IconRedo, IconX } from '../ui/icons'
import { excerpt, STUDIES, studyById } from './catalog'
import { EMPTY_VIEW, GuidedController } from './controller'
import { CountIn } from './CountIn'
import { loadGuidedProgress, loadStudyOptions, normalizeOptions, saveGuidedResult, saveStudyOptions, type StudyOptions } from './progress'
import { GuidedScore, type BarRange } from './Score'

type Phase = 'ready' | 'opening' | 'running' | 'paused' | 'done' | 'error'
const LETTERS_KEY = 'guided-letters'

export function StudyScreen({ id }: { id: string }) {
  const study = studyById(id)!
  const [options, setOptions] = useState<StudyOptions | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [phase, setPhase] = useState<Phase>('ready')
  const [view, setView] = useState(EMPTY_VIEW)
  const [guide, setGuide] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** Letras nas cabeças das notas: ajuste único, guardado para todos os estudos. */
  const letters = useLiveQuery(async () => (await db.meta.get(LETTERS_KEY))?.value === true, [], false)
  const toggleLetters = () => void db.meta.put({ key: LETTERS_KEY, value: !letters }).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))
  const [error, setError] = useState('')
  const [mic, setMic] = useState<Microphone | null>(null)
  const [selection, setSelection] = useState<BarRange | null>(null)
  /** Trecho e ajustes da última prática, para o resultado e as sugestões. */
  const [last, setLast] = useState<{ options: StudyOptions; range: BarRange | null } | null>(null)
  const progress = useLiveQuery(async () => (await loadGuidedProgress())[study.id], [study.id])
  const controller = useRef<GuidedController | null>(null)
  const cleanup = useRef<() => void>(() => {})
  const generation = useRef(0)
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const next = STUDIES[STUDIES.indexOf(study) + 1]

  useEffect(() => {
    let cancelled = false
    window.scrollTo(0, 0)
    void Promise.all([loadStudyOptions(study), loadSettings()]).then(([o, s]) => {
      if (!cancelled) { setOptions(o); setSettings(s) }
    }).catch((e) => { if (!cancelled) { setError(String(e)); setPhase('error') } })
    return () => { cancelled = true; generation.current++; cleanup.current() }
  }, [study])

  useEffect(() => {
    if (phase === 'done') window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [phase])

  const start = async (chosen = options, range = selection) => {
    if (!chosen || !settings) return
    const practiced = range ? excerpt(study, range.from, range.to) : study
    setLast({ options: chosen, range })
    const run = ++generation.current
    cleanup.current()
    controller.current = null
    setMic(null)
    setView(EMPTY_VIEW)
    setError('')
    setPhase('opening')
    window.scrollTo(0, 0)
    let opened: Microphone | null = null
    let session: StudySession | null = null
    let saved = false
    let c: GuidedController | null = null
    const finishSession = (completed: boolean) => {
      if (saved || !session) return
      saved = true
      return session.finish(completed, chosen.tempo === 'metronome' ? { bpm: chosen.bpm } : {})
    }
    const release = () => {
      c?.dispose()
      opened?.close()
      void finishSession(false)?.catch(console.error)
    }
    cleanup.current = release
    try {
      if (!(await ensureAudioRunning())) {
        if (generation.current === run) setPhase('ready')
        return
      }
      if (generation.current !== run) return
      if (chosen.mode === 'mic') {
        opened = await Microphone.open(settings.audioDeviceId, settings.latencyMs)
        if (generation.current !== run) { opened.close(); return }
        const played = (i: number) => study.bars[i].flatMap((n) => n.note && (chosen.voice === 'both' || n.voice === chosen.voice) ? [n.note] : [])
        const pool = [...new Set(practiced.order.flatMap(played))]
        const config = { ...buildConfig('notes', { tempo: chosen.tempo, bpm: chosen.bpm }, 'solta'), pool, accidentals: pool.some((n) => /[#b]/.test(n)), guided: { id: study.id, title: study.title } }
        session = await StudySession.open(config, 'solta', config.accidentals)
        if (generation.current !== run) { release(); return }
        setMic(opened)
      }
      c = new GuidedController({ study: practiced, options: chosen, mic: opened, session, toleranceMs: settings.toleranceMs, onView: setView,
        onFinish: () => {
          opened?.close()
          setMic(null)
          const accuracy = c!.judge.attempts ? c!.judge.correct / c!.judge.attempts : undefined
          void Promise.all([finishSession(true), saveGuidedResult(study.id, chosen, accuracy, !!range)]).then(() => {
            if (generation.current === run) setPhase('done')
          }).catch((e) => { if (generation.current === run) { setError(`Não foi possível salvar: ${String(e)}`); setPhase('done') } })
        },
      })
      controller.current = c
      if (import.meta.env.DEV) (window as unknown as { __lambada: unknown }).__lambada = { controller: c, session }
      c.start()
      setPhase('running')
    } catch (e) {
      release()
      if (generation.current === run) { setError(e instanceof Error ? e.message : String(e)); setPhase('error') }
    }
  }

  const change = (patch: Partial<StudyOptions>): StudyOptions | null => {
    if (!options) return null
    const updated = normalizeOptions(study, { ...options, ...patch })
    setOptions(updated)
    void saveStudyOptions(study.id, updated).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))
    // Uma mudança de andamento reinicia com contagem, preservando a partitura.
    generation.current++
    cleanup.current()
    controller.current = null
    setMic(null)
    setView(EMPTY_VIEW)
    setPhase('ready')
    return updated
  }
  /** Muda o trecho; parado ou em pausa (para repetir só o que errou sem refazer tudo). */
  const choose = (range: BarRange | null) => {
    if (phase === 'running' || phase === 'opening') return
    setSelection(range)
    if (phase === 'done') { setView(EMPTY_VIEW); setPhase('ready') }
  }
  const clickBar = (index: number) => {
    if (!selection) return choose({ from: index, to: index })
    if (index >= selection.from && index <= selection.to) return choose(selection.from === selection.to ? null : { from: index, to: index })
    if (selection.from === selection.to) return choose({ from: Math.min(index, selection.from), to: Math.max(index, selection.to) })
    choose({ from: index, to: index })
  }
  const pause = () => {
    if (phaseRef.current === 'running') { controller.current?.pause(); setPhase('paused') }
    else if (phaseRef.current === 'paused') { controller.current?.resume(); setSelection(last?.range ?? null); setPhase('running') }
  }
  /** Volta ao início do trecho atual na mesma prática: o que veio antes continua valendo. */
  const rewind = (range: BarRange) => {
    if (phaseRef.current !== 'running' && phaseRef.current !== 'paused') return
    controller.current?.rewind(range)
    setPhase('running')
  }
  /** Fecha a prática e volta à página do estudo; dali, volta para onde se veio. */
  const close = () => {
    if (phase === 'running' || phase === 'paused' || phase === 'done') {
      generation.current++
      cleanup.current()
      controller.current = null
      setMic(null)
      setView(EMPTY_VIEW)
      setPhase('ready')
      return
    }
    goBack({ name: 'studies' })
  }
  const leave = () => navigate({ name: 'studies' })
  const active = phase === 'running' || phase === 'paused'
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)) return
      if (e.key === ' ' && (phase === 'running' || phase === 'paused')) { e.preventDefault(); pause() }
      if (e.key === 'Escape') { if (phase === 'running') pause(); else close() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const voiceName = { upper: 'voz de cima', bass: 'voz de baixo' } as const
  const sectionOf = (r: BarRange | null) => r && study.sections?.find((s) => s.from === r.from && s.to === r.to)
  const rangeName = (r: BarRange) => sectionOf(r)?.title ?? (r.from === r.to ? `compasso ${r.from + 1}` : `compassos ${r.from + 1}–${r.to + 1}`)
  const measured = last?.options.mode === 'mic' && view.attempts > 0
  const accuracy = measured ? view.correct / view.attempts : undefined
  // Compassos com erro, do primeiro ao último: o trecho a repetir.
  const wrongBars = [...new Set(Object.entries(view.review).filter(([, m]) => m !== 'ok').map(([k]) => Number(k.split('-')[0])))].sort((a, b) => a - b)
  // Acerto por parte (só as notas julgadas): mostra onde estão os erros.
  const parts = (study.sections ?? []).map((sec) => {
    const marks = Object.entries(view.review).filter(([k]) => { const bar = Number(k.split('-')[0]); return bar >= sec.from && bar <= sec.to })
    return { section: sec, ok: marks.filter(([, m]) => m === 'ok').length, total: marks.length }
  }).filter((p) => p.total > 0)
  const span = wrongBars.length ? { from: wrongBars[0], to: wrongBars[wrongBars.length - 1] } : null
  // Erros em mais de uma parte: repetir a pior parte, não um bloco quase do tamanho do estudo.
  const worst = parts.filter((p) => p.ok < p.total).sort((a, b) => a.ok / a.total - b.ok / b.total)[0]
  const trouble = span && worst && parts.filter((p) => p.ok < p.total).length > 1 ? { from: worst.section.from, to: worst.section.to } : span
  const again = (patch: Partial<StudyOptions>, range: BarRange | null) => {
    const updated = change(patch)
    setSelection(range)
    if (updated) void start(updated, range)
  }
  // Ações do fim: repetir onde errou, ou voltar ao estudo inteiro depois de um trecho. Andamento e voz ficam com o aluno.
  const suggestions: { label: string; run: () => void; primary?: boolean }[] = []
  if (phase === 'done' && last && accuracy !== undefined) {
    const { range } = last
    if (trouble && accuracy < 1 && !(range && trouble.from === range.from && trouble.to === range.to && accuracy >= 0.9))
      suggestions.push({ label: `repetir ${rangeName(trouble)}`, run: () => again({}, trouble), primary: accuracy < 0.9 })
    if (range) suggestions.push({ label: 'estudo inteiro', run: () => again({}, null), primary: accuracy >= 0.9 })
  }
  const done = phase === 'done' && last
  const pace = !done ? '' : last.options.tempo === 'metronome' ? `${last.options.bpm} bpm` : 'tempo livre'
  const verdict = !done ? '' : last.options.mode === 'listen' ? 'Escuta concluída'
    : accuracy !== undefined && accuracy >= 0.9 && !last.range && last.options.tempo === 'metronome' ? `Dominado a ${last.options.bpm} bpm`
    : `${last.range ? `${rangeName(last.range)} concluído` : 'Prática concluída'} · ${pace}${last.options.loops === 0 ? ` · ${view.lap} ${view.lap === 1 ? 'volta' : 'voltas'} em loop` : ''}`
  // Notas erradas, pela altura: quais notas ainda confundem.
  const missed = Object.entries(view.review).filter(([, m]) => m !== 'ok').reduce((acc, [key]) => {
    const [bar, i] = key.split('-').map(Number)
    const note = study.bars[bar]?.[i]?.note
    if (note) { const name = nameOctave(parseNote(note)); acc.set(name, (acc.get(name) ?? 0) + 1) }
    return acc
  }, new Map<string, number>())
  const missedList = [...missed].sort((a, b) => b[1] - a[1]).slice(0, 4)
  const nextFirst = !!done && !suggestions.some((x) => x.primary)
  // Em pausa, a partitura mostra tudo o que já foi tocado: os erros ficam à vista para escolher o trecho.
  const marks = phase === 'done' || phase === 'paused' ? view.review : active ? view.marks : {}
  const best = options && options.voice !== 'both' ? progress?.voices?.[options.voice] : progress
  /** Em pausa: o trecho escolhido, ou os compassos que já tiveram erro. */
  const retry = phase === 'paused' ? selection ?? trouble : null
  /** Ajustes: os mesmos antes e durante a prática; durante, a mudança recomeça na hora. */
  const adjust = (patch: Partial<StudyOptions>) => {
    const updated = change(patch)
    if (active && updated) void start(updated, selection ?? last?.range ?? null)
  }
  const controlsRow = options && <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Como praticar" value={options.mode} onChange={(mode) => adjust({ mode, ...(study.polyphonic && mode === 'mic' && options.mode !== 'mic' ? { tempo: 'free' as const } : {}) })} size="sm" options={[
          { value: 'mic' as const, label: 'Microfone' }, { value: 'practice' as const, label: 'Só metrônomo' }, { value: 'listen' as const, label: 'Ouvir' },
        ]} />
        {study.polyphonic && <Segmented label="Voz" value={options.voice} onChange={(voice) => adjust({ voice })} size="sm" options={[
          ...(options.mode !== 'mic' ? [{ value: 'both' as const, label: 'As duas' }] : []),
          { value: 'upper' as const, label: 'Voz de cima' }, { value: 'bass' as const, label: 'Voz de baixo' },
        ]} />}
        {options.mode === 'mic' && <Segmented label="Tempo" value={options.tempo} onChange={(tempo) => adjust({ tempo })} size="sm" options={[{ value: 'free', label: 'Livre' }, { value: 'metronome', label: 'No tempo' }]} />}
        <Segmented label="Voltas completas" value={String(options.loops)} onChange={(n) => adjust({ loops: Number(n) })} size="sm" options={[
          ...[1, 2, 4].map((n) => ({ value: String(n), label: `${n}×` })),
          { value: '0', label: <span title="Em loop: repete o trecho escolhido até você parar">∞ loop</span> },
        ]} />
        <button type="button" aria-pressed={letters} onClick={toggleLetters} title="A letra da nota (A–G) aparece na primeira vez que cada nota surge em cada linha"
          className={cx('rounded-lg px-3 py-2 text-xs hover:bg-surface hover:text-text', letters ? 'bg-surface text-text' : 'text-sub')}>letras nas notas</button>
        <button type="button" aria-pressed={guide} onClick={() => setGuide(!guide)} className="rounded-lg px-3 py-2 text-xs text-sub hover:bg-surface hover:text-text">{guide ? 'ocultar ajuda' : 'notas e posições'}</button>
      </div>
  return <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col gap-3 px-4 pb-6 sm:px-6">
    <header className="sticky top-0 z-10 -mx-4 flex flex-col gap-3 border-b border-line/50 bg-bg/95 px-4 py-4 backdrop-blur-sm sm:-mx-6 sm:px-6">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-sub">Estudo guiado · p. {study.page}{study.author && ` · ${study.author}`}</p>
          <h1 className="text-lg font-semibold">{study.title}{options && options.voice !== 'both' && <span className="font-normal text-sub"> · {voiceName[options.voice]}</span>}{selection && <span className="font-normal text-sub"> · {rangeName(selection)}</span>}</h1>
        </div>
        {options?.mode === 'mic' && view.attempts > 0 && phase !== 'done' && <span className="font-mono text-lg text-accent">{Math.round(view.correct / view.attempts * 100)}%</span>}
        <button type="button" onClick={close} aria-label={active || phase === 'done' ? 'Fechar a prática' : 'Voltar'} title={active || phase === 'done' ? 'Fechar a prática' : 'Voltar'} className="grid size-11 shrink-0 place-items-center rounded-lg text-sub hover:bg-surface"><IconX /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {active ? <Button variant="primary" onClick={pause}>{phase === 'paused' ? <IconPlay /> : <IconPause />}{phase === 'paused' ? 'continuar' : 'pausar'}</Button> : <Button variant="primary" onClick={() => void start()} disabled={!options || phase === 'opening'}><IconPlay />{phase === 'opening' ? 'preparando…' : phase === 'done' ? 'de novo' : options?.mode === 'listen' ? 'ouvir' : 'começar'}</Button>}
        {active && <Button onClick={() => void start()} aria-label="Reiniciar estudo" title="Recomeçar do início"><IconRedo /></Button>}
        {retry && <Button onClick={() => { const r = retry; setSelection(r); void start(options, r) }}>{selection ? 'praticar' : 'repetir'} {rangeName(retry)}</Button>}
        {phase === 'paused' && <span className="text-xs text-sub">{retry ? 'ou toque' : 'toque'} nos compassos para escolher um trecho</span>}
        {options && <Stepper label="BPM" value={options.bpm} min={30} max={200} step={5} format={(b) => `${b} bpm`} onChange={(bpm) => change({ bpm })} />}
        {!active && best?.bestBpm && <span className="text-xs text-sub">firme a {best.bestBpm} bpm</span>}
        {active && <button type="button" aria-pressed={settingsOpen} aria-label="Ajustes" title="Ajustes da prática" onClick={() => setSettingsOpen(!settingsOpen)} className={cx('grid size-10 place-items-center rounded-lg text-lg transition-colors duration-150', settingsOpen ? 'bg-surface-2 text-text' : 'text-sub hover:bg-surface hover:text-text')}><IconGear /></button>}
        {view.countIn && active && <CountIn count={view.countIn} />}
        {active && last?.options.loops === 0 && <Button onClick={() => controller.current?.stop()} title="Encerra o loop e mostra o resultado">parar</Button>}
        {active && !view.countIn && <span className="text-xs text-sub">{last?.options.loops === 0 && <>volta {view.lap}{view.lastLap !== null && <> · anterior <span className={cx('font-mono', view.lastLap >= 0.9 ? 'text-ok' : view.lastLap >= 0.6 ? 'text-accent' : 'text-err')}>{Math.round(view.lastLap * 100)}%</span></>} · </>}compasso {view.bar + 1}/{study.bars.length}</span>}
      </div>
      {active && settingsOpen && controlsRow}
      <ProgressBar value={view.progress} />
    </header>
    {!active && phase !== 'done' && <div className="flex flex-col gap-3">
      <p className="max-w-3xl text-sm leading-relaxed text-sub">{study.hint}</p>
      {study.form && <p className="text-xs text-sub">{study.form}</p>}
      {controlsRow}
      <p className="text-xs leading-relaxed text-sub">{study.polyphonic && options?.mode === 'mic' ? `O microfone confere só a ${voiceName[options.voice === 'bass' ? 'bass' : 'upper']} (a outra fica clara na pauta). Toque só ela; depois, a outra. Juntas, as duas vozes não recebem correção.` : study.polyphonic && options?.voice === 'both' ? 'Baixo e melodia soam juntos. Para receber correção pelo microfone, pratique uma voz de cada vez.' : options?.mode === 'mic' ? options.tempo === 'free' ? 'A pauta espera a nota certa, na oitava certa. O ritmo fica livre.' : 'Toque no pulso. O microfone confere a nota e o ataque; corda e dedos são indicações.' : options?.mode === 'listen' ? 'Ouça o exercício completo, incluindo as repetições.' : 'Toque acompanhando o cursor. A prática é registrada sem avaliação de acerto.'}</p>
    </div>}
    {!active && phase !== 'done' && <div className="flex flex-wrap items-center gap-2 text-xs text-sub">
      <span>Trecho:</span>
      <Segmented label="Trecho" size="sm" value={selection ? sectionOf(selection) ? `${selection.from}-${selection.to}` : 'custom' : 'all'}
        onChange={(v) => { if (v === 'all') choose(null); else if (v !== 'custom') { const [from, to] = v.split('-').map(Number); choose({ from, to }) } }}
        options={[{ value: 'all', label: 'tudo' }, ...(study.sections ?? []).map((s) => ({ value: `${s.from}-${s.to}`, label: s.title })),
          ...(selection && !sectionOf(selection) ? [{ value: 'custom', label: rangeName(selection) }] : [])]} />
      <span>ou toque nos compassos da partitura.</span>
    </div>}
    {error && <div role="alert" className="rounded-xl bg-surface p-4 text-sm">
      <p>{phase === 'error' && options?.mode === 'mic' ? 'Não foi possível abrir o microfone. Você pode tentar de novo ou praticar só com o metrônomo.' : 'Não foi possível concluir a operação.'}</p>
      <p className="mt-2 break-words text-xs text-sub">{error}</p>
      {phase === 'error' && <Button className="mt-3" onClick={() => void start()}>tentar de novo</Button>}
    </div>}
    {phase === 'done' && <section className="flex flex-col gap-4 rounded-xl border border-accent/40 bg-surface p-5" aria-label="Resultado do estudo">
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        {accuracy !== undefined && <div className="flex flex-col">
          <span className={cx('font-mono text-5xl font-semibold leading-none', accuracy >= 0.9 ? 'text-ok' : accuracy >= 0.6 ? 'text-accent' : 'text-err')}>{Math.round(accuracy * 100)}%</span>
          <span className="mt-2 text-sm text-sub">{view.correct} de {view.attempts} notas certas</span>
          {best?.bestAccuracy !== undefined && best.bestAccuracy > accuracy + 0.005 && <span className="text-xs text-sub">seu melhor: {Math.round(best.bestAccuracy * 100)}%</span>}
        </div>}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold">{verdict}</h2>
            {(missedList.length > 0 || view.timing || view.lastLap !== null) && <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">
              {missedList.length > 0 && <div className="flex gap-2"><dt className="text-sub">notas com erro</dt><dd>{missedList.map(([n, c]) => `${n}${c > 1 ? ` ×${c}` : ''}`).join(' · ')}</dd></div>}
              {last?.options.loops === 0 && view.lastLap !== null && <div className="flex gap-2"><dt className="text-sub">última volta completa</dt><dd>{Math.round(view.lastLap * 100)}%</dd></div>}
              {view.timing && <div className="flex gap-2"><dt className="text-sub">no pulso</dt><dd>±{view.timing.spread} ms{Math.abs(view.timing.mean) >= 15 ? ` · ${Math.abs(view.timing.mean)} ms ${view.timing.mean < 0 ? 'adiantado' : 'atrasado'}` : ' · sem tendência'}</dd></div>}
            </dl>}
          </div>
          {parts.length > 1 && <ul className="flex max-w-md flex-col gap-1.5" aria-label="Acerto por parte">
            {parts.map((p) => <li key={p.section.title} className="grid grid-cols-[8.5rem_1fr_3rem] items-center gap-3 text-xs">
              <span className={cx('truncate', p.ok < p.total ? 'text-text' : 'text-sub')}>{p.section.title}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-line"><span className={cx('block h-full rounded-full', p.ok === p.total ? 'bg-ok' : p.ok / p.total >= 0.6 ? 'bg-accent' : 'bg-err')} style={{ width: `${(p.ok / p.total) * 100}%` }} /></span>
              <span className="text-right font-mono text-sub">{p.ok}/{p.total}</span>
            </li>)}
          </ul>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {suggestions.map((s) => <Button key={s.label} variant={s.primary ? 'primary' : undefined} onClick={s.run}>{s.label}</Button>)}
        {next && <Button variant={nextFirst ? 'primary' : undefined} onClick={() => startGuidedStudy(next.id)}>próximo: {next.title} <IconArrowRight /></Button>}
        <Button variant="ghost" onClick={() => { setView(EMPTY_VIEW); setPhase('ready') }}>ajustes</Button>
      </div>
    </section>}
    <GuidedScore study={study} view={view} guide={guide} letters={letters} running={active} marks={marks} voice={options?.voice}
      selection={phase === 'running' ? null : selection} onBar={phase === 'running' ? undefined : clickBar}
      onSection={phase === 'running' ? undefined : (s) => choose(sectionOf(selection) === s ? null : { from: s.from, to: s.to })}
      onRestart={active ? rewind : undefined}
      focus={last?.range ?? null} below={active ? (mic ? 260 : 16) : 64} />
    {/* Retorno do microfone embaixo, com altura fixa: a partitura não pula quando a dica aparece. */}
    {options?.mode === 'mic' && active && <div className="grid min-h-40 items-start gap-2 sm:grid-cols-[1fr_minmax(0,20rem)]">
      <FeedbackLine fb={view.feedback} big />
      <div>{view.fret && <FretHint fret={view.fret} />}</div>
    </div>}
    {mic && <MicMeter mic={mic} />}
    {!active && <footer className="flex flex-wrap items-center justify-between gap-3 text-xs text-sub"><span>Iniciação ao violão · livro p. {study.page} / PDF p. {study.page - 2}</span><Button variant="ghost" onClick={leave}>todos os estudos</Button></footer>}
  </div>
}
