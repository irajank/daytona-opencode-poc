import { Daytona } from '@daytonaio/sdk'
import type { Sandbox } from '@daytonaio/sdk'

export interface SandboxSession {
  sandbox: Sandbox
  daytona: Daytona
}

export async function createSandbox(): Promise<SandboxSession> {
  const daytona = new Daytona()

  console.log('[sandbox] Creating Daytona sandbox...')
  const sandbox = await daytona.create({
    language: 'typescript',
    autoStopInterval: 30,
  })

  const homeDir = await sandbox.getUserHomeDir()
  console.log(`[sandbox] Ready — id: ${sandbox.id}, home: ${homeDir}`)

  return { sandbox, daytona }
}

export async function destroySandbox({ sandbox, daytona }: SandboxSession): Promise<void> {
  console.log(`[sandbox] Destroying sandbox ${sandbox.id}...`)
  await daytona.delete(sandbox)
  console.log('[sandbox] Destroyed.')
}
