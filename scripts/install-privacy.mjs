// The root postinstall runs on developer clones, but not packaged builds or CI.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const automatic = process.argv.includes('--auto')
if (automatic && (process.env.CI || !existsSync('.git'))) process.exit(0)

for (const executable of ['python3', 'python', 'py']) {
    const probe = spawnSync(executable, ['-I', '-c', 'import sys; sys.exit(sys.version_info < (3, 9))'])
    if (probe.status !== 0) continue
    const result = spawnSync(executable, ['-I', '-B', 'scripts/privacy_guard.py', 'install'], { stdio: 'inherit' })
    if (result.status === 0) process.exit(0)
    break
}

console.error('HapiX privacy hooks were not installed. Check Python 3.9+, Git and existing hooks, then run bun run privacy:install.')
process.exit(automatic ? 0 : 1)
