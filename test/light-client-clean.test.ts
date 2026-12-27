import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('clean removes stale declarations and preserves the source tree', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'light-client-clean-'))
	try {
		const manifest = Bun.file(new URL('../packages/light-client/package.json', import.meta.url))
		await Bun.write(join(cwd, 'package.json'), manifest)
		const stale = join(cwd, 'types/stale.d.ts')
		const source = join(cwd, 'src/index.ts')
		await Bun.write(stale, 'export type Stale = string')
		await Bun.write(source, 'export {}')
		const clean = Bun.spawn([process.execPath, 'run', 'clean'], { cwd })
		expect(await clean.exited).toBe(0)
		expect(await Bun.file(stale).exists()).toBe(false)
		expect(await Bun.file(source).text()).toBe('export {}')
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
})
