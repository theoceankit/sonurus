import type { StorybookConfig } from '@storybook/react-vite'

const config: StorybookConfig = {
  // A component's stories are titled by its folder under Components; the rest name
  // their group themselves (Foundations, Screens).
  stories: [
    { directory: '../src/components', titlePrefix: 'Components', files: '**/*.stories.tsx' },
    '../src/!(components)/**/*.stories.tsx',
  ],
  framework: '@storybook/react-vite',
  addons: ['storybook-addon-pseudo-states'],
  // Development tool only, and it stays quiet: no telemetry, no news feed.
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false },
}
export default config
