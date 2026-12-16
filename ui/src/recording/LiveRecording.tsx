import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { LiveRecordingRow } from '../components/LiveRecordingRow/LiveRecordingRow'
import { useCaptureSources, useMicInputs } from '../api/queries'
import type { RecordingSourceKind } from '../api/types'
import { ContextMenu, MenuAction, MenuDivider } from '../components/Menu/Menu'
import { RecordingControl, type RecordingSourceState } from '../components/RecordingControl/RecordingControl'
import { SectionHeader } from '../components/SectionHeader/SectionHeader'
import { Stack } from '../components/Stack/Stack'
import { useRecordingLevels } from './levels'
import { useElapsedSeconds, useRecording } from './RecordingProvider'
import { cx } from '../styles/cx'
import { DEFAULT_MIC, formatElapsed, micOptions, NO_SYSTEM_AUDIO, systemOptions } from './sources'
import styles from './LiveRecording.module.css'

// The recording in progress above the queue in the sidebar; nothing without one.
// Its time and Stop are in the title bar; a click opens its page, a right click its
// menu: the page, its sources and Stop, as in the title bar.
export function LiveRecordingSection({ selected, onOpen }: { selected?: boolean; onOpen?: () => void }) {
  const { phase, title } = useRecording()
  const [menuOpen, setMenuOpen] = useState(false)
  if (phase === 'idle') return null
  return (
    <Stack as="section" aria-label="Recording" gap="half" paddingX={2} paddingBottom={3} align="stretch" className={styles.section}>
      <SectionHeader title="Recording" />
      <ContextMenu content={<LiveRecordingMenu onOpen={onOpen} />} onOpenChange={setMenuOpen}>
        <LiveRecordingRow title={title} phase={phase} selected={selected} menuOpen={menuOpen} onClick={onOpen} />
      </ContextMenu>
    </Stack>
  )
}

const SOURCE_NAMES: Record<RecordingSourceKind, string> = { mic: 'microphone', system: 'system audio' }
const SOURCE_ICONS = {
  mic: { on: 'microphone', off: 'microphone-off' },
  system: { on: 'system-audio', off: 'system-audio-off' },
} as const

// Each source mutes or unmutes as its button in the title bar does, one the recording
// was not started with too. While starting or stopping only the page opens.
function LiveRecordingMenu({ onOpen }: { onOpen?: () => void }) {
  const { phase, sources, setSource, stop } = useRecording()
  const live = phase === 'live'
  const source = (kind: RecordingSourceKind) => {
    const { on, available } = sources[kind]
    // System audio this computer cannot record says so; the whole sentence of its
    // button's tooltip does not fit the width of a menu.
    if (!available) return <MenuAction key={kind} icon={SOURCE_ICONS[kind].off} disabled>System audio not available</MenuAction>
    return (
      <MenuAction key={kind} icon={on ? SOURCE_ICONS[kind].off : SOURCE_ICONS[kind].on} disabled={!live} onSelect={() => setSource(kind, { on: !on })}>
        {`${on ? 'Mute' : 'Unmute'} ${SOURCE_NAMES[kind]}`}
      </MenuAction>
    )
  }
  return (
    <>
      <MenuAction icon="eye" onSelect={onOpen}>Show recording</MenuAction>
      <MenuDivider />
      {source('mic')}
      {source('system')}
      <MenuDivider />
      <MenuAction icon="stop" disabled={!live} onSelect={stop}>Stop recording</MenuAction>
    </>
  )
}

// The same recording in the title bar, with its sources: each mutes and unmutes with a
// click, shows its sound, and its arrow switches its device without stopping. Its
// time opens the recording's page.
export function LiveRecordingControl({ onOpen }: { onOpen?: () => void }) {
  const { phase, startedAt, stop, sources, setSource } = useRecording()
  const elapsed = formatElapsed(useElapsedSeconds(startedAt))
  const active = phase !== 'idle'
  // Listed again for each recording: a device may have come or gone.
  const inputs = useMicInputs(active)
  const outputs = useCaptureSources(active)
  const levels = useRecordingLevels(phase === 'live')
  // When the recording has been queued the control goes away as it came, still showing
  // how it was last; it stays until its animations have finished.
  const last = useRef<ComponentProps<typeof RecordingControl> | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [wasActive, setWasActive] = useState(active)
  if (active !== wasActive) {
    setWasActive(active)
    setLeaving(!active && last.current !== null)
  }
  const room = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!leaving) return
    let gone = false
    const animations = room.current?.getAnimations?.() ?? []
    // A cancelled animation, as when a new recording starts at once, also ends it.
    Promise.allSettled(animations.map(a => a.finished)).then(() => { if (!gone) setLeaving(false) })
    return () => { gone = true }
  }, [leaving])

  if (active) {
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
    last.current = {
      phase: phase === 'starting' || phase === 'stopping' ? phase : 'live',
      elapsed,
      mic: state('mic'),
      system: state('system'),
      onToggle: kind => setSource(kind, { on: !sources[kind].on }),
      onDeviceChange: (kind, device) => setSource(kind, { device: kind === 'mic' && device === DEFAULT_MIC ? null : device }),
      onStop: stop,
      onOpen,
    }
  }
  if (!active && !leaving) return null
  return (
    <span ref={room} className={cx(styles.controlRoom, leaving ? styles.disappear : styles.appear)} inert={leaving || undefined}>
      <RecordingControl {...last.current!} />
    </span>
  )
}
