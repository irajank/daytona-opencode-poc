import type { Sandbox } from '@daytonaio/sdk'

const ASTRO_REPO = 'https://github.com/irajank/blog-astro'

export async function cloneAstroProject(sandbox: Sandbox, destDir = 'astro-app'): Promise<string> {
  const homeDir = (await sandbox.getUserHomeDir()) ?? '/root'
  const projectPath = `${homeDir}/${destDir}`

  console.log(`[clone] Cloning astro-boilerplate → ${projectPath}`)
  await sandbox.git.clone(ASTRO_REPO, projectPath, 'main')

  console.log(`[clone] Installing dependencies...`)
  await sandbox.process.executeCommand('npm install', projectPath, undefined, 120)

  console.log(`[clone] Astro project ready at ${projectPath}`)
  return projectPath
}
