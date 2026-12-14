import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { midiOf, nameOctave, parseNote } from '../domain/notes'
import { displayPosition } from '../domain/scales'
import { staffStep } from '../domain/staff'
import { barlineShapes, clefShape, naturalStemEnd, NOTEHEAD_W, noteShapes, restShapes, staffLines, timeSigShapes, yOfStep, type Shape } from '../staff/geometry'
import { ShapeView } from '../staff/StaffSvg'
import { cx } from '../ui/controls'
import type { Section, Study, WrittenNote } from './catalog'
import type { GuidedView } from './controller'
import type { StudyVoice } from './progress'
import { BAR_PAD, firstRow, HEADER, scoreLayout, TIMESIG } from './pages'

/** Letra da nota (A–G) e a altura sem acidente: a mesma nota na mesma linha só leva letra na primeira vez. */
const letterOf = (note: string) => note[0]
const pitchKey = (note: string) => note[0] + note.slice(-1)

export type Mark = GuidedView['marks'][string]
export interface BarRange { from: number; to: number }

/** Pulsos que um compasso ocupa na linha: a semibreve sozinha ocupa um. */
function weight(study: Study, bar: WrittenNote[]): number {
  return Math.max(1, Math.min(study.meter, Math.max(...bar.map((n) => n.beat)) + 1))
}

function shapesOf(n: WrittenNote, step: number, stem: { up: boolean; toY: number }, beamTo?: number): Shape[] {
  // Pausa de uma voz sai do caminho da outra: a de cima sobe, a do baixo desce.
  if (!n.note) return restShapes(n.figure === 'dotted-half' ? 'whole' : n.figure)
    .map((r) => r.k === 'glyph' && n.voice ? { ...r, y: r.y + (n.voice === 'upper' ? -20 : 20) } : r)
  return noteShapes(parseNote(n.note), { figure: n.figure, natural: n.natural,
    up: n.voice ? n.voice === 'upper' : undefined,
    ...(n.figure === 'eighth' ? { stem, beamTo: beamTo === undefined ? undefined : beamTo * step } : {}) })
}

/** Colcheias de um compasso: hastes na mesma direção e barra na mesma altura. */
function beaming(notes: WrittenNote[]) {
  const arpeggio = notes.some((n) => n.voice === 'bass') && notes.some((n) => n.beat === 0.5)
  const beamNotes = notes.filter((n) => n.note && (n.figure === 'eighth' || (arpeggio && n.voice === 'bass')))
  const stem = { up: true, toY: beamNotes.length ? Math.min(...beamNotes.map((n) => naturalStemEnd(parseNote(n.note!), true))) : 0 }
  const beamTo = (n: WrittenNote) => { const next = beamNotes[beamNotes.indexOf(n) + 1]; return next ? next.beat - n.beat : undefined }
  return { arpeggio, beamNotes, stem, beamTo }
}

/** Faixa vertical da partitura inteira, para todas as linhas terem a mesma altura. */
function extents(study: Study, guide: boolean) {
  let min = 28
  let max = 100
  for (const bar of study.bars) {
    const { stem, beamTo } = beaming(bar)
    for (const n of bar) for (const s of shapesOf(n, 30, stem, beamTo(n))) {
      const [a, b] = s.k === 'glyph' ? [s.y - (s.part === 'acc' || s.part === 'rest' ? 16 : 6), s.y + (s.part === 'acc' || s.part === 'rest' ? 10 : 6)] : [Math.min(s.y1, s.y2), Math.max(s.y1, s.y2)]
      min = Math.min(min, a)
      max = Math.max(max, b)
    }
  }
  const fingers = guide && study.bars.some((b) => b.some((n) => n.finger))
  const top = min - 8 - (fingers ? 14 : 0) - 14 // faixa dos números de compasso
  const bottom = max + 6 + (guide ? 22 : 0)
  return { top, bottom, noteTop: min, noteBottom: max, fingers }
}

/** Cabeça um pouco maior, com a letra dentro: cheia (semínima, colcheia) ou vazada (mínima, semibreve). */
function LetterHead({ y, hollow, letter }: { y: number; hollow: boolean; letter: string }) {
  const cx0 = NOTEHEAD_W / 2
  return <g className={cx('note-letter', hollow && 'is-hollow')}>
    <ellipse cx={cx0} cy={y} rx={7.4} ry={5.9} transform={`rotate(-18 ${cx0} ${y})`} />
    <text x={cx0} y={y + 3.6} textAnchor="middle">{letter}</text>
  </g>
}

