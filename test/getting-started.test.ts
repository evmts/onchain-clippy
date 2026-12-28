import { expect, test } from 'bun:test'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repository } from '../packages/light-client/package.json'

const root = new URL('../', import.meta.url)
const repo = repository.url.replace(/\.git$/, '')

test('the published repository directory points to the light client', () => {
	expect(repository.directory).toBe('packages/light-client')
})

for (const guide of ['README.md', 'packages/light-client/docs/README.md']) {
	test(`${guide} clones the project and enters it before running Compose`, async () => {
		const text = await Bun.file(new URL(guide, root)).text()
		const setup = text.match(/^git clone (\S+)\s+cd (\S+)\s+docker compose /m)
		expect(setup?.[1]?.replace(/\.git$/, '')).toBe(repo)
		expect(setup?.[2]).toBe(basename(repo))
	})
}

test('the CI badge reports this repository’s workflow', async () => {
	const readme = await Bun.file(new URL('README.md', root)).text()
	const workflow = `${repo}/actions/workflows/bun.yml`
	expect(readme).toContain(`(${workflow}/badge.svg)](${workflow})`)
})

test('the extension identifies its limits and links directly to light client setup', async () => {
	const popup = await Bun.file(new URL('app/extension/src/popup.html', root)).text()
	const readme = await Bun.file(new URL('README.md', root)).text()
	expect(readme).toContain('## 🚀 Getting Started')
	expect(popup).toMatch(/prototype/i)
	expect(popup).toContain('doesn’t show transaction warnings')
	const link = popup.match(/<a\b([^>]*)>([^<]*)<\/a>/)
	expect(link?.[1]).toContain(`href="${repo}#-getting-started"`)
	expect(link?.[1]).toContain('target="_blank"')
	expect(link?.[1]).toContain('rel="noopener noreferrer"')
	expect(link?.[1]).not.toContain('tabindex="-1"')
	expect(link?.[2]).toMatch(/getting started/i)
})

test('the documented Compose service forwards the endpoint to the default command', async () => {
	const endpoint = 'https://rpc.example.invalid'
	const compose = (...args: string[]) => {
		const result = Bun.spawnSync(['docker', 'compose', 'config', ...args], {
			cwd: fileURLToPath(root),
			env: { ...process.env, EXECUTION_RPC_URL: endpoint },
		})
		expect(result.exitCode).toBe(0)
		return result.stdout.toString().trim()
	}
	expect(compose('--services')).toBe('helios')
	const service = JSON.parse(compose('--format', 'json')).services.helios
	expect(service.platform).toBe('linux/amd64')
	expect(service.environment.EXECUTION_RPC_URL).toBe(endpoint)
	expect(service.command ?? null).toBeNull()
	expect(service.entrypoint ?? null).toBeNull()
	for (const guide of ['README.md', 'packages/light-client/docs/README.md']) {
		const text = await Bun.file(new URL(guide, root)).text()
		expect(text).toContain('docker compose config --services\n')
		expect(text).toContain('docker compose run --build --rm --service-ports helios\n')
	}
})

test('the image rejects an unset or empty endpoint before launching Helios', async () => {
	const image = await Bun.file(new URL('Dockerfile', root)).text()
	const commands = image.split('\n').filter((line) => line.startsWith('CMD '))
	expect(commands).toHaveLength(1)
	const command: string[] = JSON.parse(commands[0].slice('CMD '.length))
	expect(command).toEqual([
		'/bin/sh',
		'-c',
		'exec /usr/local/bin/helios ethereum --execution-rpc "${EXECUTION_RPC_URL:?Set EXECUTION_RPC_URL at runtime}"',
	])
	for (const args of [[], ['EXECUTION_RPC_URL=']]) {
		const result = Bun.spawnSync(['env', '-i', ...args, ...command])
		expect(result.exitCode).not.toBe(0)
		expect(result.stderr.toString()).toContain('Set EXECUTION_RPC_URL at runtime')
	}
})
