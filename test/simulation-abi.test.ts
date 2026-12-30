import { expect, spyOn, test } from 'bun:test'
import { whatsabi } from '@shazow/whatsabi'
import { resolveSimulateArgs } from '../app/extension/src/entries/background/simulate'

test('simulation keeps the anonymous flag on the correct event overload', async () => {
	const address = '0x1111111111111111111111111111111111111111'
	const input = { type: 'address', name: 'who', indexed: true }
	const hidden = { type: 'event', name: 'Update', anonymous: true, inputs: [input] } as const
	const visible = { type: 'event', name: 'Update', inputs: [{ type: 'uint256', name: 'total' }] } as const
	const read = { type: 'function', name: 'total', inputs: [], outputs: [], stateMutability: 'view' } as const
	// Verified contracts supply a full JSON ABI in addition to WhatsABI's inferred shapes.
	const loaded = { address, abi: [visible, read, hidden], proxies: [] }
	const lookup = spyOn(whatsabi, 'autoload').mockResolvedValue(
		loaded as unknown as Awaited<ReturnType<typeof whatsabi.autoload>>,
	)
	try {
		const { abi } = await resolveSimulateArgs(address, 1)
		expect(abi).toEqual([visible, read, hidden])
	} finally {
		lookup.mockRestore()
	}
})