interface SystemProps {
  study: Study; bars: number[]; first: boolean; units: number; step: number; guide: boolean
  ext: ReturnType<typeof extents>; section?: Section; voice: StudyVoice
  /** Letras dentro das cabeças: na primeira vez de cada nota nesta linha (ou em todas, com a ajuda aberta). */
  letters: boolean; onSection?: (section: Section) => void
  /** Reinicia o trecho desta linha (a parte em que ela está) sem sair da prática. */
  onRestart?: () => void
  activeBar: number | null; beat: number; marks: Record<string, Mark>
  selection: BarRange | null; onBar?: (index: number) => void
}

/** Seta de reiniciar o trecho, logo depois do título da parte (ou sozinha, numa linha sem título). */
function RestartArrow({ x, y, onClick }: { x: number; y: number; onClick: () => void }) {
  return <g className="score-restart" transform={`translate(${x} ${y - 10})`} role="button" tabIndex={0} aria-label="Reiniciar trecho"
    onClick={onClick} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}>
    <title>Reiniciar trecho</title>
    <rect x={-3} y={-2} width={17} height={16} rx={4} />
    <path d="M10.5 6a4.5 4.5 0 1 1-1.3-3.2M10.5 1v3.6H6.9" />
  </g>
}

/** Título da parte; mede a largura para a seta ficar ao lado dele. */
function SectionTitle({ section, y, onSection, onRestart }: { section?: Section; y: number; onSection?: (s: Section) => void; onRestart?: () => void }) {
  const ref = useRef<SVGTextElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const w = ref.current?.getComputedTextLength?.() ?? 0
    if (Math.abs(w - width) > 0.5) setWidth(w)
  })
  return <>
    {section && <text ref={ref} x={2} y={y} className={cx('score-section', onSection && 'is-clickable')}
      {...(onSection && { role: 'button', tabIndex: 0, onClick: () => onSection(section),
        onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSection(section) } } })}>
      {section.title}{onSection && <title>{`Praticar só "${section.title}"`}</title>}</text>}
    {onRestart && <RestartArrow x={section ? 2 + width + 7 : 3} y={y} onClick={onRestart} />}
  </>
}

