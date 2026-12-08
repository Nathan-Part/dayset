import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { CrashGuard } from './components/CrashScreen'
import './index.css'
import { TimerStartProvider } from './lib/timerStart'
import { ToastProvider } from './lib/toast'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashGuard>
      <ToastProvider>
        <TimerStartProvider>
          <App />
        </TimerStartProvider>
      </ToastProvider>
    </CrashGuard>
  </StrictMode>,
)
