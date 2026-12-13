import { cx } from '../ui/controls'
import type { GuidedView } from './controller'

/** Contagem antes da primeira nota: 1-2-3-4 junto com os cliques, o tempo atual em destaque. */
export function CountIn({ count }: { count: NonNullable<GuidedView['countIn']> }) {
  return <span className="flex items-baseline gap-3 px-2" role="status" aria-label={`Contagem: ${count.beat} de ${count.of}`}>
    <span className="text-xs text-sub">contagem</span>
    {Array.from({ length: count.of }, (_, i) => i + 1).map((n) => <span key={n} className={cx('w-5 text-center font-mono transition-all',
      n === count.beat ? 'text-3xl font-semibold text-accent' : n < count.beat ? 'text-lg text-sub/40' : 'text-lg text-sub')}>{n}</span>)}
    <span className="text-xs text-sub">→ 1ª nota</span>
  </span>
}