const System = memo(function System({ study, bars, first, units, step, guide, ext, section, voice, letters, onSection, onRestart, activeBar, beat, marks, selection, onBar }: SystemProps) {
  const header = HEADER + (first && !study.unmetered ? TIMESIG : 0)
  let x = header
  const placed = bars.map((index) => {
    const width = BAR_PAD.left + BAR_PAD.right + weight(study, study.bars[index]) * step
    const out = { index, x, width }
    x += width
    return out
  })
  const end = x
  const height = ext.bottom - ext.top
  const repeatEnd = (index: number) => study.order.some((bar, i) => bar === index && study.order[i + 1] !== undefined && study.order[i + 1] <= bar)
  const repeatStart = (index: number) => index > 0 && study.order.some((bar, i) => study.order[i + 1] === index && bar >= index)
  const lettered = new Set<string>()
  if (letters || guide) {
    const seen = new Set<string>()
    for (const index of bars) {
      const notes = study.bars[index].map((n, i) => ({ n, i })).filter(({ n }) => n.note).sort((a, b) => a.n.beat - b.n.beat)
      for (const { n, i } of notes) {
        const k = pitchKey(n.note!)
        if (guide || !seen.has(k)) lettered.add(`${index}-${i}`)
        seen.add(k)
      }
    }
  }
  return <svg viewBox={`0 ${ext.top} ${units} ${height}`} className="staff block h-auto w-full" role="img"
    aria-label={`Compassos ${bars[0] + 1} a ${bars[bars.length - 1] + 1}`}>
    <SectionTitle section={section} y={ext.top + 10} onSection={onSection} onRestart={onRestart} />
    {placed.map(({ index, x: bx, width }) => {
      const selected = selection && index >= selection.from && index <= selection.to
      return <g key={`bg-${index}`}>
        {selected && <rect x={bx} y={ext.noteTop - 4} width={width} height={ext.noteBottom - ext.noteTop + 8} rx={6} className="score-selected" />}
        {onBar && <rect x={bx} y={ext.top + 14} width={width} height={height - 14} className="score-bar-hit" onClick={() => onBar(index)}>
          <title>{`Compasso ${index + 1}: clique para escolher um trecho`}</title>
        </rect>}
      </g>
    })}
    <g className="staff-bg pointer-events-none">
      {staffLines(0, end).map((s, i) => <ShapeView key={i} s={s} />)}
      <ShapeView s={clefShape()} />
      {first && !study.unmetered && timeSigShapes(study.meter, HEADER - 4).map((s, i) => <ShapeView key={i} s={s} />)}
      {placed.map(({ index, x: bx, width }) => {
        const close = repeatEnd(index) || index === study.bars.length - 1
        return <g key={index}>
          <text x={bx + 2} y={ext.top + 24} className="score-bar-number">{index + 1}</text>
          {study.labels?.[index] && <text x={bx + width - 4} y={ext.top + 24} textAnchor="end" className="score-label">{study.labels[index]}</text>}
          {repeatStart(index) && <g transform={`translate(${bx} 0)`}>
            {barlineShapes(false, true).map((s, i) => <ShapeView key={i} s={s.k === 'line' ? { ...s, x1: s.w > 3 ? 3 : 9, x2: s.w > 3 ? 3 : 9 } : s} />)}
            <g fill="var(--color-sub)"><circle cx={14} cy={57} r={1.7} /><circle cx={14} cy={67} r={1.7} /></g>
          </g>}
          <g transform={`translate(${bx + width} 0)`}>
            {barlineShapes(false, close).map((s, i) => <ShapeView key={i} s={s} />)}
            {repeatEnd(index) && <g fill="var(--color-sub)"><circle cx={-14} cy={57} r={1.7} /><circle cx={-14} cy={67} r={1.7} /></g>}
          </g>
        </g>
      })}
    </g>
    <g className="pointer-events-none">
      {placed.map(({ index, x: bx }) => {
        const notes = study.bars[index]
        const { arpeggio, stem, beamTo } = beaming(notes)
        return notes.map((n, i) => {
          const key = `${index}-${i}`
          const written = n.note ? parseNote(n.note) : null
          const position = n.position ?? (written ? displayPosition('solta', midiOf(written) - 12, true) : null)
          const mark = marks[key]
          return <g key={key} transform={`translate(${bx + BAR_PAD.left + n.beat * step} 0)`} className={cx('note', mark && `is-${mark}`, voice !== 'both' && n.voice && n.voice !== voice && 'opacity-30')}>
            <title>{written ? `${nameOctave(written)}${position ? ` · ${position.string}ª corda, casa ${position.fret}` : ''}` : 'Pausa'}</title>
            {shapesOf(n, step, stem, beamTo(n)).map((s, j) => <ShapeView key={j} s={s} />)}
            {arpeggio && n.voice === 'bass' && written && noteShapes(written, { figure: 'eighth', stem, beamTo: (beamTo(n) ?? 0) * step }).filter((s) => s.part === 'stem' || s.part === 'beam').map((s, j) => <ShapeView key={`beam-${j}`} s={s} />)}
            {lettered.has(key) && <LetterHead y={yOfStep(staffStep(written!))} hollow={n.figure === 'half' || n.figure === 'dotted-half' || n.figure === 'whole'} letter={letterOf(n.note!)} />}
            {guide && position && <text className="note-label" x={6} y={ext.noteBottom + 18} textAnchor="middle" style={{ fontSize: 9 }}>{position.string}ª · {position.fret}</text>}
            {guide && ext.fingers && n.finger && <text className="note-label" x={6} y={ext.noteTop - 6} textAnchor="middle">{n.finger}</text>}
          </g>
        })
      })}
      {placed.filter((p) => p.index === activeBar).map(({ x: bx }) =>
        <line key="cursor" x1={bx + BAR_PAD.left + beat * step + 6} x2={bx + BAR_PAD.left + beat * step + 6} y1={ext.noteTop} y2={ext.noteBottom}
          stroke="var(--color-accent)" strokeWidth={3} opacity={0.45} />)}
    </g>
  </svg>
})

