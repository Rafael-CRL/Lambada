import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { goBack } from '../app/router'
import { ensureAudioRunning } from '../audio/clock'
import { Microphone } from '../audio/microphone'
import { playNote } from '../audio/synth'
import { SOLFEGE } from '../config'
import { db, loadSettings, type Settings } from '../db/db'
import { defaultSpelling, nameOctave } from '../domain/notes'
import { EMPTY_VIEW } from '../guided/controller'
import { GuidedScore, type Mark } from '../guided/Score'
import { Button, cx, Kbd, Segmented, Stepper } from '../ui/controls'
import { IconGear, IconMic, IconPlay, IconRedo, IconSpeaker, IconX } from '../ui/icons'
import type { NoteResult } from './judge'
import { DEFAULT_PHRASE, flat, generatePhrase, phraseStudy, PRESETS, presetOf, SIZES, type PhraseOptions } from './phrases'
import { PitchTrace } from './PitchTrace'
import { SolfegeRun, type RunView } from './run'

type Phase = 'ready' | 'opening' | 'listening' | 'singing' | 'done' | 'error'
interface Options extends PhraseOptions { bpm: number; tolerance: number; hold: number }
const DEFAULTS: Options = { ...DEFAULT_PHRASE, bpm: 72, tolerance: SOLFEGE.defaultTolerance, hold: SOLFEGE.hold }
const OPTIONS_KEY = 'solfege-options'
const LETTERS_KEY = 'guided-letters'
const STEPS = ['Ouvir', 'Cantar', 'Resultado'] as const

/** Nome com a oitava que soa: `nameOctave` espera a nota escrita (uma oitava acima do som). */
const nameOf = (midi: number) => nameOctave(defaultSpelling(Math.round(midi) + 12))
const signed = (cents: number) => {
  const c = Math.round(cents)
  return `${c > 0 ? '+' : c < 0 ? '−' : '±'}${Math.abs(c)} ¢`
}
const seconds = (s: number) => `${String(s).replace('.', ',')} s`
/** Tira o foco do botão clicado: os atalhos de teclado voltam a valer. */
const act = (fn: () => void) => (e: MouseEvent<HTMLElement>) => { e.currentTarget.blur(); fn() }
const chunk = (notes: number[]): number[][] => Array.from({ length: Math.ceil(notes.length / 4) }, (_, i) => notes.slice(i * 4, i * 4 + 4))

