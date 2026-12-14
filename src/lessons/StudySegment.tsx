import { useEffect, useMemo, useRef, useState } from 'react'
import { MicMeter } from '../exercises/MicMeter'
import { FeedbackLine, FretHint } from '../exercises/parts'
import { excerpt, studyById } from '../guided/catalog'
import { EMPTY_VIEW, GuidedController } from '../guided/controller'
import { CountIn } from '../guided/CountIn'
import { GuidedScore } from '../guided/Score'
import type { StudyBody } from './lessons'
import type { SegmentProps } from './segments'

/** Trecho do Estudo guiado dentro da lição: a partitura do livro, no tempo, julgada pelo microfone. */
export function StudySegment({ body, settings, mic, paused, setHud, onDone, handle }: SegmentProps<StudyBody>) {
  const study = studyById(body.study)!
  const range = useMemo(() => {
    const s = study.sections?.find((x) => x.title === body.section)
    return s ? { from: s.from, to: s.to } : null
  }, [study, body.section])
  const [view, setView] = useState(EMPTY_VIEW)
  const ctrl = useRef<GuidedController | null>(null)

  useEffect(() => {
    const practiced = range ? excerpt(study, range.from, range.to) : study
    const bars = practiced.order.length
    const c: GuidedController = new GuidedController({
      study: practiced, options: { mode: 'mic', tempo: 'metronome', bpm: body.bpm, loops: 1, voice: 'both' },
      mic, session: null, toleranceMs: settings.toleranceMs,
      onView: (v) => {
        setView(v)
        setHud({
          progress: v.progress, progressText: v.countIn ? '' : `compasso ${Math.min(bars, v.visit + 1)}/${bars}`,
          stats: v.attempts ? [{ label: 'acerto', value: `${Math.round((v.correct / v.attempts) * 100)}%` }] : [],
        })
      },
      onFinish: () => onDone({ correct: c.judge.correct, attempts: c.judge.attempts }),
    })
    ctrl.current = c
    handle.current = { answered: () => c.judge.attempts }
    c.start()
    return () => { c.dispose(); ctrl.current = null }
    // um controlador por segmento montado
  }, [])

  useEffect(() => {
    const c = ctrl.current
    if (!c) return
    if (paused && !c.paused && !view.done) c.pause()
    else if (!paused && c.paused) c.resume()
  }, [paused, view.done])

  const done = view.done
  return <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-4">
    <div className="flex min-h-12 items-center gap-3">
      <span className="text-sm text-sub">{study.title} · {body.section ?? 'estudo'} · livro p. {study.page}</span>
      {view.countIn && <CountIn count={view.countIn} />}
    </div>
    <GuidedScore study={study} view={view} guide={false} letters={false} running marks={done ? view.review : view.marks}
      selection={null} focus={range} below={done ? 32 : 230} />
    {!done && <div className="grid min-h-32 items-start gap-2 sm:grid-cols-[1fr_minmax(0,20rem)]">
      <FeedbackLine fb={view.feedback} big />
      <div>{view.fret && <FretHint fret={view.fret} />}</div>
    </div>}
    {mic && !done && <MicMeter mic={mic} />}
  </div>
}
