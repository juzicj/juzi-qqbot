import { MantineProvider } from '@mantine/core'
import '@mantine/core/styles.css'
import './motion.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { theme } from './theme'

createRoot(document.getElementById('root')!).render(
  <MantineProvider theme={theme} defaultColorScheme="light">
    <App />
  </MantineProvider>,
)