export function SolfegeScreen() {
  const [options, setOptions] = useState<Options>(DEFAULTS)
  const [loaded, setLoaded] = useState(false)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [bars, setBars] = useState<number[][]>([])
  /** treino só das notas que errou, em vez de uma frase sorteada */
  const [drill, setDrill] = useState(false)
  const [phase, setPhase] = useState<Phase>('ready')
  const [view, setView] = useState<RunView | null>(null)
  const [error, setError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [adjusting, setAdjusting] = useState(false)
  const letters = useLiveQuery(async () => (await db.meta.get(LETTERS_KEY))?.value === true, [], false)
  const run = useRef<SolfegeRun | null>(null)
  const [activeRun, setActiveRun] = useState<SolfegeRun | null>(null)
  const mic = useRef<Microphone | null>(null)
  const generation = useRef(0)
  const popover = useRef<HTMLDivElement>(null)

  const release = () => {
    run.current?.dispose()
    run.current = null
    setActiveRun(null)
    mic.current?.close()
    mic.current = null
  }

  useEffect(() => {
    let cancelled = false
    window.scrollTo(0, 0)
    void Promise.all([db.meta.get(OPTIONS_KEY), loadSettings()]).then(([rec, s]) => {
      if (cancelled) return
      const saved = { ...DEFAULTS, ...((rec?.value as Partial<Options>) ?? {}) }
      setOptions(saved)
      setBars(generatePhrase(saved))
      setSettings(s)
      setLoaded(true)
    }).catch((e) => { if (!cancelled) { setError(String(e)); setPhase('error') } })
    return () => { cancelled = true; generation.current++; release() }
  }, [])

  const study = useMemo(() => phraseStudy(bars.length ? bars : [[40]]), [bars])
  const targets = useMemo(() => flat(bars), [bars])
  const active = phase === 'listening' || phase === 'singing'

  /** Para a tentativa em curso e volta ao estado de partida. */
  const stop = () => {
    generation.current++
    release()
    setView(null)
    setError('')
    setPhase('ready')
  }

  const begin = async (withVoice: boolean, phrase: number[][] = bars) => {
    const notes = flat(phrase)
    if (!settings || !notes.length) return
    const id = ++generation.current
    release()
    setView(null)
    setError('')
    setAdjusting(false)
    setSettingsOpen(false)
    setPhase('opening')
    window.scrollTo(0, 0)
    try {
      if (!(await ensureAudioRunning())) { if (generation.current === id) setPhase('ready'); return }
      if (generation.current !== id) return
      if (withVoice) {
        const opened = await Microphone.open(settings.audioDeviceId, settings.latencyMs)
        if (generation.current !== id) { opened.close(); return }
        mic.current = opened
      }
      const r = new SolfegeRun({
        targets: notes, bpm: options.bpm, mic: mic.current, tolerance: options.tolerance, hold: options.hold,
        onView: (v) => { if (generation.current === id) { setView(v); setPhase(v.phase) } },
        onEnd: () => { if (generation.current === id) { mic.current?.close(); mic.current = null } },
      })
      run.current = r
      setActiveRun(r)
      if (import.meta.env.DEV) (window as unknown as { __solfege: unknown }).__solfege = r
      setPhase('listening')
      r.start()
    } catch (e) {
      release()
      if (generation.current === id) { setError(e instanceof Error ? e.message : String(e)); setPhase('error') }
    }
  }

  const save = (next: Options) => void db.meta.put({ key: OPTIONS_KEY, value: next }).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))
  /** Escolher outra frase sorteia outra; sustentação e margem valem na hora, o piano na próxima vez. */
  const change = (patch: Partial<Options>) => {
    const next = { ...options, ...patch }
    setOptions(next)
    save(next)
    if (patch.tolerance !== undefined || patch.hold !== undefined) run.current?.setOptions({ tolerance: patch.tolerance, hold: patch.hold })
    if (patch.size || patch.direction || patch.leap) { stop(); setDrill(false); setBars(generatePhrase(next)) }
  }
  const another = (sing = false) => {
    const phrase = generatePhrase(options)
    stop()
    setDrill(false)
    setBars(phrase)
    if (sing) void begin(true, phrase)
  }
  const toggleLetters = () => void db.meta.put({ key: LETTERS_KEY, value: !letters }).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))

  const results: NoteResult[] = view?.results ?? []
  const reached = results.filter((r) => r.status === 'ok').length
  const missed = results.filter((r) => r.status !== 'ok').map((r) => r.target)
  const allReached = phase === 'done' && missed.length === 0
  const trainMissed = () => {
    const phrase = chunk(missed)
    stop()
    setDrill(true)
    setBars(phrase)
    void begin(true, phrase)
  }

  /** A ação principal de cada estado, também no Espaço. */
  const primary = () => {
    if (phase === 'ready' || phase === 'error') void begin(true)
    else if (phase === 'singing') run.current?.skip()
    else if (phase === 'done') (allReached ? another(true) : void begin(true))
  }
  const hear = () => (phase === 'singing' ? run.current?.hearCurrent() : phase === 'ready' || phase === 'done' ? void begin(false) : undefined)
  const close = () => {
    if (settingsOpen) return setSettingsOpen(false)
    if (active || phase === 'done' || phase === 'error') return stop()
    goBack({ name: 'home' })
  }

  const handlers = useRef({ primary, hear, close, another })
  handlers.current = { primary, hear, close, another }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const h = handlers.current
      if (e.key === 'Escape') { h.close(); return }
      if (e.target instanceof HTMLElement && e.target.tagName === 'BUTTON') return
      if (e.key === ' ') { e.preventDefault(); h.primary() }
      else if (e.key === 'h' || e.key === 'H') h.hear()
      else if (e.key === 'n' || e.key === 'N') h.another()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => {
    if (!settingsOpen) return
    const onDown = (e: PointerEvent) => { if (!popover.current?.contains(e.target as Node)) setSettingsOpen(false) }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [settingsOpen])

  // Posição da nota em foco na partitura e marcas de acerto.
  const where = (flatIndex: number) => {
    let left = flatIndex
    for (let b = 0; b < bars.length; b++) { if (left < bars[b].length) return { bar: b, i: left }; left -= bars[b].length }
    return { bar: 0, i: 0 }
  }
  const marks = useMemo(() => {
    const out: Record<string, Mark> = {}
    results.forEach((r, k) => { const w = where(k); out[`${w.bar}-${w.i}`] = r.status === 'none' ? 'err' : r.status })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.length, bars])
  const focus = view && phase !== 'done' ? where(view.index) : { bar: 0, i: 0 }
  const scoreView = useMemo(() => ({ ...EMPTY_VIEW, bar: focus.bar, beat: focus.i }), [focus.bar, focus.i])
  const step = phase === 'listening' ? 0 : phase === 'singing' ? 1 : phase === 'done' ? 2 : -1
  const preset = presetOf(options)
  const size = SIZES.find((s) => s.value === options.size)!
  const summary = drill ? 'Só as que errei' : `${size.label}${options.size === 'note' ? '' : ` · ${preset?.label ?? 'personalizado'}`}`
  const showControls = !active && phase !== 'opening' || adjusting
  const target = view && phase === 'singing' ? targets[Math.min(view.index, targets.length - 1)] : null

  return <div className="mx-auto flex min-h-dvh w-full max-w-4xl flex-col gap-4 px-4 pb-8 sm:px-6">
    <header className="flex items-center gap-2 py-4">
      <div className="min-w-0 flex-1">
        <h1 className="text-lg font-semibold">Solfejo</h1>
        <p className="text-xs text-sub">extensão {SOLFEGE.low}–{SOLFEGE.high}</p>
      </div>
      <div ref={popover} className="relative">
        <button type="button" aria-label="Ajustes" title="Ajustes" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}
          className={cx('grid size-11 place-items-center rounded-lg text-lg transition-colors duration-150', settingsOpen ? 'bg-surface-2 text-text' : 'text-sub hover:bg-surface hover:text-text')}><IconGear /></button>
        {settingsOpen && <div className="absolute right-0 top-full z-30 mt-2 flex w-max max-w-[calc(100vw-2rem)] animate-fade-in flex-col gap-4 rounded-xl border border-line/60 bg-surface p-4 shadow-xl shadow-black/20">
          <Field label="Segurar cada nota" hint="Sair da altura zera a contagem.">
            <Segmented label="Segurar cada nota" size="sm" value={String(options.hold)} onChange={(v) => change({ hold: Number(v) })} options={SOLFEGE.holds.map((h) => ({ value: String(h), label: seconds(h) }))} />
          </Field>
          <Field label="Margem de afinação" hint={options.tolerance === 50 ? 'até meio tom de folga' : 'afinação justa'}>
            <Segmented label="Margem de afinação" size="sm" value={String(options.tolerance)} onChange={(v) => change({ tolerance: Number(v) })} options={SOLFEGE.tolerances.map((t) => ({ value: String(t), label: t === 50 ? `larga ±${t} ¢` : `justa ±${t} ¢` }))} />
          </Field>
          {options.size !== 'note' && <Field label="Velocidade do piano">
            <Stepper label="Velocidade do piano" value={options.bpm} min={40} max={120} step={4} format={(b) => `${b} bpm`} onChange={(bpm) => change({ bpm })} />
          </Field>}
          <button type="button" aria-pressed={letters} onClick={toggleLetters} className="flex items-center justify-between gap-6 rounded-lg px-1 py-1 text-left text-sm">
            <span>Letras nas notas <span className="block text-xs text-sub">A–G dentro da cabeça da nota</span></span>
            <span className={cx('rounded-md px-2 py-1 text-xs font-medium', letters ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-sub')}>{letters ? 'ligadas' : 'desligadas'}</span>
          </button>
        </div>}
      </div>
      <button type="button" onClick={act(close)} aria-label={active || phase === 'done' || phase === 'error' ? 'Parar' : 'Voltar'} title={active || phase === 'done' || phase === 'error' ? 'Parar (Esc)' : 'Voltar (Esc)'} className="grid size-11 shrink-0 place-items-center rounded-lg text-sub hover:bg-surface hover:text-text"><IconX /></button>
    </header>

    {/* O que praticar: só o essencial; durante o canto vira um resumo */}
    {showControls
      ? <section aria-label="O que praticar" className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Field label="Tamanho"><Segmented label="Tamanho" value={options.size} onChange={(s) => change({ size: s })} options={SIZES.map((s) => ({ value: s.value, label: s.label }))} /></Field>
        {options.size !== 'note' && <Field label="Tipo de frase" hint={preset?.hint}>
          <Segmented label="Tipo de frase" value={preset?.id ?? ''} onChange={(id) => { const p = PRESETS.find((x) => x.id === id)!; change({ direction: p.direction, leap: p.leap }) }} options={PRESETS.map((p) => ({ value: p.id, label: p.label }))} />
        </Field>}
      </section>
      : <button type="button" onClick={() => setAdjusting(true)} className="flex w-fit items-center gap-2 rounded-lg px-3 py-2 text-sm text-sub hover:bg-surface hover:text-text" title="Mudar o que praticar (recomeça)">
        <span className="text-text">{summary}</span> · mudar
      </button>}

    {/* Onde estou: ouvir → cantar → resultado */}
    <ol className="flex items-center gap-2 text-xs" aria-label="Etapas">
      {STEPS.map((label, i) => <li key={label} aria-current={step === i ? 'step' : undefined} className="flex items-center gap-2">
        {i > 0 && <span className="h-px w-6 bg-line" aria-hidden="true" />}
        <span className={cx('rounded-full px-3 py-1 transition-colors duration-150', step === i ? 'bg-accent font-semibold text-accent-ink' : step > i ? 'text-ok' : 'text-sub')}>{step > i ? '✓ ' : ''}{label}</span>
      </li>)}
      {phase === 'singing' && <span className="ml-auto font-mono text-sm text-accent" aria-label={`${reached} notas alcançadas de ${targets.length}`}>{reached}/{targets.length}</span>}
    </ol>

    <GuidedScore study={study} view={scoreView} guide={false} letters={letters} running={active} marks={marks} selection={null} focus={null} below={400} />

    {error && <div role="alert" className="rounded-xl bg-surface p-4 text-sm">
      <p>{phase === 'error' ? 'Não foi possível abrir o microfone. Confira a permissão do navegador e tente de novo, ou use "só ouvir".' : 'Não foi possível concluir a operação.'}</p>
      <p className="mt-2 break-words text-xs text-sub">{error}</p>
    </div>}

    {/* Área de baixo, com altura própria para a tela não pular entre os estados */}
    <section className="flex min-h-[18rem] flex-col gap-3" aria-live="polite">
      {(phase === 'ready' || phase === 'error' || phase === 'opening') && <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-xl bg-surface/50 p-6 text-center">
        <p className="text-sm text-sub">{phase === 'opening' ? 'Abrindo o microfone…' : 'O piano toca a frase. Depois você canta cada nota e segura até a barra encher.'}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" className="min-h-12 px-6 text-base" onClick={act(() => void begin(true))} disabled={!loaded || phase === 'opening'}><IconMic />Ouvir e cantar <Kbd>Espaço</Kbd></Button>
          <Button onClick={act(() => void begin(false))} disabled={!loaded || phase === 'opening'}><IconPlay />Só ouvir <Kbd>H</Kbd></Button>
          <Button variant="ghost" onClick={act(() => another())} disabled={!loaded}><IconRedo />Outra frase <Kbd>N</Kbd></Button>
        </div>
      </div>}

      {phase === 'listening' && <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl bg-surface/50 p-6 text-center" role="status">
        <IconSpeaker className="text-3xl text-accent" />
        <p className="text-lg font-semibold">Ouça a frase</p>
        <p className="text-sm text-sub">Acompanhe pela pauta. Quando acabar, é a sua vez.</p>
        <Button variant="ghost" onClick={act(stop)}>parar</Button>
      </div>}

      {phase === 'singing' && target !== null && activeRun && <>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm"><span className="text-sub">Cante </span><span className="font-mono text-2xl font-semibold">{nameOf(target)}</span> <span className="text-sub">e segure por {seconds(options.hold)}</span></p>
          <p className="font-mono text-sm text-sub" aria-live="off">{view?.live == null ? 'cante a nota' : `${nameOf(view.live)} · ${signed((view.live - target) * 100)}`}</p>
        </div>
        <div className="relative overflow-hidden rounded-xl bg-surface">
          <PitchTrace run={activeRun} />
          {view?.last && <p role="status" className={cx('absolute inset-x-3 top-3 rounded-lg bg-bg/90 px-4 py-3 text-lg font-semibold shadow-lg', view.last.status === 'ok' ? 'text-ok' : view.last.status === 'oct' ? 'text-oct' : 'text-err')}>
            {nameOf(view.last.target)} · {view.last.status === 'ok' ? `alcançou ${signed(view.last.cents!)}` : view.last.status === 'oct' ? `cantou ${nameOf(view.last.sung!)}, oitava diferente` : view.last.status === 'err' ? `cantou ${nameOf(view.last.sung!)} ${signed(view.last.cents!)}` : 'não ouvi'}
          </p>}
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Sustentação da nota" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((view?.hold ?? 0) * 100)}>
          <div className="h-full rounded-full bg-ok transition-[width] duration-100" style={{ width: `${(view?.hold ?? 0) * 100}%` }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={act(() => run.current?.hearCurrent())} title="Toca de novo a nota pedida"><IconSpeaker />Ouvir a nota <Kbd>H</Kbd></Button>
          <Button onClick={act(() => run.current?.skip())} title="Passa para a próxima nota">Pular <Kbd>Espaço</Kbd></Button>
          <Button variant="ghost" onClick={act(stop)}>Parar <Kbd>Esc</Kbd></Button>
        </div>
      </>}

      {phase === 'done' && view && <div className="flex flex-col gap-4 rounded-xl border border-accent/40 bg-surface p-5" aria-label="Resultado do solfejo">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <div className="flex flex-col">
            <span className={cx('font-mono text-5xl font-semibold leading-none', allReached ? 'text-ok' : reached / targets.length >= 0.6 ? 'text-accent' : 'text-err')}>{reached}/{targets.length}</span>
            <span className="mt-2 text-sm text-sub">{targets.length === 1 ? 'nota alcançada' : 'notas alcançadas'}</span>
            <span className="text-xs text-sub">sustentando {seconds(options.hold)} · ±{options.tolerance} ¢</span>
          </div>
          <ul className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm" aria-label="Nota a nota">
            {results.map((r, i) => <li key={i} className="grid grid-cols-[2.25rem_3.5rem_1fr] items-center gap-2">
              <button type="button" onClick={() => playNote(r.target, 'piano', 0.85)} aria-label={`Ouvir ${nameOf(r.target)}`} title={`Ouvir ${nameOf(r.target)}`} className="grid size-9 place-items-center rounded-lg text-sub hover:bg-surface-2 hover:text-text"><IconPlay /></button>
              <span className="font-mono">{nameOf(r.target)}</span>
              <span className={cx(r.status === 'ok' ? 'text-ok' : r.status === 'oct' ? 'text-oct' : 'text-err')}>
                {r.status === 'ok' && <>alcançou · {signed(r.cents!)}</>}
                {r.status === 'oct' && <>cantou {nameOf(r.sung!)} · oitava diferente</>}
                {r.status === 'err' && <>cantou {nameOf(r.sung!)} · {signed(r.cents!)}</>}
                {r.status === 'none' && <>não ouvi</>}
              </span>
            </li>)}
          </ul>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {allReached
            ? <>
              <Button variant="primary" onClick={act(() => another(true))}>Próxima frase <Kbd>Espaço</Kbd></Button>
              <Button onClick={act(() => void begin(true))}><IconRedo />Repetir esta</Button>
            </>
            : <>
              <Button variant="primary" onClick={act(() => void begin(true))}><IconRedo />Repetir esta <Kbd>Espaço</Kbd></Button>
              {targets.length > 1 && missed.length < targets.length && <Button onClick={act(trainMissed)}>Só as que errei ({missed.length})</Button>}
              <Button onClick={act(() => another(true))}>Outra frase</Button>
            </>}
          <Button variant="ghost" onClick={act(() => void begin(false))}><IconSpeaker />Ouvir de novo <Kbd>H</Kbd></Button>
        </div>
      </div>}
    </section>
  </div>
}

/** Rótulo visível acima de um controle, com uma linha de apoio. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1.5">
    <span className="text-xs font-medium text-sub">{label}</span>
    {children}
    {hint && <span className="text-xs text-sub/80">{hint}</span>}
  </div>
}
