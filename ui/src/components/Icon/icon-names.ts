// One entry per file in assets/icons; Icon.test.tsx keeps the two in step.
export const iconNames = [
  'add', 'alert', 'alignment', 'analytics', 'api-keys', 'archive', 'arrow-left', 'arrow-right',
  'assign-speaker', 'bold', 'bookmark', 'calendar', 'calendar-event', 'change-speaker', 'check', 'checkbox', 'chevron-down', 'chevron-right', 'clock', 'close', 'collapse', 'comment',
  'copy', 'delete', 'diarization-model', 'download', 'edit', 'expand', 'export', 'external-link', 'eye', 'eye-off', 'file-audio', 'file-json', 'file-markdown', 'file-text', 'folder',
  'forward', 'globe', 'highlight', 'home', 'info', 'inspector', 'interface', 'italic', 'lightbulb', 'link', 'list-bullet', 'list-numbered', 'menu', 'microphone', 'microphone-and-system', 'microphone-off',
  'models', 'moon', 'more', 'notification', 'pause', 'pin', 'play', 'play-outline', 'privacy', 'quote',
  'retry', 'rewind', 'search', 'settings', 'share', 'sidebar-toggle', 'skip-back', 'skip-forward',
  'sparkle', 'speaker-unknown', 'speakers', 'stop', 'success', 'sun', 'swap', 'system', 'system-audio', 'system-audio-off', 'volume', 'warning', 'waveform', 'whisper-model', 'wrap',
] as const

export type IconName = (typeof iconNames)[number]
