import { useEffect, useState, useSyncExternalStore } from 'react'

export type PlaybackStatus = 'empty' | 'loading' | 'ready' | 'error'

export interface PlaybackState {
  currentTime: number
  duration: number
  paused: boolean
  rate: number
  volume: number
  status: PlaybackStatus
}

export interface Playback {
  getState(): PlaybackState
  subscribe(listener: () => void): () => void
  load(src: string | null): void
  // After a failed load: tries the same source again and goes back to where it was.
  reload(): void
  toggle(): void
  seek(seconds: number): void
  setRate(rate: number): void
  setVolume(volume: number): void
}

const EVENTS = [
  'durationchange', 'emptied', 'ended', 'pause', 'play', 'ratechange', 'seeked', 'seeking', 'timeupdate', 'volumechange',
]

// One audio element and its state, kept apart from any component: the player, a
// clip and the transcript can all follow it, each for what it needs.
export function createPlayback(audio: HTMLAudioElement = new Audio()): Playback {
  const listeners = new Set<() => void>()
  let status: PlaybackStatus = 'empty'
  let resumeAt: number | null = null

  const read = (): PlaybackState => ({
    currentTime: audio.currentTime,
    duration: audio.duration,
    paused: audio.paused,
    rate: audio.playbackRate,
    volume: audio.volume,
    status,
  })

  let state = read()
  const update = () => {
    state = read()
    listeners.forEach(listener => listener())
  }
  const setStatus = (next: PlaybackStatus) => {
    status = next
    update()
  }

  EVENTS.forEach(type => audio.addEventListener(type, update))
  audio.addEventListener('loadedmetadata', () => {
    if (resumeAt !== null) audio.currentTime = resumeAt
    resumeAt = null
    setStatus('ready')
  })
  audio.addEventListener('error', () => {
    if (status === 'empty') return
    resumeAt = state.currentTime
    setStatus('error')
  })

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load(src) {
      resumeAt = null
      if (src) {
        audio.src = src
        setStatus('loading')
      } else if (status !== 'empty') {
        audio.pause()
        audio.removeAttribute('src')
        status = 'empty'
        audio.load()
        update()
      }
    },
    reload() {
      if (status !== 'error') return
      audio.load()
      setStatus('loading')
    },
    toggle() {
      if (audio.paused) audio.play().catch(() => {})
      else audio.pause()
    },
    // While the source loads, or after it failed, the seek waits for the metadata, as
    // the place to go back to does. With nothing loaded there is nowhere to go.
    seek(seconds) {
      if (status === 'empty') return
      if (status !== 'ready') {
        resumeAt = seconds
        return
      }
      audio.currentTime = seconds
      update()
    },
    setRate(rate) {
      // Loading a source goes back to the default rate.
      audio.defaultPlaybackRate = rate
      audio.playbackRate = rate
      update()
    },
    setVolume(volume) {
      audio.volume = volume
      audio.muted = volume === 0
      update()
    },
  }
}

// Seeks once a source is there: a recording just opened gets its audio only after
// its transcript has loaded. Returns a way to call it off.
export function seekOnceLoaded(playback: Playback, seconds: number): () => void {
  if (playback.getState().status !== 'empty') {
    playback.seek(seconds)
    return () => {}
  }
  const stop = playback.subscribe(() => {
    if (playback.getState().status === 'empty') return
    stop()
    playback.seek(seconds)
  })
  return stop
}

const whole = (state: PlaybackState) => state

// Renders only when what the selector returns changes.
export function usePlayback(playback: Playback): PlaybackState
export function usePlayback<T>(playback: Playback, selector: (state: PlaybackState) => T): T
export function usePlayback(playback: Playback, selector: (state: PlaybackState) => unknown = whole) {
  return useSyncExternalStore(playback.subscribe, () => selector(playback.getState()))
}

// A playback for one component's lifetime, on the given source. A load that failed
// is tried again when the source is reachable again.
export function useAudioPlayback(src: string | null, reachable = true): Playback {
  const [playback] = useState(() => createPlayback())
  useEffect(() => {
    playback.load(src)
    return () => playback.load(null)
  }, [playback, src])
  useEffect(() => {
    if (reachable) playback.reload()
  }, [playback, reachable])
  return playback
}
