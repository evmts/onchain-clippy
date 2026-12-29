import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Replay } from '../src/replay.js'

const expired = '0xd81b2f2e' + '0'.repeat(64)
const insufficient = '0xf96fb071' + '0'.repeat(64)

async function replay(result) {
	const provider = {
		async request({ method }) {
			assert.equal(method, 'eth_simulateV1')
			return [{ calls: [{ status: '0x0', ...result }] }]
		},
	}
	const [[call]] = await new Replay(provider).run([{ at: 1n, calls: [{ to: null }] }])
	return call
}

test('reads a revert from error.data when the node leaves returnData empty', async () => {
	for (const returnData of ['0x', undefined]) {
		const call = await replay({ returnData, error: { data: expired, message: 'execution reverted: custom error' } })
		assert.equal(call.ok, false)
		assert.equal(call.reason, 'AllowanceExpired')
	}
})

test('preserves nonempty returnData and ignores error data on success', async () => {
	const error = { data: expired }
	assert.equal((await replay({ returnData: insufficient, error })).reason, 'InsufficientAllowance')
	assert.equal((await replay({ status: '0x1', returnData: '0x', error })).reason, null)
})

test('keeps the message fallback for non-hex error data', async () => {
	for (const data of [{}, '0xd81b2f2e-not-bytes', null]) {
		const call = await replay({ returnData: '0x', error: { data, message: 'execution reverted: denied' } })
		assert.equal(call.reason, 'denied')
	}
})
