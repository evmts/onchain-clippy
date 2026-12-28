import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_UINT256, PERMIT2, SELECTOR, encode } from '../src/abi.js'
import { encodeType, limitRequest, readCalls, readSignature } from '../src/decode.js'
import { examples } from '../src/examples.js'
import { http } from '../src/node.js'
import { readRequest } from '../src/request.js'
import { amount, date, parseAmount } from '../src/words.js'

const ME = '0x1111111111111111111111111111111111111111'
const APP = '0x2222222222222222222222222222222222222222'
const TOKEN = '0x3333333333333333333333333333333333333333'
const send = (data, extra) => ({ from: ME, to: TOKEN, data, ...extra })
const permit = () => JSON.parse(examples(1000).permit.request.params[1])

test('accepts the same call as a wallet request, a bare transaction and text', () => {
	const tx = send(encode(SELECTOR.approve, APP, 5n), { chainId: 1 })
	const shapes = [
		tx,
		JSON.stringify(tx),
		{ method: 'eth_sendTransaction', params: [tx] },
		{ from: ME, to: TOKEN, input: tx.data, chainId: '0x1' },
	]
	for (const shape of shapes) assert.deepEqual(readRequest(shape).calls, readRequest(tx).calls)
})

test('bad input says what to fix', () => {
	const cases = [
		['nope', /not JSON/],
		['[]', /one request/],
		['0x095ea7b3', /only the data field/],
		[{ to: TOKEN, data: '0x' }, /account that will sign/],
		[send('0x095'), /complete hex/],
		[send('0x', { value: 2 ** 60 }), /lost precision/],
		[send('0x', { value: -1 }), /precision|whole number/],
		[{ ...send('0x12'), input: '0x34' }, /different values/],
		[{ method: 'eth_accounts', params: [] }, /not a signing request/],
		[{ method: 'wallet_sendCalls', params: [{ calls: [] }] }, /no calls/],
	]
	for (const [input, message] of cases) assert.throws(() => readRequest(input), message)
	assert.throws(() => readRequest(send('0x'), { account: APP }), /different account/)
})

test('0X and mixed case hex cannot hide a spender', () => {
	const typed = permit()
	typed.message.spender = `0X${APP.slice(2)}`
	assert.equal(readSignature(typed, null).grants[0].spender, APP)
})

test('a signature is read by its signed type, not by what else is in the message', () => {
	const typed = permit()
	typed.message.allowed = false
	typed.message.holder = APP
	const { grants, type } = readSignature(typed, null)
	assert.equal(type, 'eip2612')
	assert.equal(grants[0].amount, MAX_UINT256)

	const renamed = permit()
	renamed.types.Permit[2].name = 'amount'
	assert.equal(readSignature(renamed, null), null, 'a type nobody accepts is not explained as a permit')
	const missing = permit()
	missing.types.Permit.pop()
	assert.equal(readSignature(missing, null), null)
})

test('a Permit2 message for another contract is not explained as Permit2', () => {
	const typed = JSON.parse(examples(1000).permit2.request.params[1])
	assert.equal(readSignature(typed, ME).grants[0].standard, 'permit2')
	typed.domain.verifyingContract = TOKEN
	assert.equal(readSignature(typed, ME), null)
})

test('encodeType survives types that refer to each other', () => {
	const types = { A: [{ type: 'B[]', name: 'b' }], B: [{ type: 'A', name: 'a' }] }
	assert.equal(encodeType(types, 'A'), 'A(B[] b)B(A a)')
})

test('nested and broken multicalls never throw', () => {
	const words = (...values) => values.map((value) => value.toString(16).padStart(64, '0')).join('')
	for (const body of [
		'',
		words(32n),
		words(32n, 9999n),
		words(1n),
		words(32n, 1n, 2n ** 200n),
		words(32n, 1n, 32n, 500n),
	]) {
		assert.deepEqual(readCalls([{ from: ME, to: TOKEN, data: `0x${SELECTOR.multicall}${body}`, value: 0n }]), [])
	}
	assert.deepEqual(readCalls([{ from: ME, to: TOKEN, data: '0x095ea7b3', value: 0n }]), [])
})

test('a smaller limit rewrites only the amount', () => {
	const request = readRequest(send(encode(SELECTOR.approve, APP, MAX_UINT256), { chainId: 1, nonce: '0x7' }))
	assert.deepEqual(limitRequest(request, 5n), send(encode(SELECTOR.approve, APP, 5n), { chainId: 1, nonce: '0x7' }))
	const typed = limitRequest(readRequest(examples(1000).permit.request), 5n)
	const message = JSON.parse(typed.params[1]).message
	assert.equal(message.value, '5')
	assert.equal(message.spender, permit().message.spender)
	assert.equal(limitRequest(readRequest(send(encode(SELECTOR.setApprovalForAll, APP, true))), 5n), null)
	assert.throws(() => limitRequest(readRequest(examples(1000).permit2.request), 1n << 161n), /too large/)
})

test('amounts round down and survive a round trip', () => {
	assert.equal(amount(1_250_000_000n, 6), '1,250')
	assert.equal(amount(1_999_999n, 6), '1.999999')
	assert.equal(amount(1_234_999_999n, 6), '1,234.99')
	assert.equal(amount(1n, 18), 'less than 0.000001')
	assert.equal(amount(0n, 18), '0')
	assert.equal(amount(7n, null), '7 units')
	assert.equal(amount(7n, 0), '7')
	assert.equal(parseAmount('1,250.5', 6), 1_250_500_000n)
	assert.equal(parseAmount('1,000,000', 0), 1_000_000n)
	// Many people write a half as 0,5. Reading it as 5 would allow ten times as much.
	for (const bad of ['', '-1', '1e6', '0.0000001', 'max', '0x10', '0,5', '1.234,5', '1,2', '1000,000'])
		assert.equal(parseAmount(bad, 6), null, bad)
	let seed = 7
	for (let index = 0; index < 2000; index++) {
		seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
		const value = BigInt(seed) ** BigInt(1 + (index % 3))
		const shown = amount(value, 18, 18)
		if (!shown.startsWith('less')) assert.ok(parseAmount(shown, 18) <= value)
	}
})

test('a busy node is asked once more before giving up', async () => {
	const answers = [new Response('slow down', { status: 429 }), Response.json({ result: '0x1' })]
	assert.equal(
		await http('http://node.test', { fetch: async () => answers.shift(), pause: 0 }).request({ method: 'eth_chainId' }),
		'0x1',
	)
	// Some nodes say it with HTTP 200.
	const polite = [{ error: { code: 15, message: 'Too Many Requests' } }, { result: '0x2' }]
	const fetch = async () => Response.json(polite.shift())
	assert.equal(await http('http://node.test', { fetch, pause: 0 }).request({ method: 'eth_chainId' }), '0x2')
	await assert.rejects(
		http('http://node.test', { fetch: async () => new Response('', { status: 503 }), pause: 0 }).request({
			method: 'eth_chainId',
		}),
		/HTTP 503/,
	)
})

test('dates beyond the calendar do not crash', () => {
	assert.equal(date(1798480000n), '28 December 2026 at 17:46 UTC')
	assert.equal(date(1n << 47n), 'the distant future')
})

test('Permit2 is matched in any case', () => {
	const call = {
		from: ME,
		to: PERMIT2.toUpperCase().replace('0X', '0x'),
		data: encode(SELECTOR.permit2Approve, TOKEN, APP, 1n, 1n),
	}
	assert.equal(readCalls(readRequest(call).calls)[0].standard, 'permit2')
})
