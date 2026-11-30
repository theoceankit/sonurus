import { useEffect, useState } from 'react'
import { LEVEL_FLOOR_DB } from './LevelBars'

// Levels that look like a source, for stories: the backend sends one about every
// 100 ms, and so does this.
export type FakeLevelMode = 'speech' | 'silence' | 'loud' | 'music'

export const FAKE_LEVEL_INTERVAL_MS = 100

// Speech comes in syllables of a few hundred ms with short gaps and longer pauses;
// music stays up and sways; loud sits near full scale.
function nextLevel(mode: FakeLevelMode, tick: number, random: () => number): number {
  if (mode === 'silence') return LEVEL_FLOOR_DB - 10 + random() * 6
  if (mode === 'loud') return -4 + random() * 4
  if (mode === 'music') return -22 + Math.sin(tick / 4) * 6 + random() * 6
  const phrase = tick % 40
  if (phrase > 30) return -55 + random() * 6 // a pause between phrases
  const syllable = Math.sin((tick / 2.6) * Math.PI)
  return syllable > 0 ? -32 + syllable * 22 + random() * 6 : -48 + random() * 8
}

export function useFakeLevel(mode: FakeLevelMode, running = true): number | null {
  const [level, setLevel] = useState<number | null>(null)
  useEffect(() => {
    if (!running) {
      setLevel(null)
      return
    }
    let tick = 0
    const id = setInterval(() => setLevel(nextLevel(mode, tick++, Math.random)), FAKE_LEVEL_INTERVAL_MS)
    return () => clearInterval(id)
  }, [mode, running])
  return level
}
