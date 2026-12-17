import { useLiveQuery } from 'dexie-react-hooks'
import type { ReactNode } from 'react'
import { navigate } from '../app/router'
import { getLastPlace, loadTrail, type LastPlace, type TrailProgress } from '../db/db'
import { startActivity, startGuidedStudy, startLesson } from '../exercises/start'
import { activity, activityLabel, TOPIC_TITLE, type Topic } from '../exercises/types'
import { isLessonId, lesson, nextLesson, unitOf } from '../lessons/curriculum'
import { IconArrowRight } from '../ui/icons'
import { studyById } from '../guided/catalog'

/** Para onde o "continuar" leva, e o que ele diz. */
function resumeOf(last: LastPlace | null, trail: TrailProgress): { label: string; go: () => void } | null {
  if (!last) return null
  if (last.kind === 'study') {
    const study = studyById(last.id)
    return study ? { label: `Estudo guiado · ${study.title}`, go: () => startGuidedStudy(study.id) } : null
  }
  if (last.kind === 'activity') {
    const a = activity(last.id)
    return a.hidden ? null : { label: activityLabel(a), go: () => startActivity(a.id) }
  }
  if (!isLessonId(last.id)) return null
  // lição feita: a próxima da trilha
  const l = trail[last.id]?.done ? nextLesson(last.id) : lesson(last.id)
  if (!l) return null
  return { label: `${unitOf(l.id).title} · ${l.title}`, go: () => startLesson(l.id) }
}

/** Início: a trilha (porta de entrada) e os dois treinos. As opções ficam dentro de cada um. */
export function Home() {
  const last = useLiveQuery(getLastPlace, [], null)
  const trail = useLiveQuery(loadTrail, [], {})
  const resume = resumeOf(last, trail)

  return (
    <div className="flex min-h-[70dvh] flex-col items-center justify-center gap-10">
      <div className="grid w-full max-w-4xl gap-4 sm:grid-cols-6">
        <TopicTile topic="teoria" subtitle="do zero, passo a passo" art={<TheoryArt />} />
        <TopicTile topic="pauta" subtitle="à vontade, fora da trilha" art={<StaffArt />} />
        <TopicTile topic="violao" subtitle="achar no braço" art={<FretArt />} />
        <button type="button" onClick={() => navigate({ name: 'studies' })} className="group flex aspect-[4/3] sm:col-span-2 sm:col-start-2 flex-col items-center justify-center gap-5 rounded-2xl bg-surface/60 p-6 transition-colors duration-150 hover:bg-surface">
          <span className="w-2/3 text-sub transition-colors duration-150 group-hover:text-accent"><StudyArt /></span>
          <span className="flex flex-col items-center gap-1 text-center"><span className="text-2xl font-semibold tracking-tight sm:text-[1.7rem]">Estudo guiado</span><span className="text-sm text-sub">dos exercícios às primeiras peças</span></span>
        </button>
        <button type="button" onClick={() => navigate({ name: 'solfege' })} className="group flex aspect-[4/3] flex-col items-center justify-center gap-5 rounded-2xl bg-surface/60 p-6 transition-colors duration-150 hover:bg-surface sm:col-span-2">
          <span className="w-2/3 text-sub transition-colors duration-150 group-hover:text-accent"><SolfegeArt /></span>
          <span className="flex flex-col items-center gap-1 text-center"><span className="text-2xl font-semibold tracking-tight sm:text-[1.7rem]">Solfejo</span><span className="text-sm text-sub">cantar a nota certa</span></span>
        </button>
      </div>
      {resume && (
        <button type="button" onClick={resume.go} className="group flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-sub hover:text-text">
          continuar <span className="text-text">{resume.label}</span>
          <IconArrowRight className="transition-transform duration-150 group-hover:translate-x-0.5" />
        </button>
      )}
    </div>
  )
}

/** Solfejo: pauta com três notas e uma onda de voz. */
function SolfegeArt() {
  return <svg viewBox="0 0 120 56" className="w-full" aria-hidden="true">
    <g stroke="currentColor" strokeWidth={1.2} opacity={0.5}>{[10, 19, 28, 37, 46].map((y) => <line key={y} x1={0} x2={120} y1={y} y2={y} />)}</g>
    <g fill="currentColor">
      <ellipse cx={24} cy={41.5} rx={5.6} ry={4} transform="rotate(-20 24 41.5)" /><rect x={28.6} y={14} width={1.6} height={27} />
      <ellipse cx={52} cy={32.5} rx={5.6} ry={4} transform="rotate(-20 52 32.5)" /><rect x={56.6} y={5} width={1.6} height={27} />
      <ellipse cx={80} cy={23.5} rx={5.6} ry={4} transform="rotate(-20 80 23.5)" /><rect x={84.6} y={-3} width={1.6} height={27} />
    </g>
    <path d="M98 28q3-9 6 0t6 0t6 0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
  </svg>
}

