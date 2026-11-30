import { useEffect, useState } from 'react'
import { useApi } from '../api/ApiProvider'
import type { RecordingLevels } from '../api/types'

const SILENT: RecordingLevels = { mic: null, system: null }

// How loud each source of the live recording is now, from WS /ws/recording/levels,
// only while it is live and the caller is on screen. The caller alone re-renders ten
// times a second, so it is the small control that shows them.
export function useRecordingLevels(live: boolean): RecordingLevels {
  const api = useApi()
  const [levels, setLevels] = useState<RecordingLevels>(SILENT)
  useEffect(() => {
    if (!live) return
    const unsubscribe = api.subscribeRecordingLevels(setLevels)
    return () => {
      unsubscribe()
      setLevels(SILENT)
    }
  }, [api, live])
  return levels
}
