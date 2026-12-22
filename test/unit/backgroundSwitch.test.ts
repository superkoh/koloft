import { describe, expect, it } from 'vitest'
import { dispositionIn } from '../../src/main/backgroundSwitch'

const uid = (n: number): string => `<dict>
\t\t\t\t<key>CF$UID</key>
\t\t\t\t<integer>${n}</integer>
\t\t\t</dict>`

const item = (identifier: number, disposition: number): string => `\t\t<dict>
\t\t\t<key>$class</key>
\t\t\t${uid(9)}
\t\t\t<key>disposition</key>
\t\t\t<integer>${disposition}</integer>
\t\t\t<key>identifier</key>
\t\t\t${uid(identifier)}
\t\t\t<key>name</key>
\t\t\t${uid(2)}
\t\t</dict>`

// PLATFORM§96
const SWITCHES = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>$archiver</key>
\t<string>NSKeyedArchiver</string>
\t<key>$objects</key>
\t<array>
\t\t<string>$null</string>
${item(4, 9)}
\t\t<string>Koloft</string>
${item(6, 11)}
\t\t<string>8192.app.switched-off</string>
\t\t<true/>
\t\t<string>8192.app.switched-on</string>
\t</array>
</dict>
</plist>
`

describe('the “Allow in the Background” switch macOS keeps for an app', () => {
  // PLATFORM§96
  it('is read from the item with that app’s own name, whatever other apps’ items stand before it, and an app never listed has none', () => {
    expect(dispositionIn(SWITCHES, 'app.switched-off')).toBe(9)
    expect(dispositionIn(SWITCHES, 'app.switched-on')).toBe(11)
    expect(dispositionIn(SWITCHES, 'app.never-listed')).toBeUndefined()
  })
})
