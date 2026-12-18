import React from 'react'
import ReactDOM from 'react-dom/client'
import './popup.css'
import App from './App'
import { UiProvider } from '../shared/ui/theme'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <UiProvider>
      <App />
    </UiProvider>
  </React.StrictMode>
)
