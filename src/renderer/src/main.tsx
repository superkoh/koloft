import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installTitleTips } from './titleTips'
import { dropTheRestOfADoubleClickThatOpenedAWindow } from './openingDoubleClick'
import { placePluginUi } from './pluginUi'
import { watchTheHostInputMethod } from './hostInputMethod'

installTitleTips()
dropTheRestOfADoubleClickThatOpenedAWindow()
watchTheHostInputMethod()
placePluginUi()

createRoot(document.getElementById('root')!).render(<App />)
