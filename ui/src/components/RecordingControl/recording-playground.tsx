import { useEffect, useState } from 'react'
import { useFakeLevel, type FakeLevelMode } from '../LevelBars/fake-level'
import { RecordingControl, type RecordingSourceKind, type RecordingSourceState } from './RecordingControl'

// The recording control with state of its own and made-up levels, for stories: a
// story file may export only stories.

const MICS = [
  { value: 'default-microphone', label: 'Default microphone' },
  { value: 'maono', label: 'Maono AU-PM421' },
  { value: 'webcam', label: 'HD Webcam C920' },
]
const OUTPUTS = [
  { value: 'default', label: 'System audio (default)' },
  { value: 'headphones', label: 'WH-1000XM4' },
  { value: 'speakers', label: 'Built-in speakers' },
]

export const MIC: RecordingSourceState = { on: true, device: 'default-microphone', devices: MICS, level: -18 }
export const SYSTEM: RecordingSourceState = { on: true, device: 'default', devices: OUTPUTS, level: -26 }

// Everything works as it will: click a source to mute it, hover it for the arrow and
// its devices, Stop ends the recording. Levels are made up, ten a second.
export function RecordingPlayground({ micMode, systemMode, delay }: { micMode: FakeLevelMode; systemMode: FakeLevelMode; delay: number }) {
  const [phase, setPhase] = useState<'live' | 'stopping'>('live')
  const [seconds, setSeconds] = useState(754)
  const [sources, setSources] = useState<Record<RecordingSourceKind, RecordingSourceState>>({ mic: MIC, system: SYSTEM })
  const micLevel = useFakeLevel(micMode, sources.mic.on && !sources.mic.pending)
  const systemLevel = useFakeLevel(systemMode, sources.system.on && !sources.system.pending)

  useEffect(() => {
    if (phase !== 'live') return
    const id = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(id)
  }, [phase])

  // The backend takes a moment to start or stop a capture.
  const change = (kind: RecordingSourceKind, next: Partial<RecordingSourceState>) => {
    // As the app: the change shows at once, the backend catches up.
    setSources(s => ({ ...s, [kind]: { ...s[kind], ...next, pending: true } }))
    setTimeout(() => setSources(s => ({ ...s, [kind]: { ...s[kind], pending: false } })), delay)
  }
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <RecordingControl
      phase={phase}
      elapsed={elapsed}
      mic={{ ...sources.mic, level: micLevel }}
      system={{ ...sources.system, level: systemLevel }}
      onToggle={kind => change(kind, { on: !sources[kind].on })}
      onDeviceChange={(kind, device) => change(kind, { device })}
      onStop={() => { setPhase('stopping'); setTimeout(() => setPhase('live'), 1500) }}
    />
  )
}

