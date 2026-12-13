/**
 * Layout da partitura como no livro: pautas contínuas (sistemas), clave no começo de cada
 * linha, compassos lado a lado e quebras nas frases. Unidades do viewBox: 10 = um espaço.
 */

const GAP = 8 // px entre sistemas
/** px por unidade: 1,4 → 14 px entre linhas da pauta. */
const SCALE_MAX = 1.4
/** Abaixo disso a pauta fica pequena demais; vale quebrar a frase em linhas menores. */
const SCALE_MIN = 0.8
/** Margens de cada compasso (acidente antes da 1ª nota, respiro antes da barra). */
export const BAR_PAD = { left: 18, right: 12 }
/** Clave; a fórmula de compasso soma TIMESIG na primeira linha. */
export const HEADER = 46
export const TIMESIG = 26

export interface LayoutInput {
  /** Largura de cada compasso em pulsos ocupados (semibreve sozinha ocupa 1). */
  weights: number[]
  /** Compassos que formam uma parte (seção); cada parte começa numa linha nova. */
  groups: number[][]
  /** Compassos por linha preferidos. */
  phrase: number
  /** Menor distância confortável entre pulsos, em unidades. */
  minStep: number
  timeSig: boolean
  /** Altura de um sistema, em unidades. */
  systemHeight: number
}

export interface ScoreLayout {
  scale: number
  /** Largura do viewBox de cada sistema. */
  units: number
  systems: number[][]
  /** Sistemas que cabem na tela de uma vez. */
  rows: number
}

/**
 * Quebra cada parte em linhas de `perLine` compassos. Uma sobra de um compasso só
 * (a nota final) junta-se à linha anterior da mesma parte.
 */
export function chunk(groups: number[][], perLine: number): number[][] {
  return groups.flatMap((group) => {
    const out: number[][] = []
    for (let i = 0; i < group.length; i += perLine) out.push(group.slice(i, i + perLine))
    if (out.length > 1 && out[out.length - 1].length === 1 && perLine >= 3) out[out.length - 2].push(...out.pop()!)
    return out
  })
}

function needed(systems: number[][], input: LayoutInput): number {
  return Math.max(...systems.map((sys, i) => HEADER + (i === 0 && input.timeSig ? TIMESIG : 0)
    + sys.length * (BAR_PAD.left + BAR_PAD.right) + sys.reduce((sum, b) => sum + input.weights[b], 0) * input.minStep))
}

export function scoreLayout(width: number, height: number, input: LayoutInput): ScoreLayout {
  let systems = chunk(input.groups, input.phrase)
  let scale = Math.min(SCALE_MAX, width / needed(systems, input))
  // Frase inteira numa linha quando a pauta continua legível; senão, linhas mais curtas.
  for (let perLine = input.phrase - 1; scale < SCALE_MIN && perLine >= 1; perLine--) {
    systems = chunk(input.groups, perLine)
    scale = Math.min(SCALE_MAX, width / needed(systems, input))
  }
  const rowsAt = (s: number) => Math.max(1, Math.floor((height + GAP) / (input.systemHeight * s + GAP)))
  // Ler à frente: a linha seguinte precisa aparecer junto da atual.
  // Se nem assim couber, mantém o tamanho e mostra uma linha por vez.
  if (systems.length > 1 && rowsAt(scale) < 2) {
    const fit = ((height + GAP) / 2 - GAP) / input.systemHeight
    if (fit >= SCALE_MIN) scale = Math.min(scale, fit)
  }
  return { scale, units: width / scale, systems, rows: Math.min(systems.length, rowsAt(scale)) }
}

/**
 * Primeira linha visível. Com 2+ linhas, a página avança de (rows − 1) em (rows − 1):
 * a linha tocada fica sempre em cima e a seguinte já aparece embaixo, antes de precisar dela.
 */
export function firstRow(currentRow: number, rows: number, totalRows: number): number {
  const step = Math.max(1, rows - 1)
  const start = currentRow - (currentRow % step)
  return Math.max(0, Math.min(start, totalRows - rows))
}
