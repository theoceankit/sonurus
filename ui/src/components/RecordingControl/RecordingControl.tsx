import { cx } from '../../styles/cx'
import { Icon } from '../Icon/Icon'
import type { IconName } from '../Icon/icon-names'
import { LevelBars } from '../LevelBars/LevelBars'
import type { LiveRecordingPhase } from '../LiveRecordingRow/LiveRecordingRow'
import { Menu, MenuOption, MenuOptions } from '../Menu/Menu'
import type { DeviceOption } from '../SourceToggle/SourceToggle'
import { Tooltip } from '../Tooltip/Tooltip'
import styles from './RecordingControl.module.css'

export type RecordingSourceKind = 'mic' | 'system'

export type RecordingSourceState = {
  // Recording now. Off is muted, or never turned on for this recording.
  on: boolean
  // The device it records, or would record when turned on.
  device: string | null
  devices: readonly DeviceOption[]
  // Its current level in dBFS while on.
  level?: number | null
  // Turning on or off, or changing device: shown already, the backend not there yet.
  pending?: boolean
  // Why it cannot record on this computer at all.
  unavailable?: string
}

interface RecordingControlProps {
  phase: LiveRecordingPhase
  elapsed: string
  mic: RecordingSourceState
  system: RecordingSourceState
  onToggle: (kind: RecordingSourceKind) => void
  onDeviceChange: (kind: RecordingSourceKind, device: string) => void
  onStop: () => void
  // Opens the recording's page: a click on its time.
  onOpen?: () => void
}

const NAMES: Record<RecordingSourceKind, string> = { mic: 'microphone', system: 'system audio' }
const ICONS: Record<RecordingSourceKind, { on: IconName; off: IconName }> = {
  mic: { on: 'microphone', off: 'microphone-off' },
  system: { on: 'system-audio', off: 'system-audio-off' },
}
const WAITING = { starting: 'Starting', stopping: 'Stopping' } as const

interface RecordingSourceProps {
  kind: RecordingSourceKind
  source: RecordingSourceState
  // Starting or stopping: nothing of the recording can change.
  frozen: boolean
  onToggle: () => void
  onDeviceChange: (device: string) => void
}

// One source of the recording, as in a call app: the icon mutes and unmutes it; beside
// it its sound, which gives way to an arrow under the pointer or the focus, and the
// arrow picks its device. Muted, there is no sound and the arrow stays. A source this
// computer cannot record has neither.
export function RecordingSource({ kind, source, frozen, onToggle, onDeviceChange }: RecordingSourceProps) {
  const name = NAMES[kind]
  const { on, unavailable, pending } = source
  const active = on && !unavailable
  const blocked = frozen || !!unavailable
  const hint = unavailable ?? (active ? `Mute ${name}` : `Unmute ${name}`)
  const value = source.device ?? source.devices[0]?.value ?? ''
  const canChoose = !blocked && source.devices.length > 0
  const sound = active && <LevelBars level={pending ? null : source.level} className={styles.bars} />
  return (
    <div className={cx(styles.source, !active && styles.muted, unavailable && styles.unavailable, pending && styles.pending, frozen && styles.frozen)}>
      <Tooltip text={hint} placement="below">
        <button
          type="button"
          aria-label={hint}
          aria-disabled={blocked || undefined}
          aria-busy={pending || undefined}
          className={styles.toggle}
          onClick={() => { if (!blocked) onToggle() }}
        >
          <Icon name={active ? ICONS[kind].on : ICONS[kind].off} size={16} />
        </button>
      </Tooltip>
      {/* Waiting for the recording or the backend, the arrow shows but does nothing. */}
      {!canChoose && !unavailable && (
        <span className={cx(styles.slot, styles.inert)} aria-hidden="true">
          {sound}
          <Icon name="chevron-down" size={12} className={styles.chevron} />
        </span>
      )}
      {canChoose && (
        <Menu
          align="end"
          trigger={(
            <button type="button" aria-label={`Change ${name}`} className={cx(styles.slot, styles.arrow)}>
              {sound}
              <Icon name="chevron-down" size={12} className={styles.chevron} />
            </button>
          )}
        >
          <MenuOptions value={value} onValueChange={onDeviceChange}>
            {source.devices.map(option => (
              <MenuOption key={option.value} value={option.value}>{option.label}</MenuOption>
            ))}
          </MenuOptions>
        </Menu>
      )}
    </div>
  )
}

// The recording in progress in the title bar: its two sources, its time and Stop.
// Starting and stopping only show; the sources wait for the recording to be live.
export function RecordingControl({ phase, elapsed, mic, system, onToggle, onDeviceChange, onStop, onOpen }: RecordingControlProps) {
  const isLive = phase === 'live'
  return (
    <div className={styles.recordingControl} role="group" aria-label="Recording">
      {(['mic', 'system'] as const).map(kind => (
        <RecordingSource
          key={kind}
          kind={kind}
          source={kind === 'mic' ? mic : system}
          frozen={!isLive}
          onToggle={() => onToggle(kind)}
          onDeviceChange={device => onDeviceChange(kind, device)}
        />
      ))}
      <div className={cx(styles.timer, !isLive && styles.waiting)}>
        {isLive && onOpen ? (
          <Tooltip text="Show recording" placement="below">
            <button type="button" className={cx(styles.time, styles.open)} aria-label={`Recording ${elapsed}`} onClick={onOpen}>{elapsed}</button>
          </Tooltip>
        ) : (
          <span className={styles.time} aria-label={isLive ? `Recording ${elapsed}` : undefined}>{isLive ? elapsed : WAITING[phase]}</span>
        )}
        {isLive && (
          <Tooltip text="Stop recording" placement="below">
            <button type="button" aria-label="Stop recording" className={styles.stop} onClick={onStop}>
              <Icon name="stop" size={12} />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  )
}
