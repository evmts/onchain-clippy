import { expect, test } from 'bun:test'
import { basename } from 'node:path'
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
