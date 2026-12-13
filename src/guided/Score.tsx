import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { midiOf, namePt, parseNote } from '../domain/notes'
import { displayPosition } from '../domain/scales'
import { barlineShapes, clefShape, naturalStemEnd, noteShapes, restShapes, staffLines, timeSigShapes, type Shape } from '../staff/geometry'
import { ShapeView } from '../staff/StaffSvg'
import { cx } from '../ui/controls'
import type { Study, WrittenNote } from './catalog'
import type { GuidedView } from './controller'
import { BAR_PAD, firstRow, HEADER, scoreLayout, TIMESIG } from './pages'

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
  const bottom = max + 6 + (guide ? 30 : 0)
  return { top, bottom, noteTop: min, noteBottom: max, fingers }
}

interface SystemProps {
  study: Study; bars: number[]; first: boolean; units: number; step: number; guide: boolean
  ext: ReturnType<typeof extents>; section?: string
  activeBar: number | null; beat: number; marks: Record<string, Mark>
  selection: BarRange | null; onBar?: (index: number) => void
}

const System = memo(function System({ study, bars, first, units, step, guide, ext, section, activeBar, beat, marks, selection, onBar }: SystemProps) {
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
  return <svg viewBox={`0 ${ext.top} ${units} ${height}`} className="staff block h-auto w-full" role="img"
    aria-label={`Compassos ${bars[0] + 1} a ${bars[bars.length - 1] + 1}`}>
    {section && <text x={2} y={ext.top + 10} className="score-section">{section}</text>}
    {placed.map(({ index, x: bx, width }) => {
      const selected = selection && index >= selection.from && index <= selection.to
      return <g key={`bg-${index}`}>
        {selected && <rect x={bx} y={ext.noteTop - 4} width={width} height={ext.noteBottom - ext.noteTop + 8} rx={6} className="score-selected" />}
        {onBar && <rect x={bx} y={ext.top} width={width} height={height} fill="transparent" className="cursor-pointer" onClick={() => onBar(index)}>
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
          return <g key={key} transform={`translate(${bx + BAR_PAD.left + n.beat * step} 0)`} className={cx('note', mark && `is-${mark}`)}>
            <title>{written ? `${namePt(written)}${position ? ` · ${position.string}ª corda, casa ${position.fret}` : ''}` : 'Pausa'}</title>
            {shapesOf(n, step, stem, beamTo(n)).map((s, j) => <ShapeView key={j} s={s} />)}
            {arpeggio && n.voice === 'bass' && written && noteShapes(written, { figure: 'eighth', stem, beamTo: (beamTo(n) ?? 0) * step }).filter((s) => s.part === 'stem' || s.part === 'beam').map((s, j) => <ShapeView key={`beam-${j}`} s={s} />)}
            {guide && written && <>
              <text className="note-label" x={6} y={ext.noteBottom + 18} textAnchor="middle">{namePt(written)}</text>
              {position && <text className="note-label" x={6} y={ext.noteBottom + 31} textAnchor="middle" style={{ fontSize: 9 }}>{position.string}ª · {position.fret}</text>}
            </>}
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

export function GuidedScore({ study, view, guide, running, marks, selection, onBar, focus, below, anchor }: {
  study: Study; view: GuidedView; guide: boolean; running: boolean
  /** Trecho em prática: tocando, só as linhas dele aparecem. */
  focus: BarRange | null
  /** Espaço (px) reservado abaixo da partitura. */
  below: number
  /** Compasso que deve ficar à vista quando parado (o trecho praticado, o primeiro erro). */
  anchor?: number
  /** Marcas de acerto a mostrar (durante a prática: o compasso atual; depois: a revisão). */
  marks: Record<string, Mark>
  selection: BarRange | null; onBar?: (index: number) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 960, height: 480 })
  const [manual, setManual] = useState(0)
  // Mede a largura e o espaço que sobra abaixo da partitura (o cabeçalho muda de altura entre as fases).
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current
      if (!el) return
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
  useEffect(() => {
    if (anchor === undefined) return
    const row = systems.findIndex((s) => s.includes(anchor))
    if (row >= 0) setManual(firstRow(row, rows, systems.length))
  }, [anchor, systems, rows])
  // Passo comum: as linhas mais curtas (fim de parte) não esticam além das cheias.
  const stepOf = (bars: number[], first: boolean) => (units - HEADER - (first && !study.unmetered ? TIMESIG : 0) - bars.length * (BAR_PAD.left + BAR_PAD.right))
    / bars.reduce((sum, b) => sum + weight(study, study.bars[b]), 0)
  const step = Math.min(...layout.systems.map((bars, i) => stepOf(bars, i === 0)))
  const maxStart = Math.max(0, systems.length - rows)
  const currentRow = Math.max(0, systems.findIndex((s) => s.includes(view.bar)))
  const start = running ? firstRow(currentRow, rows, systems.length) : Math.min(manual, maxStart)
  const sectionAt = (bars: number[]) => study.sections?.find((s) => s.from === bars[0])?.title
  return <div ref={box} className="flex flex-col gap-2">
    {!running && maxStart > 0 && <div className="flex items-center justify-end gap-2 text-xs text-sub">
      <button type="button" disabled={start === 0} onClick={() => setManual(Math.max(0, start - Math.max(1, rows - 1)))} className="rounded-lg px-3 py-2 hover:bg-surface disabled:opacity-40">‹ anterior</button>
      <span>linhas {start + 1}–{start + rows} de {systems.length}</span>
      <button type="button" disabled={start >= maxStart} onClick={() => setManual(Math.min(maxStart, start + Math.max(1, rows - 1)))} className="rounded-lg px-3 py-2 hover:bg-surface disabled:opacity-40">próxima ›</button>
    </div>}
    <div className="flex flex-col gap-2">
      {systems.slice(start, start + rows).map((bars) => {
        const active = running && bars.includes(view.bar) && !view.done ? view.bar : null
        return <System key={bars[0]} study={study} bars={bars} first={bars[0] === 0} units={units} step={Math.min(step * 1.2, stepOf(bars, bars[0] === 0))} guide={guide} ext={ext}
          section={sectionAt(bars)} activeBar={active} beat={view.beat} marks={marks} selection={running ? null : selection} onBar={running ? undefined : onBar} />
      })}
    </div>
  </div>
}
