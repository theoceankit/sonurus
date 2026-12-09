import type { ReactNode } from 'react'
import { useModels, useModelsFolder } from '../../api/queries'
import type { ModelInfo } from '../../api/types'
import { Button } from '../../components/Button/Button'
import { FieldRow } from '../../components/FieldRow/FieldRow'
import { Icon } from '../../components/Icon/Icon'
import { Inline } from '../../components/Inline/Inline'
import { ModelRow, type ModelRowState } from '../../components/ModelRow/ModelRow'
import { SectionCard } from '../../components/SectionCard/SectionCard'
import { Select } from '../../components/Select/Select'
import { toast } from '../../components/Toast/toast-store'
import { Toggle } from '../../components/Toggle/Toggle'
import { Tooltip } from '../../components/Tooltip/Tooltip'
import type { ElectronSettings } from '../../platform/electron-api'
import { settingsStore, useSettings } from '../../platform/settings'
import { selectTranscribeModel } from '../../platform/transcribe-defaults'
import { useLingering } from '../../presence'
import { ConfirmDialog } from './ConfirmDialog'
import { useModelDelete } from './model-delete-action'
import { useModelDownloads, type ModelDownloads } from '../../transcribe/model-downloads'
import { modelState, settingsModelHint } from '../../transcribe/models'
import { downloadFailureText } from '../../transcribe/download-errors'
import styles from './Settings.module.css'

type TranscriptionModel = Extract<ModelInfo, { kind: 'whisper' | 'diarization' }>

// What a row shows of a model: installed per GET /models, downloading or failed per
// the downloads of the app (GET /models knows of neither).
export function rowState(installed: boolean, modelId: string, downloads: ModelDownloads): { state: ModelRowState; pct?: number; error?: ReactNode } {
  if (installed) return { state: 'installed' }
  const download = downloads.download(modelId)
  if (download) return { state: 'downloading', pct: download.pct }
  const failure = downloads.failure(modelId)
  return failure ? { state: 'failed', error: downloadFailureText(failure) } : { state: 'available' }
}

export function Loading({ models }: { models: ReturnType<typeof useModels> }) {
  return <p className={styles.quiet}>{models.isError ? 'The transcription service does not answer.' : 'Checking models…'}</p>
}

// The last part of a path, on any OS: .models of the data directory.
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

// Where the backend keeps every model, on a line of its own under a card's
// description: the folder by its name, the whole path in the tooltip. The name
// opens the folder; main opens the folder the backend names, the window passes
// no path. Before the first download there is no folder to open, and the name is
// only text.
export function ModelsFolderLine() {
  const folder = useModelsFolder().data
  if (!folder) return null
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
  const show = async () => {
    const error = await bridge!.showModelsFolder()
    if (error) toast({ message: `Could not open the models folder: ${error}`, type: 'error' })
  }
  const name = folderName(folder.path)
  const opens = folder.exists && !!bridge
  return (
    <span className={styles.folderLine}>
      {folder.exists ? 'Every downloaded model is kept in the ' : 'Downloaded models will be kept in the '}
      <Tooltip text={folder.path}>
        {opens
          ? <button type="button" className={styles.link} onClick={() => void show()}>{name}</button>
          // Focusable, so the keyboard reaches the path in the tooltip too.
          : <span className={styles.folderName} tabIndex={0}>{name}</span>}
      </Tooltip>
      {' folder.'}
    </span>
  )
}

