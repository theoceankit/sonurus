import { LiveRecordingRow } from '../components/LiveRecordingRow/LiveRecordingRow'
import { useCaptureSources, useMicInputs } from '../api/queries'
import type { RecordingSourceKind } from '../api/types'
import { RecordingControl, type RecordingSourceState } from '../components/RecordingControl/RecordingControl'
import { SectionHeader } from '../components/SectionHeader/SectionHeader'
import { Stack } from '../components/Stack/Stack'
import { useRecordingLevels } from './levels'
import { useElapsedSeconds, useRecording } from './RecordingProvider'
import { DEFAULT_MIC, formatElapsed, micOptions, NO_SYSTEM_AUDIO, systemOptions } from './sources'
import styles from './LiveRecording.module.css'

// The recording in progress above the queue in the sidebar; nothing without one.
export function LiveRecordingSection() {
  const { phase, title, startedAt, stop } = useRecording()
  const elapsed = formatElapsed(useElapsedSeconds(startedAt))
  if (phase === 'idle') return null
  return (
    <Stack as="section" aria-label="Recording" gap="half" paddingX={2} paddingBottom={3} align="stretch" className={styles.section}>
      <SectionHeader title="Recording" />
      <LiveRecordingRow title={title} phase={phase} elapsed={elapsed} onStop={stop} />
    </Stack>
  )
}

// The same recording in the title bar, with its sources: each mutes and unmutes with a
// click, shows its sound, and its arrow switches its device without stopping.
export function LiveRecordingControl() {
  const { phase, startedAt, stop, sources, setSource } = useRecording()
  const elapsed = formatElapsed(useElapsedSeconds(startedAt))
  const active = phase !== 'idle'
  // Listed again for each recording: a device may have come or gone.
  const inputs = useMicInputs(active)
  const outputs = useCaptureSources(active)
  const levels = useRecordingLevels(phase === 'live')
  if (!active) return null
  const devices = { mic: micOptions(inputs.data ?? []), system: systemOptions(outputs.data ?? []) }
  const state = (kind: RecordingSourceKind): RecordingSourceState => {
    const source = sources[kind]
    return {
      on: source.on,
      // The default microphone has a row of its own in the menu.
      device: kind === 'mic' ? source.device ?? DEFAULT_MIC : source.device,
      devices: devices[kind],
      level: levels[kind],
      pending: source.pending,
      unavailable: source.available ? undefined : NO_SYSTEM_AUDIO,
    }
  }
  return (
    <RecordingControl
      phase={phase}
      elapsed={elapsed}
      mic={state('mic')}
      system={state('system')}
      onToggle={kind => setSource(kind, { on: !sources[kind].on })}
      onDeviceChange={(kind, device) => setSource(kind, { device: kind === 'mic' && device === DEFAULT_MIC ? null : device })}
      onStop={stop}
    />
  )
}
