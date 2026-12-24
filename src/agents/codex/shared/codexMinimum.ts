// CODEX§7
export const MIN_CODEX_VERSION = '0.161.0'
export const TESTED_CODEX_VERSION = '0.180.0'
export const testedCodexVersion = (): string => TESTED_CODEX_VERSION

// CODEX§22
export const codexInstallCommand = (version: string): string =>
  `curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_RELEASE=${version} CODEX_NON_INTERACTIVE=1 sh`

export const CODEX_NOT_INSTALLED = `Install Codex CLI ${MIN_CODEX_VERSION} or newer to start Codex sessions.`
