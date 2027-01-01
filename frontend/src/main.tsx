import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './styles/index.css'
import { initShell } from './lib/shellBridge'
import { initInputModality } from './lib/inputModality'
import { preloadKatex } from './components/reader/MathRenderer'

initShell()
initInputModality()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

preloadKatex()