export function GuidedScore({ study, view, guide, letters, running, marks, selection, onBar, onSection, onRestart, focus, below, voice = 'both' }: {
  study: Study; view: GuidedView; guide: boolean; letters: boolean; running: boolean
  /** Voz praticada: a outra fica esmaecida. */
  voice?: StudyVoice
  /** Trecho em prática: tocando, só as linhas dele aparecem. */
  focus: BarRange | null
  /** Espaço (px) reservado abaixo da partitura. */
  below: number
  /** Marcas de acerto a mostrar (durante a prática: o compasso atual; depois: a revisão). */
  marks: Record<string, Mark>
  /** Trecho escolhido e clique nos compassos (parado ou em pausa). */
  selection: BarRange | null; onBar?: (index: number) => void; onSection?: (section: Section) => void
  /** Durante a prática: seta ao lado de cada trecho para recomeçá-lo ali mesmo. */
  onRestart?: (range: BarRange) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 960, height: 480 })
  // Mede a largura e o espaço que sobra abaixo da partitura (o cabeçalho muda de altura entre as fases).
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current
      // largura 0 (elemento oculto, captura de tela): mantém a última medida
      if (!el || el.clientWidth < 1) return
      const top = el.getBoundingClientRect().top + window.scrollY
      const next = { width: el.clientWidth, height: Math.max(140, window.innerHeight - top - below) }
      setSize((s) => Math.abs(s.width - next.width) > 1 || Math.abs(s.height - next.height) > 4 ? next : s)
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (box.current) observer.observe(box.current)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  })
  const ext = useMemo(() => extents(study, guide), [study, guide])
  const layout = useMemo(() => {
    const hasEighths = study.bars.some((b) => b.some((n) => n.figure === 'eighth'))
    const hasAccidentals = study.bars.some((b) => b.some((n) => n.natural || (n.note && /[#b]/.test(n.note))))
    const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
    // Tocando um trecho, só ele ocupa a área da partitura.
    const groups = running && focus ? [span(focus.from, focus.to)] : study.sections?.map((s) => span(s.from, s.to)) ?? [span(0, study.bars.length - 1)]
    return scoreLayout(size.width, size.height, {
      weights: study.bars.map((b) => weight(study, b)), groups, phrase: study.phrase ?? 4,
      minStep: hasEighths ? 46 : hasAccidentals ? 40 : 32, timeSig: !study.unmetered, systemHeight: ext.bottom - ext.top,
    })
  }, [study, size, ext, running, focus])
  const { systems, rows, units } = layout
  // Passo comum: as linhas mais curtas (fim de parte) não esticam além das cheias.
  const stepOf = (bars: number[], first: boolean) => (units - HEADER - (first && !study.unmetered ? TIMESIG : 0) - bars.length * (BAR_PAD.left + BAR_PAD.right))
    / bars.reduce((sum, b) => sum + weight(study, study.bars[b]), 0)
  const step = Math.min(...layout.systems.map((bars, i) => stepOf(bars, i === 0)))
  // Parado: todas as linhas, e a página rola. Tocando: a linha atual e a seguinte, que avançam sozinhas.
  const currentRow = Math.max(0, systems.findIndex((s) => s.includes(view.bar)))
  const [start, count] = running ? [firstRow(currentRow, rows, systems.length), rows] : [0, systems.length]
  const sectionAt = (bars: number[]) => study.sections?.find((s) => s.from === bars[0])
  // Trecho de cada linha: a parte em que ela está; sem partes, a própria linha.
  const passageOf = (bars: number[]): BarRange => {
    const s = study.sections?.find((x) => bars[0] >= x.from && bars[0] <= x.to)
    return s ? { from: s.from, to: s.to } : { from: bars[0], to: bars[bars.length - 1] }
  }
  return <div ref={box} className="flex flex-col gap-2">
    <div className="flex flex-col gap-2">
      {systems.slice(start, start + count).map((bars) => {
        const active = running && bars.includes(view.bar) && !view.done ? view.bar : null
        return <System key={bars[0]} study={study} bars={bars} first={bars[0] === 0} units={units} step={Math.min(step * 1.2, stepOf(bars, bars[0] === 0))} guide={guide} ext={ext}
          section={sectionAt(bars)} voice={voice} letters={letters} onSection={onSection} onRestart={onRestart && (() => onRestart(passageOf(bars)))} activeBar={active} beat={view.beat} marks={marks} selection={selection} onBar={onBar} />
      })}
    </div>
  </div>
}
