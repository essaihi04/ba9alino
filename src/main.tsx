import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { startPhoneTables } from './lib/phoneTables'

// Fonctionnement hors ligne : l'application est gardée sur l'appareil
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Service worker non installé', err))
  })
}

startPhoneTables()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
