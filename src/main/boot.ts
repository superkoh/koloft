import { app } from 'electron'
import { lockThePackagedApp } from './packagedLocks'

// ADR-0058
if (!app.isPackaged || lockThePackagedApp()) require('./index.js')
