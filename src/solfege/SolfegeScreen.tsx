import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { goBack } from '../app/router'
import { ensureAudioRunning } from '../audio/clock'
import { Microphone } from '../audio/microphone'
import { SOLFEGE } from '../config'
import { db, loadSettings, type Settings } from '../db/db'
import { defaultSpelling, nameOctave } from '../domain/notes'
import { EMPTY_VIEW } from '../guided/controller'
import { GuidedScore, type Mark } from '../guided/Score'
import { Button, cx, Segmented, Stepper } from '../ui/controls'
import { IconMic, IconPause, IconPlay, IconRedo, IconSpeaker, IconX } from '../ui/icons'
import type { NoteResult } from './judge'
import { DEFAULT_PHRASE, DIRECTIONS, flat, generatePhrase, LEAPS, phraseStudy, SIZES, type PhraseOptions } from './phrases'
import { SolfegeRun, type RunView } from './run'

type Phase = 'ready' | 'opening' | 'listening' | 'singing' | 'done' | 'error'
interface Options extends PhraseOptions { bpm: number; tolerance: number; hold: number }
const DEFAULTS: Options = { ...DEFAULT_PHRASE, bpm: 72, tolerance: SOLFEGE.defaultTolerance, hold: SOLFEGE.hold }
const OPTIONS_KEY = 'solfege-options'
const LETTERS_KEY = 'guided-letters'

/** Nome com a oitava que soa: `nameOctave` espera a nota escrita (uma oitava acima do som). */
const nameOf = (midi: number) => nameOctave(defaultSpelling(Math.round(midi) + 12))
const signed = (cents: number) => {
  const c = Math.round(cents)
  return `${c > 0 ? '+' : c < 0 ? '−' : '±'}${Math.abs(c)} ¢`
}

