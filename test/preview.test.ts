import { expect, test } from 'bun:test'
import { getManifest } from '../app/extension/manifest.config'
import { callParameters, previewRequest } from '../app/extension/src/entries/background/preview'

const input = {
	chainId: '0xa',
	from: '0x1111111111111111111111111111111111111111',
	to: '0x2222222222222222222222222222222222222222',
	data: '0xd0e30db0',
}

test('the extension does not inject a wallet or rewrite page globals', () => {
	const scripts = getManifest({}).content_scripts
	expect(scripts.some((entry) => 'world' in entry && entry.world === 'MAIN')).toBe(false)
})

test('payable previews preserve the requested chain and exact wei amount', () => {
	const abi = [{ type: 'function', name: 'deposit', inputs: [], outputs: [], stateMutability: 'payable' }] as const
	const request = previewRequest({ ...input, value: '0x20000000000001' })
	expect(request.chainId).toBe(10)
	expect(callParameters(request, abi)).toMatchObject({ functionName: 'deposit', value: 9007199254740993n })
	expect(previewRequest(input).value).toBe(0n)
})

test('incomplete calls are rejected before resolving an ABI', () => {
	for (const invalid of [{ data: '0x' }, { to: '' }, { chainId: undefined }, { chainId: 0 }, { value: -1 }]) {
		expect(() => previewRequest({ ...input, ...invalid })).toThrow()
	}
})

test('the container requires its RPC URL at runtime', async () => {
	const image = await Bun.file(new URL('../Dockerfile', import.meta.url)).text()
	const command = image.split('\n').find((line) => line.startsWith('CMD '))
	expect(command).toContain('EXECUTION_RPC_URL:?')
	expect(command).not.toContain('://')
})

test('non-hex calldata is rejected even with an even length and a valid selector', () => {
	expect(() => previewRequest({ ...input, data: '0xd0e30db0zz' })).toThrow('calldata')
	expect(previewRequest({ ...input, data: '0xd0e30db000' }).data).toBe('0xd0e30db000')
})

test('unsafe numeric quantities fail instead of rounding the preview', () => {
	const value = '9007199254740993'
	expect(previewRequest({ ...input, value }).value).toBe(9007199254740993n)
	expect(() => previewRequest({ ...input, value: Number(value) })).toThrow()
	expect(() => previewRequest({ ...input, chainId: value })).toThrow('chain ID')
})
