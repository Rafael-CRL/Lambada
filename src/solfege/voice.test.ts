import { describe, expect, it } from 'vitest'
import { createPitchDetector } from '../audio/pitch'
import { freqToMidiFloat, midiToFreq } from '../domain/notes'

/** Vogal sintética: harmônicos, vibrato de ~1% e um pouco de ruído. */
function voice(f0: number, sr: number, n: number, spectrum: (h: number) => number, seed: number) {
  const out = new Float32Array(n)
  let s = seed
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const f = f0 * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t))
    let v = 0
    for (let h = 1; h * f < sr / 2 - 1000 && h <= 20; h++) v += spectrum(h) * Math.sin(2 * Math.PI * h * f * t + h)
    out[i] = 0.2 * v + 0.004 * rnd()
  }
  return out
}

describe('detector com voz sintética (E2–C4)', () => {
  const spectra: Record<string, (h: number) => number> = {
    'vogal aberta': (h) => 1 / h ** 0.8,
    'fundamental forte': (h) => (h === 1 ? 1 : 0.6 / h ** 2),
    'segundo harmônico mais forte': (h) => (h === 2 ? 1 : h === 1 ? 0.5 : 0.7 / h),
  }
  for (const [name, spectrum] of Object.entries(spectra)) {
    it(`${name}: lê a nota certa, sem erro de oitava`, () => {
      const detector = createPitchDetector()
      for (let midi = 40; midi <= 60; midi++) {
        for (let seed = 1; seed <= 8; seed++) {
          const r = detector.detect(voice(midiToFreq(midi), 48000, 2048, spectrum, seed), 48000)
          expect(r, `midi ${midi}`).not.toBeNull()
          expect(Math.abs(freqToMidiFloat(r!.freq) - midi), `midi ${midi}`).toBeLessThan(0.5)
        }
      }
    })
  }
})
