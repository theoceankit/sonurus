import { useCallback, useRef } from 'react'
import { useReadHighlights, useReadNote } from '../../api/queries'
import type { Speaker, Transcript } from '../../api/types'
import { exportParts } from '../../components/ExportSheet/export-choices'
import { noteMarkdown } from '../../components/NoteEditor/note-markdown'
import { toast } from '../../components/Toast/toast-store'
import type { ExportFormat } from '../../platform/electron-api'
import { settingsStore } from '../../platform/settings'
import { exportChoices } from './export-settings'
import { speakerFinder } from './note-speakers'
import type { TranscriptTurn } from './transcript'
import { exportContent, headingsBelowNotes } from './transcript-export'

// Export in the header: the file picked in its sheet, with what its Options ask for,
// into the place picked in the save dialog. Without speech it is the note alone.
// The note comes from the cache, which has what the editor holds, saved or not, and so
// do the highlights.
export function useTranscriptExport(transcript: Transcript, title: string, turns: readonly TranscriptTurn[], speakers: readonly Speaker[]) {
  const readNote = useReadNote()
  const readHighlights = useReadHighlights()
  const running = useRef(false)
  const { id, language, diarized } = transcript

  return useCallback(async (format: ExportFormat) => {
    if (running.current) return
    running.current = true
    try {
      const choices = exportChoices(await settingsStore().read())
      // Whether the note has anything in it is known once it is read.
      const parts = exportParts(choices, { hasSpeech: turns.length > 0, hasNote: true })
      let note: string | null | undefined
      if (parts.notes) {
        const { content } = await readNote(id)
        // Under the transcript's "# Notes" in Markdown, the note's headings go one level down.
        const below = format === 'md' && parts.transcript
        note = content ? noteMarkdown(below ? headingsBelowNotes(content) : content, speakerFinder(speakers)) || null : null
      }
      const highlights = parts.transcript && choices.highlights ? await readHighlights(id) : undefined
      const text = exportContent(
        format,
        { title, language, turns, note, diarized, highlights, transcript: parts.transcript },
        { timestamps: choices.timestamps, speakers: choices.speakers, speakerLabel: choices.speakerLabel },
      )
      const result = await window.electronAPI.saveExport({ title, format, text })
      if (result.status === 'saved') toast({ message: 'Exported' })
      if (result.status === 'failed') toast({ message: `Failed to export: ${result.message}`, type: 'error' })
    } catch (error) {
      toast({ message: `Failed to export: ${error instanceof Error ? error.message : String(error)}`, type: 'error' })
    } finally {
      running.current = false
    }
  }, [id, language, diarized, title, turns, speakers, readNote, readHighlights])
}

// Audio in Export: the recording's sound as an mp3, into the place picked in the save
// dialog. The backend encodes it, which for a long recording takes a while, so a toast
// stays up from the dialog closing to the file being written. A short one is written
// before the toast would show, and has none.
const PROGRESS_DELAY_MS = 400

export function useAudioExport(transcriptId: number, title: string) {
  const running = useRef(false)
  return useCallback(async () => {
    if (running.current) return
    running.current = true
    let hideProgress: (() => void) | undefined
    let showProgress: ReturnType<typeof setTimeout> | undefined
    const stopProgress = () => { clearTimeout(showProgress); hideProgress?.() }
    try {
      const result = await window.electronAPI.saveAudioExport({ title, transcriptId }, () => {
        showProgress = setTimeout(() => { hideProgress = toast({ message: 'Exporting audio…', duration: Infinity }) }, PROGRESS_DELAY_MS)
      })
      stopProgress()
      if (result.status === 'saved') toast({ message: 'Exported' })
      if (result.status === 'failed') toast({ message: `Failed to export: ${result.message}`, type: 'error' })
    } catch (error) {
      stopProgress()
      toast({ message: `Failed to export: ${error instanceof Error ? error.message : String(error)}`, type: 'error' })
    } finally {
      running.current = false
    }
  }, [transcriptId, title])
}