function StudyArt() {
  return <svg viewBox="0 0 120 56" className="w-full" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth={1.6}>
      <path d="M60 12C44 3 24 6 8 10v39c19-5 35-5 52 2 17-7 33-7 52-2V10c-16-4-36-7-52 2v39" />
      <path d="M20 22h27M20 29h27M20 36h19" opacity={0.5} />
      <path d="M87 34V15l15-3v18" />
    </g>
    <g fill="currentColor"><ellipse cx={82} cy={35} rx={5} ry={3.6} transform="rotate(-20 82 35)" /><ellipse cx={97} cy={31} rx={5} ry={3.6} transform="rotate(-20 97 31)" /></g>
  </svg>
}

function TopicTile({ topic, subtitle, art }: { topic: Topic; subtitle: string; art: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'topic', topic })}
      className="group flex aspect-[4/3] flex-col items-center justify-center gap-5 rounded-2xl bg-surface/60 p-6 transition-colors duration-150 hover:bg-surface sm:col-span-2"
    >
      <span className="w-2/3 text-sub transition-colors duration-150 group-hover:text-accent">{art}</span>
      <span className="flex flex-col items-center gap-1 text-center">
        <span className="text-2xl font-semibold tracking-tight sm:text-[1.7rem]">{TOPIC_TITLE[topic]}</span>
        <span className="text-sm text-sub">{subtitle}</span>
      </span>
    </button>
  )
}

/** Teoria: uma figura de cada (semibreve, mínima, semínima, colcheias) numa linha. */
function TheoryArt() {
  return (
    <svg viewBox="0 0 120 56" className="w-full" aria-hidden="true">
      <line x1={0} x2={120} y1={40} y2={40} stroke="currentColor" strokeWidth={1.2} opacity={0.5} />
      <g fill="none" stroke="currentColor" strokeWidth={1.8}>
        <ellipse cx={14} cy={40} rx={6.5} ry={4.2} />
        <ellipse cx={40} cy={40} rx={5.6} ry={4} transform="rotate(-20 40 40)" />
      </g>
      <g fill="currentColor">
        <rect x={44.6} y={12} width={1.6} height={28} />
        <ellipse cx={64} cy={40} rx={5.6} ry={4} transform="rotate(-20 64 40)" />
        <rect x={68.6} y={12} width={1.6} height={28} />
        <ellipse cx={88} cy={40} rx={5.6} ry={4} transform="rotate(-20 88 40)" />
        <rect x={92.6} y={12} width={1.6} height={28} />
        <ellipse cx={108} cy={40} rx={5.6} ry={4} transform="rotate(-20 108 40)" />
        <rect x={112.6} y={12} width={1.6} height={28} />
        <rect x={92.6} y={12} width={21.6} height={3.6} />
      </g>
    </svg>
  )
}

function StaffArt() {
  return (
    <svg viewBox="0 0 120 56" className="w-full" aria-hidden="true">
      <g stroke="currentColor" strokeWidth={1.2} opacity={0.5}>
        {[10, 19, 28, 37, 46].map((y) => (
          <line key={y} x1={0} x2={120} y1={y} y2={y} />
        ))}
      </g>
      <g fill="currentColor">
        <ellipse cx={34} cy={41.5} rx={5.6} ry={4} transform="rotate(-20 34 41.5)" />
        <rect x={38.6} y={14} width={1.6} height={27} />
        <ellipse cx={62} cy={28} rx={5.6} ry={4} transform="rotate(-20 62 28)" />
        <rect x={66.6} y={2} width={1.6} height={26} />
        <ellipse cx={90} cy={14.5} rx={5.6} ry={4} transform="rotate(-20 90 14.5)" />
        <rect x={84.8} y={15} width={1.6} height={27} />
      </g>
    </svg>
  )
}

function FretArt() {
  return (
    <svg viewBox="0 0 120 56" className="w-full" aria-hidden="true">
      <g stroke="currentColor" opacity={0.5}>
        {[6, 15, 24, 33, 42, 51].map((y, i) => (
          <line key={y} x1={4} x2={120} y1={y} y2={y} strokeWidth={0.8 + i * 0.25} />
        ))}
        <line x1={6} x2={6} y1={5} y2={52} strokeWidth={3} />
        {[34, 62, 90, 118].map((x) => (
          <line key={x} x1={x} x2={x} y1={6} y2={51} strokeWidth={1.2} />
        ))}
      </g>
      <g fill="currentColor">
        <circle cx={48} cy={24} r={5} />
        <circle cx={76} cy={42} r={5} />
        <circle cx={20} cy={6} r={5} />
      </g>
    </svg>
  )
}
