import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = 'app/extension/dist/build'
const rawLimit = 1_659_392
const gzipLimit = 462_592

// The benchmark locates the build relative to its own URL. Never touch a real build.
function measure(files: Record<string, string | Uint8Array>) {
	const cwd = mkdtempSync(join(tmpdir(), 'frontend-budget-'))
	try {
		mkdirSync(join(cwd, 'bench'))
		copyFileSync(new URL('../bench/frontend.mjs', import.meta.url), join(cwd, 'bench/frontend.mjs'))
		for (const [name, contents] of Object.entries(files)) {
			const path = join(cwd, root, name)
			mkdirSync(dirname(path), { recursive: true })
			writeFileSync(path, contents)
		}
		const result = Bun.spawnSync(['node', '--experimental-vm-modules', 'bench/frontend.mjs'], { cwd })
		return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
}

// In descending gzip size, with script status independent of the file extension.
// Taking subsets preserves this reference order without sorting the benchmark output.
const optional = [
	{ name: 'assets/lazy/view.MjS', contents: 'import "./never-linked.js"', script: true },
	{ name: 'assets/theme.CSS', contents: 'body{color:#abc}', script: false },
	{ name: 'popup.html', contents: '<p>λ🌎</p>', script: false },
	{ name: 'assets/code.wasm', contents: Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 255), script: false },
	{ name: 'entry.js', contents: 'throw 0', script: true },
]

for (let mask = 0; mask < 1 << optional.length; mask++) {
	const selected = optional.filter((_, index) => mask & (1 << index))
	// This is largest by raw size, smallest by gzip, and distinguishes levels 1 and 6 on Node 26.
	const assets = [...selected, { name: 'base.css', contents: ' '.repeat(519), script: false }]
	test(`frontend budget for ${assets.map((file) => file.name).join(', ')}`, () => {
		const result = measure({
			...Object.fromEntries(assets.map(({ name, contents }) => [name, contents])),
			'entry.js.map': 'not JavaScript!',
			'assets/icon.png': 'image',
			'assets/font.woff2': 'font',
		})
		const scripts = assets.filter((asset) => asset.script).length
		if (!scripts) {
			expect(result.code).toBe(1)
			expect(result.stderr).toContain('No JavaScript')
			return
		}

		expect(result.code).toBe(0)
		const report = JSON.parse(result.stdout)
		const compressed = assets.map(({ name, contents }) => ({
			path: join(root, name),
			gzip: Bun.gzipSync(contents, { level: 6 }).length,
		}))
		expect(report.files).toBe(assets.length)
		expect(report.scripts).toBe(scripts)
		expect(report.totals.rawBytes).toBe(assets.reduce((sum, file) => sum + Buffer.byteLength(file.contents), 0))
		expect(report.totals.gzipBytes).toBe(compressed.reduce((sum, file) => sum + file.gzip, 0))
		expect(report.largest).toEqual(compressed.slice(0, 5))
		const samples: number[] = report.samples
		const median = report.totals.parseCpuMs
		expect(samples).toHaveLength(5)
		expect(samples.every((sample) => Number.isFinite(sample) && sample >= 0)).toBe(true)
		expect(samples).toContain(median)
		expect(samples.filter((sample) => sample <= median).length).toBeGreaterThanOrEqual(3)
		expect(samples.filter((sample) => sample >= median).length).toBeGreaterThanOrEqual(3)
	})
}

test('whitespace-only scripts do not satisfy the JavaScript requirement', () => {
	const result = measure({ 'empty.js': '', 'lazy/chunk.mjs': ' \n\t' })
	expect(result.code).toBe(1)
	expect(result.stderr).toContain('No JavaScript')
})

test('identical chunks at different paths and an empty script each count toward the build', () => {
	const chunk = 'export default 42'
	const result = measure({ 'a/index.js': chunk, 'b/index.js': chunk, 'empty.mjs': '' })
	expect(result.code).toBe(0)
	const report = JSON.parse(result.stdout)
	expect(report.scripts).toBe(3)
	expect(report.totals.rawBytes).toBe(2 * Buffer.byteLength(chunk))
	expect(report.totals.gzipBytes).toBe(2 * Bun.gzipSync(chunk).length + Bun.gzipSync('').length)
})

test('a valid entry cannot hide a syntax error in a lazy module', () => {
	const result = measure({ 'entry.js': 'export {}', 'lazy/broken.mjs': 'export const = 1' })
	expect(result.code).toBe(1)
	expect(result.stderr).toContain('SyntaxError')
})

const entry = 'export {}'

// A repeatable stream of incompressible bytes lets us cross the gzip budget alone.
function incompressibleBytes(size: number) {
	const data = new Uint8Array(size)
	let seed = 1234
	for (let i = 0; i < data.length; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
		data[i] = seed >>> 24
	}
	return data
}

// Size boundary fixtures with the same Node executable that runs the benchmark.
// Bun and Node can use different DEFLATE block sizes for incompressible data.
function nodeGzipSize(input: string | Uint8Array) {
	const script =
		"const bytes = require('node:fs').readFileSync(0); console.log(require('node:zlib').gzipSync(bytes, { level: 6 }).length)"
	return Number(execFileSync('node', ['-e', script], { input, encoding: 'utf8' }))
}

const data = incompressibleBytes(gzipLimit)
const overhead = nodeGzipSize(data) - data.length
const entrySize = nodeGzipSize(entry)

for (const excess of [0, 1]) {
	const boundary = excess ? 'one byte over the limit' : 'at the inclusive limit'
	test(`raw budget ${boundary}`, () => {
		const size = rawLimit + excess
		const result = measure({ 'entry.js': entry, 'style.css': ' '.repeat(size - entry.length) })
		const { totals } = JSON.parse(result.stdout)
		expect(totals.rawBytes).toBe(size)
		expect(totals.gzipBytes).toBeLessThan(gzipLimit)
		expect(result.code).toBe(excess === 0 ? 0 : 1)
		if (excess) expect(result.stderr).toContain('rawBytes exceeds the frontend budget by 1 (')
	})

	test(`gzip budget ${boundary}`, () => {
		// Trimming the final uncompressed DEFLATE block preserves the framing overhead.
		const size = gzipLimit + excess
		const payload = data.subarray(0, size - overhead - entrySize)
		const result = measure({ 'entry.js': entry, 'code.wasm': payload })
		const { totals } = JSON.parse(result.stdout)
		expect(totals.gzipBytes).toBe(size)
		expect(totals.rawBytes).toBeLessThan(rawLimit)
		expect(result.code).toBe(excess === 0 ? 0 : 1)
		if (excess) expect(result.stderr).toContain('gzipBytes exceeds the frontend budget by 1 (')
	})
}

test('the budget reports both overages when raw and compressed totals fail together', () => {
	const result = measure({
		'entry.js': entry,
		'style.css': ' '.repeat(rawLimit - gzipLimit),
		'code.wasm': incompressibleBytes(gzipLimit),
	})
	const { totals } = JSON.parse(result.stdout)
	expect(result.code).toBe(1)
	expect(totals.rawBytes).toBe(rawLimit + entry.length)
	expect(totals.gzipBytes).toBeGreaterThan(gzipLimit)
	expect(result.stderr).toContain(`rawBytes exceeds the frontend budget by ${entry.length} (`)
	expect(result.stderr).toContain(`gzipBytes exceeds the frontend budget by ${totals.gzipBytes - gzipLimit} (`)
})
