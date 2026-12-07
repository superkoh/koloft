import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installTitleTips } from './titleTips'
import { placePluginUi } from './pluginUi'
import { watchTheHostInputMethod } from './hostInputMethod'

installTitleTips()
watchTheHostInputMethod()
placePluginUi()

createRoot(document.getElementById('root')!).render(<App />)