// Text of a recording while it records, by a light Whisper model on the processor,
// apart from the full transcription after it. The model is downloaded here too; a
// recording started without it records without live text.
function LiveTranscriptionCard({ models, settings, downloads }: { models: readonly ModelInfo[]; settings: ElectronSettings; downloads: ModelDownloads }) {
  const whisper = models.filter((model): model is TranscriptionModel => model.kind === 'whisper')
  const chosen = whisper.find(model => model.id === settings.liveTranscriptionModel)
  const on = settings.liveTranscription
  const download = chosen && !chosen.installed ? downloads.download(chosen.id) : null
  const note = on && chosen && !chosen.installed && (
    <Inline gap={2} justify="between" role="status" className={styles.languageNotice}>
      <span>
        {chosen.name} is not downloaded
        {download && ` — downloading ${Math.round(download.pct)}%`}
      </span>
      {download
        ? <Button variant="ghost" size="small" onClick={() => void downloads.cancel(chosen.id)}>Cancel</Button>
        : <Button variant="secondary" size="small" icon="download" onClick={() => void downloads.start(chosen.id)}>{`Download (${chosen.size})`}</Button>}
    </Inline>
  )
  return (
    <SectionCard
      title="Live transcription"
      description="While a recording runs, a small Whisper model writes its text on the recording's page, without speakers. The full transcription still runs once the recording stops."
    >
      <FieldRow label="Text while recording" hint="Uses some of the processor while recording.">
        <Toggle label="Text while recording" checked={on} onChange={value => void settingsStore().patch({ liveTranscription: value })} />
      </FieldRow>
      <FieldRow label="Live model" hint="Base keeps up on most computers; larger models may fall behind." note={note || undefined}>
        <Select
          aria-label="Live model"
          value={settings.liveTranscriptionModel}
          options={whisper.map(model => ({ value: model.id, label: model.name, meta: model.installed ? undefined : model.size }))}
          disabled={!on}
          onValueChange={value => void settingsStore().patch({ liveTranscriptionModel: value })}
        />
      </FieldRow>
    </SectionCard>
  )
}

export function ModelsSection() {
  const models = useModels()
  const settings = useSettings()
  const downloads = useModelDownloads()
  const deletion = useModelDelete()
  const confirmation = useLingering(deletion.toConfirm)
  if (!models.data || !settings) return <Loading models={models} />
  const state = modelState(models.data, settings)
  const hint = settingsModelHint(state)
  const rows = models.data.filter((model): model is TranscriptionModel => model.kind !== 'alignment')
  const row = (model: TranscriptionModel) => {
    const isDefault = model.kind === 'whisper' && model.installed && state.model === model.id
    return (
      <ModelRow
        key={model.id}
        icon={model.kind === 'whisper' ? 'whisper-model' : 'diarization-model'}
        name={model.name}
        // The size and the speed; a model without a speed of its own (diarization) shows "—".
        meta={[model.size, model.speed].filter(item => item && item !== '—')}
        // A bundled model (diarization) comes with the app: its row is installed and built in.
        // Only a broken installation lacks it, which the hint over the cards says.
        {...(model.bundled ? { state: 'installed' as const } : rowState(model.installed, model.id, downloads))}
        builtIn={model.bundled}
        selected={isDefault}
        onDownload={() => void downloads.start(model.id)}
        onCancel={() => void downloads.cancel(model.id)}
        onUse={model.kind === 'whisper' ? () => void selectTranscribeModel(model.id) : undefined}
        onDelete={() => deletion.request(model, model.name)}
        deleteBlocked={deletion.blocked(model)}
      />
    )
  }
  return (
    <>
      {hint && (
        <Inline gap={2} role="status" className={styles.languageNotice}>
          <Icon name="alert" />
          <span>{hint}</span>
        </Inline>
      )}
      <SectionCard
        title="Transcription"
        description={<>Whisper turns speech into text. The default one is used for new transcriptions.<ModelsFolderLine /></>}
      >
        {rows.filter(model => model.kind === 'whisper').map(row)}
      </SectionCard>
      <LiveTranscriptionCard models={models.data} settings={settings} downloads={downloads} />
      <SectionCard
        title="Speaker diarization"
        description="Tells the speakers apart and recognizes their voices in other recordings. It comes with Sonorus: nothing to download."
      >
        {rows.filter(model => model.kind === 'diarization').map(row)}
      </SectionCard>
      {confirmation.value && (
        <ConfirmDialog
          key={confirmation.key}
          prompt={confirmation.value.prompt}
          open={confirmation.open}
          onConfirm={deletion.confirm}
          onClose={deletion.close}
          onExited={confirmation.exited}
        />
      )}
    </>
  )
}
