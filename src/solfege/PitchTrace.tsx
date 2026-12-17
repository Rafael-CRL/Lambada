import { useEffect, useRef } from 'react'
import { defaultSpelling, nameOctave } from '../domain/notes'
import type { SolfegeRun } from './run'

/** Semitons mostrados acima e abaixo da nota pedida. */
const SPAN = 5
/** Segundos de passado visíveis; a "agora" fica a 60% da largura e o resto é a raia à frente. */
const PAST = 3
const NOW_AT = 0.6
const H = 250

const nameOf = (midi: number) => nameOctave(defaultSpelling(midi + 12))

/**
 * Gráfico da voz em tempo real: o tempo corre da esquerda para a direita, a altura
 * sobe para cima. A faixa verde é a nota pedida (com a tolerância); ela continua à
 * frente como uma raia tracejada do tamanho da sustentação: é só manter a linha dentro.
 */
export function PitchTrace({ run }: { run: SolfegeRun }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const css = getComputedStyle(document.documentElement)
    const color = (name: string) => css.getPropertyValue(name).trim() || '#888'
    const c = { ok: color('--color-ok'), err: color('--color-err'), sub: color('--color-sub'), line: color('--color-line'), text: color('--color-text'), accent: color('--color-accent') }
    let width = 0
    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      width = canvas.clientWidth
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(H * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    let center: number | null = null
    let id = 0
    const draw = () => {
      id = requestAnimationFrame(draw)
      const f = run.frame()
      if (f.target === null || width < 10) return
      center = center === null ? f.target : center + (f.target - center) * 0.18
      const pps = (width * NOW_AT) / PAST
      const nowX = width * NOW_AT
      const per = H / (SPAN * 2)
      const y = (m: number) => H / 2 - (m - center!) * per
      const x = (t: number) => nowX - (f.now - t) * pps
      const tol = f.tolerance / 100
      ctx.clearRect(0, 0, width, H)
      ctx.globalAlpha = f.waiting ? 0.45 : 1

      // semitons: linhas e nomes (naturais mais fortes)
      ctx.font = '11px ui-monospace, monospace'
      ctx.textBaseline = 'middle'
      for (let m = Math.ceil(center - SPAN); m <= Math.floor(center + SPAN); m++) {
        const natural = [0, 2, 4, 5, 7, 9, 11].includes(m % 12)
        ctx.strokeStyle = c.line
        ctx.globalAlpha = (f.waiting ? 0.45 : 1) * (natural ? 0.9 : 0.35)
        ctx.lineWidth = 1
        ctx.beginPath(); ctx.moveTo(40, y(m)); ctx.lineTo(width, y(m)); ctx.stroke()
        if (natural) { ctx.fillStyle = c.sub; ctx.fillText(nameOf(m), 6, y(m)) }
      }
      ctx.globalAlpha = f.waiting ? 0.45 : 1

      // faixa da nota pedida, que segue à frente como raia da sustentação
      const top = y(f.target + tol)
      const bottom = y(f.target - tol)
      ctx.fillStyle = c.ok + '30'
      ctx.fillRect(40, top, width - 40, bottom - top)
      ctx.strokeStyle = c.ok
      ctx.globalAlpha = (f.waiting ? 0.45 : 1) * 0.7
      ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(40, y(f.target)); ctx.lineTo(width, y(f.target)); ctx.stroke()
      ctx.globalAlpha = f.waiting ? 0.45 : 1
      ctx.fillStyle = c.ok
      ctx.font = '600 12px ui-monospace, monospace'
      ctx.fillText(nameOf(f.target), width - 34, y(f.target) - (bottom - top) / 2 - 9)

      // trecho já sustentado (sólido) e o que falta (tracejado, até o marco)
      const start = f.since ?? f.now
      if (f.since !== null) {
        ctx.fillStyle = c.ok + '66'
        ctx.fillRect(x(f.since), top, nowX - x(f.since), bottom - top)
      }
      const goal = Math.min(width - 2, x(start + f.hold))
      ctx.setLineDash([5, 4])
      ctx.strokeStyle = c.ok
      ctx.lineWidth = 1.5
      ctx.strokeRect(nowX, top, Math.max(0, goal - nowX), bottom - top)
      ctx.setLineDash([])
      ctx.beginPath(); ctx.moveTo(goal, top - 6); ctx.lineTo(goal, bottom + 6); ctx.stroke()

      // agora
      ctx.strokeStyle = c.sub
      ctx.globalAlpha = 0.5
      ctx.beginPath(); ctx.moveTo(nowX, 0); ctx.lineTo(nowX, H); ctx.stroke()
      ctx.globalAlpha = f.waiting ? 0.45 : 1

      // a voz
      ctx.lineWidth = 3.5
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      let prev: { t: number; midi: number | null } | null = null
      let last: { t: number; midi: number } | null = null
      for (const p of f.trace) {
        if (p.midi === null) { prev = null; continue }
        last = { t: p.t, midi: p.midi }
        if (prev && prev.midi !== null && p.t - prev.t < 0.25 && p.t >= f.now - PAST - 0.1) {
          const ok = Math.abs(p.midi - f.target) <= tol
          ctx.strokeStyle = ok ? c.ok : c.err
          ctx.beginPath()
          ctx.moveTo(x(prev.t), clampY(y(prev.midi)))
          ctx.lineTo(x(p.t), clampY(y(p.midi)))
          ctx.stroke()
        }
        prev = p
      }
      // ponta da linha: bolinha e, se fora da janela, a nota com seta
      if (last && f.now - last.t < 0.3) {
        const inView = Math.abs(last.midi - center) <= SPAN
        const ok = Math.abs(last.midi - f.target) <= tol
        ctx.fillStyle = ok ? c.ok : c.err
        ctx.beginPath(); ctx.arc(x(last.t), clampY(y(last.midi)), 6, 0, Math.PI * 2); ctx.fill()
        ctx.font = '600 13px ui-monospace, monospace'
        const label = `${inView ? '' : last.midi > center ? '▲ ' : '▼ '}${nameOf(Math.round(last.midi))}`
        ctx.textAlign = 'right'
        ctx.fillText(label, x(last.t) - 10, clampY(y(last.midi)) + (inView ? -14 : last.midi > center ? 14 : -14))
        ctx.textAlign = 'left'
      }
      ctx.globalAlpha = 1
    }
    function clampY(v: number) { return Math.max(8, Math.min(H - 8, v)) }
    id = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(id); observer.disconnect() }
  }, [run])

  return <canvas ref={ref} style={{ height: H }} className="block w-full" role="img" aria-label="Gráfico da sua voz contra a nota pedida" />
}