export function SolfegeScreen() {
  const [options, setOptions] = useState<Options>(DEFAULTS)
  const [loaded, setLoaded] = useState(false)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [bars, setBars] = useState<number[][]>([])
  const [phase, setPhase] = useState<Phase>('ready')
  const [view, setView] = useState<RunView | null>(null)
  const [error, setError] = useState('')
  const letters = useLiveQuery(async () => (await db.meta.get(LETTERS_KEY))?.value === true, [], false)
  const run = useRef<SolfegeRun | null>(null)
  const mic = useRef<Microphone | null>(null)
  const generation = useRef(0)
  const phaseRef = useRef(phase)
  phaseRef.current = phase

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

  const release = () => {
    run.current?.dispose()
    run.current = null
    mic.current?.close()
    mic.current = null
  }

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

  const begin = async (withVoice: boolean) => {
    if (!settings || !targets.length) return
    const id = ++generation.current
    release()
    setView(null)
    setError('')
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
        targets, bpm: options.bpm, mic: mic.current, tolerance: options.tolerance, hold: options.hold,
        onView: (v) => { if (generation.current === id) { setView(v); setPhase(v.phase) } },
        onEnd: () => { if (generation.current === id) { mic.current?.close(); mic.current = null } },
      })
      run.current = r
      if (import.meta.env.DEV) (window as unknown as { __solfege: unknown }).__solfege = r
      setPhase('listening')
      r.start()
    } catch (e) {
      release()
      if (generation.current === id) { setError(e instanceof Error ? e.message : String(e)); setPhase('error') }
    }
  }

  const save = (next: Options) => void db.meta.put({ key: OPTIONS_KEY, value: next }).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))
  /** Ajustes da frase sorteiam outra; tolerância vale na hora, andamento na próxima vez. */
  const change = (patch: Partial<Options>) => {
    const next = { ...options, ...patch }
    setOptions(next)
    save(next)
    if (patch.tolerance !== undefined || patch.hold !== undefined) run.current?.setOptions({ tolerance: patch.tolerance, hold: patch.hold })
    if (patch.size || patch.direction || patch.leap) { stop(); setBars(generatePhrase(next)) }
  }
  const another = () => { stop(); setBars(generatePhrase(options)) }
  const toggleLetters = () => void db.meta.put({ key: LETTERS_KEY, value: !letters }).catch((e) => setError(`Não foi possível guardar o ajuste: ${String(e)}`))

  const close = () => (active || phase === 'done' || phase === 'error' ? stop() : goBack({ name: 'home' }))
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  // Posição da nota em foco na partitura e marcas de acerto.
  const where = (flatIndex: number) => {
    let left = flatIndex
    for (let b = 0; b < bars.length; b++) { if (left < bars[b].length) return { bar: b, i: left }; left -= bars[b].length }
    return { bar: 0, i: 0 }
  }
  const results: NoteResult[] = view?.results ?? []
  const marks = useMemo(() => {
    const out: Record<string, Mark> = {}
    results.forEach((r, k) => { const w = where(k); out[`${w.bar}-${w.i}`] = r.status === 'none' ? 'err' : r.status })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.length, bars])
  const focus = view && phase !== 'done' ? where(view.index) : { bar: 0, i: 0 }
  const scoreView = useMemo(() => ({ ...EMPTY_VIEW, bar: focus.bar, beat: focus.i }), [focus.bar, focus.i])
  const reached = results.filter((r) => r.status === 'ok').length
  const target = view && phase === 'singing' ? targets[view.index] : null

  return <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col gap-3 px-4 pb-6 sm:px-6">
    <header className="sticky top-0 z-10 -mx-4 flex flex-col gap-3 border-b border-line/50 bg-bg/95 px-4 py-4 backdrop-blur-sm sm:-mx-6 sm:px-6">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-sub">Solfejo · extensão {SOLFEGE.low}–{SOLFEGE.high}</p>
          <h1 className="text-lg font-semibold">{SIZES.find((s) => s.value === options.size)!.label}{options.size !== 'note' && <span className="font-normal text-sub"> · {DIRECTIONS.find((d) => d.value === options.direction)!.label.toLowerCase()}</span>}</h1>
        </div>
        {phase === 'singing' && <span className="font-mono text-lg text-accent">{reached}/{targets.length}</span>}
        <button type="button" onClick={close} aria-label={active || phase === 'done' || phase === 'error' ? 'Parar' : 'Voltar'} title={active || phase === 'done' || phase === 'error' ? 'Parar' : 'Voltar'} className="grid size-11 shrink-0 place-items-center rounded-lg text-sub hover:bg-surface"><IconX /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {phase === 'listening' && <span className="flex items-center gap-2 px-2 text-sm text-sub" role="status"><IconSpeaker /> ouça a frase…</span>}
        {phase === 'singing' && <>
          <Button variant="primary" onClick={() => run.current?.hearCurrent()} title="Toca de novo a nota que você está cantando"><IconSpeaker />ouvir a nota</Button>
          <Button onClick={() => run.current?.skip()} title="Passa para a próxima nota">pular nota</Button>
          <Button variant="ghost" onClick={stop}><IconPause />parar</Button>
        </>}
        {(phase === 'ready' || phase === 'opening' || phase === 'error') && <>
          <Button variant="primary" onClick={() => void begin(true)} disabled={!loaded || phase === 'opening'}><IconMic />{phase === 'opening' ? 'preparando…' : 'ouvir e cantar'}</Button>
          <Button onClick={() => void begin(false)} disabled={!loaded || phase === 'opening'}><IconPlay />só ouvir</Button>
          <Button variant="ghost" onClick={another} disabled={!loaded}><IconRedo />outra frase</Button>
        </>}
        {phase === 'done' && <>
          <Button variant="primary" onClick={() => void begin(true)}><IconRedo />de novo</Button>
          <Button onClick={another}>outra frase</Button>
        </>}
      </div>
    </header>

    <div className="flex flex-wrap items-center gap-3">
      <Segmented label="Tamanho" size="sm" value={options.size} onChange={(size) => change({ size })} options={SIZES.map((s) => ({ value: s.value, label: s.label }))} />
      {options.size !== 'note' && <Segmented label="Direção" size="sm" value={options.direction} onChange={(direction) => change({ direction })} options={DIRECTIONS} />}
      {options.size !== 'note' && <Segmented label="Saltos" size="sm" value={options.leap} onChange={(leap) => change({ leap })} options={LEAPS} />}
      <Segmented label="Tolerância" size="sm" value={String(options.tolerance)} onChange={(v) => change({ tolerance: Number(v) })} options={SOLFEGE.tolerances.map((t) => ({ value: String(t), label: `±${t} ¢` }))} />
      <Segmented label="Sustentação" size="sm" value={String(options.hold)} onChange={(v) => change({ hold: Number(v) })} options={SOLFEGE.holds.map((h) => ({ value: String(h), label: `${String(h).replace('.', ',')} s` }))} />
      {options.size !== 'note' && <Stepper label="BPM" value={options.bpm} min={40} max={120} step={4} format={(b) => `${b} bpm`} onChange={(bpm) => change({ bpm })} />}
      <button type="button" aria-pressed={letters} onClick={toggleLetters} title="A letra da nota (A–G) aparece na primeira vez que cada nota surge"
        className={cx('rounded-lg px-3 py-2 text-xs hover:bg-surface hover:text-text', letters ? 'bg-surface text-text' : 'text-sub')}>letras nas notas</button>
    </div>

    {phase === 'ready' && <p className="max-w-3xl text-xs leading-relaxed text-sub">O piano toca a frase; depois você canta cada nota, na ordem, e o app confere se a altura bate. Cada nota só vale se você sustentar a altura certa por {String(options.hold).replace('.', ',')} s seguidos; sair dela zera a contagem. Pela pauta, o som é uma oitava abaixo do escrito (como no violão).</p>}

    {error && <div role="alert" className="rounded-xl bg-surface p-4 text-sm">
      <p>{phase === 'error' ? 'Não foi possível abrir o microfone. Você pode tentar de novo ou só ouvir a frase.' : 'Não foi possível concluir a operação.'}</p>
      <p className="mt-2 break-words text-xs text-sub">{error}</p>
    </div>}

    {phase === 'done' && view && <section className="flex flex-col gap-4 rounded-xl border border-accent/40 bg-surface p-5" aria-label="Resultado do solfejo">
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <div className="flex flex-col">
          <span className={cx('font-mono text-5xl font-semibold leading-none', reached === targets.length ? 'text-ok' : reached / targets.length >= 0.6 ? 'text-accent' : 'text-err')}>{reached}/{targets.length}</span>
          <span className="mt-2 text-sm text-sub">{targets.length === 1 ? 'nota' : 'notas'} alcançada{reached === 1 ? '' : 's'} · tolerância ±{options.tolerance} ¢</span>
        </div>
        <ul className="flex min-w-0 flex-1 flex-col gap-1 text-sm" aria-label="Nota a nota">
          {results.map((r, i) => <li key={i} className="grid grid-cols-[1.5rem_3.5rem_1fr] items-baseline gap-3">
            <span className="text-right font-mono text-xs text-sub">{i + 1}</span>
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
    </section>}

    <GuidedScore study={study} view={scoreView} guide={false} letters={letters} running={active} marks={marks} selection={null}
      focus={null} below={phase === 'singing' ? 230 : 64} />

    {phase === 'singing' && target !== null && <LivePitch target={target} live={view?.live ?? null} tolerance={options.tolerance} hold={view?.hold ?? 0} last={view?.last ?? null} />}
  </div>
}

/** Nota cantada agora contra a pedida: nome, desvio, régua de ±1 semitom com a tolerância e a barra de sustentação. */
function LivePitch({ target, live, tolerance, hold, last }: { target: number; live: number | null; tolerance: number; hold: number; last: NoteResult | null }) {
  const diff = live === null ? null : (live - target) * 100
  const within = diff !== null && Math.abs(diff) <= tolerance
  const nearest = live === null ? null : Math.round(live)
  const x = diff === null ? 50 : Math.max(2, Math.min(98, 50 + diff / 4))
  return <div className="grid min-h-44 items-start gap-4 sm:grid-cols-[minmax(0,14rem)_1fr]" aria-live="off">
    <div className="flex flex-col gap-1">
      <span className="text-xs text-sub">pedida</span>
      <span className="font-mono text-2xl font-semibold">{nameOf(target)}</span>
      <span className="mt-2 text-xs text-sub">você</span>
      <span className={cx('font-mono text-4xl font-semibold leading-none', live === null ? 'text-sub/40' : within ? 'text-ok' : 'text-err')}>{nearest === null ? '—' : nameOf(nearest)}</span>
      <span className="font-mono text-sm text-sub">{diff === null ? 'cante a nota' : `${signed(diff)} da pedida`}</span>
    </div>
    <div className="flex flex-col gap-2 pt-2">
      {last && <p role="status" className={cx('rounded-lg bg-surface px-4 py-3 text-lg font-semibold', last.status === 'ok' ? 'text-ok' : last.status === 'oct' ? 'text-oct' : 'text-err')}>
        {nameOf(last.target)} · {last.status === 'ok' ? `alcançou ${signed(last.cents!)}` : last.status === 'oct' ? `cantou ${nameOf(last.sung!)}, oitava diferente` : last.status === 'err' ? `cantou ${nameOf(last.sung!)} ${signed(last.cents!)}` : 'não ouvi'}
      </p>}
      <div className={cx('flex flex-col gap-2', last && 'opacity-40')}>
        <div className="relative h-10 w-full max-w-xl rounded-lg bg-surface" role="img" aria-label="Altura cantada em relação à pedida">
          <div className="absolute inset-y-0 rounded bg-ok/20" style={{ left: `${50 - tolerance / 4}%`, width: `${tolerance / 2}%` }} />
          <div className="absolute inset-y-1 left-1/2 w-0.5 -translate-x-1/2 bg-sub/60" />
          {diff !== null && <div className={cx('absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[left] duration-100', within ? 'bg-ok' : 'bg-err')} style={{ left: `${x}%` }} />}
        </div>
        <div className="flex max-w-xl justify-between font-mono text-[10px] text-sub"><span>−100 ¢</span><span>pedida</span><span>+100 ¢</span></div>
        <div className="flex max-w-xl items-center gap-3">
          <span className="w-20 text-xs text-sub">sustentar</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Sustentação da nota" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(hold * 100)}>
            <div className="h-full rounded-full bg-ok transition-[width] duration-100" style={{ width: `${hold * 100}%` }} />
          </div>
        </div>
      </div>
    </div>
  </div>
}
