import { Inline } from '../../components/Inline/Inline'
import { Sidebar } from '../../components/Sidebar/Sidebar'
import { Stack } from '../../components/Stack/Stack'
import { Titlebar } from '../../components/Titlebar/Titlebar'
import styles from './StartingScreen.module.css'

// The window while the backend starts (useBackendReady in App.tsx): the frame of the
// editor with nothing in it, and a calm line in the centre. Nothing here reaches the
// backend, so it is not a lost connection; the screens take over once it answers.
export function StartingScreen() {
  return (
    <Stack className={styles.screen}>
      <Titlebar disabled />
      <Inline gap={2} padding={2} align="stretch" className={styles.panels}>
        <aside aria-label="Recordings" className={styles.sidebar}>
          <Sidebar state="loading" />
        </aside>
        <main aria-label="Transcript" className={styles.centre}>
          <p role="status" className={styles.message}>Starting…</p>
        </main>
      </Inline>
    </Stack>
  )
}
