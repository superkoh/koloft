import { app } from 'electron'
import { lockThePackagedApp } from './packagedLocks'

// ADR-0060
if (!app.isPackaged || lockThePackagedApp()) require('./index.js')
