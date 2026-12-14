import type { Meta, StoryObj } from '@storybook/react-vite'
import styles from './EmptyState.stories.module.css'
import { StartingScreen } from './StartingScreen'

const meta: Meta<typeof StartingScreen> = {
  title: 'Screens/Home/Starting',
  component: StartingScreen,
  parameters: { layout: 'fullscreen' },
}
export default meta

type Story = StoryObj<typeof StartingScreen>

// The window as it opens, before the backend answers.
export const InTheWindow: Story = { render: () => <div className={styles.window}><StartingScreen /></div> }

export const Minimum: Story = { render: () => <div className={styles.minimum}><StartingScreen /></div> }
