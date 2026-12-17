import { connectorSecretDelete, connectorSecretRead, connectorSecretWrite } from '../accounts'

export interface ConnectorSecretBackend {
  read(connectorId: string, accountId: string): Promise<string | null>
  write(connectorId: string, accountId: string, payloadJson: string): Promise<boolean>
  remove(connectorId: string, accountId: string): Promise<boolean>
}

const KEYCHAIN_BACKEND: ConnectorSecretBackend = {
  read: connectorSecretRead,
  write: connectorSecretWrite,
  remove: connectorSecretDelete
}

export class ConnectorSecretStore {
  constructor(private readonly backend: ConnectorSecretBackend = KEYCHAIN_BACKEND) {}

  getSecret(connectorId: string, accountId: string): Promise<string | null> {
    return this.backend.read(connectorId, accountId)
  }

  setSecret(connectorId: string, accountId: string, payloadJson: string): Promise<boolean> {
    return this.backend.write(connectorId, accountId, payloadJson)
  }

  deleteSecret(connectorId: string, accountId: string): Promise<boolean> {
    return this.backend.remove(connectorId, accountId)
  }
}
