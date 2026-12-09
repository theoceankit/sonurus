import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useApi } from '../../api/ApiProvider'
import { queryKeys, useQueue } from '../../api/queries'
import { DEFAULT_HANDLE_FORMAT } from '../../api/types'
import { Button } from '../../components/Button/Button'
import { FieldRow } from '../../components/FieldRow/FieldRow'
import { SectionCard } from '../../components/SectionCard/SectionCard'
import { toast } from '../../components/Toast/toast-store'
import { Tooltip } from '../../components/Tooltip/Tooltip'
import { DEFAULT_SETTINGS, settingsStore } from '../../platform/settings'
import { useLingering } from '../../presence'
import { gpuFor } from '../../settings/gpu'
import { useRecording } from '../../recording/RecordingProvider'
import { ConfirmDialog, type ConfirmPrompt } from './ConfirmDialog'
import { dataResetBlockReason, defaultSettingsPatch, formatDataResetSummary } from './data-reset'
import styles from './Settings.module.css'

type Step = { prompt: ConfirmPrompt; run: () => Promise<void> }

const RESET: ConfirmPrompt = {
  title: 'Reset preferences?',
  body: 'Every preference in Settings goes back to its default: automatic language detection, 100% scale and the default model. '
    + 'The MCP server is turned off and Use GPU is turned back on. Transcripts, downloaded models and recordings are kept.',
  confirmLabel: 'Reset',
}

const DELETE_ALL: ConfirmPrompt = {
  title: 'Delete all data?',
  body: 'All transcripts and their notes, all speakers and their voice profiles and the recordings made in Sonorus are deleted. '
    + 'This cannot be undone. Audio files you imported stay where they are; downloaded models and preferences are kept, '
    + 'but the MCP server is turned off and Use GPU is turned back on. Calendars stay and their events are read again.',
  confirmLabel: 'Delete everything',
}

const bridge = () => (typeof window === 'undefined' ? undefined : window.electronAPI)

export function DataSection() {
  const api = useApi()
  const queries = useQueryClient()
  const queue = useQueue().data
  const [step, setStep] = useState<Step | null>(null)
  const confirmation = useLingering(step)
  const recording = useRecording().phase !== 'idle'
  const blocked = dataResetBlockReason(!!queue?.running_job_id, recording)

  const reset = async () => {
    await settingsStore().patch(defaultSettingsPatch(DEFAULT_SETTINGS))
    await bridge()?.setZoom(DEFAULT_SETTINGS.scale / 100).catch(() => {})
    // The backend keeps these: it makes the handles, answers /mcp and picks the jobs' device.
    await api.setHandleFormat(DEFAULT_HANDLE_FORMAT)
      .then(format => queries.setQueryData(queryKeys.handleFormat, format))
      .catch(() => {})
    await api.setMcpEnabled(false)
      .then(enabled => queries.setQueryData(queryKeys.mcpEnabled, enabled))
      .catch(() => {})
    await api.setUseGpu(true).then(() => gpuFor(api).refresh()).catch(() => {})
    toast({ message: 'Preferences reset to defaults.' })
  }

  const deleteAll = async () => {
    try {
      const summary = await api.resetData()
      toast({ message: formatDataResetSummary(summary) })
    } catch (error) {
      toast({ message: `Could not delete data: ${(error as Error).message}`, type: 'error' })
    }
    await Promise.all([
      queries.invalidateQueries({ queryKey: queryKeys.transcripts }),
      queries.invalidateQueries({ queryKey: queryKeys.speakers }),
      queries.invalidateQueries({ queryKey: queryKeys.queue }),
      // The backend turns the MCP server off with the data.
      queries.invalidateQueries({ queryKey: queryKeys.mcpEnabled }),
    ])
    queries.removeQueries({ queryKey: queryKeys.notes })
    // The backend turns Use GPU back on with its other settings.
    void gpuFor(api).refresh()
    // The calendars stay, without their events: read again at once.
    void window.electronAPI.refreshCalendars().catch(() => {})
  }

  const deleteButton = <Button variant="danger" size="small" disabled={!!blocked} onClick={() => setStep({ prompt: DELETE_ALL, run: deleteAll })}>Delete</Button>
  return (
    <>
      <SectionCard title="Reset to defaults">
        <FieldRow label="Reset preferences" hint="Transcripts, downloaded models and recordings are kept.">
          <Button variant="secondary" size="small" onClick={() => setStep({ prompt: RESET, run: reset })}>Reset</Button>
        </FieldRow>
      </SectionCard>
      <SectionCard title="Delete all data">
        <FieldRow label="Start over with an empty library" hint="Deletes every transcript, note, speaker and recording made in Sonorus. This cannot be undone.">
          {blocked
            // A disabled button gets no pointer events: the tooltip hangs on a wrapper.
            ? <Tooltip text={blocked}><span className={styles.blocked} tabIndex={0} aria-label={`Delete all data: ${blocked}`}>{deleteButton}</span></Tooltip>
            : deleteButton}
        </FieldRow>
      </SectionCard>
      {confirmation.value && (
        <ConfirmDialog
          key={confirmation.key}
          prompt={confirmation.value.prompt}
          open={confirmation.open}
          onConfirm={confirmation.value.run}
          onClose={() => setStep(null)}
          onExited={confirmation.exited}
        />
      )}
    </>
  )
}
