import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { MAX_UINT160, MAX_UINT256, PERMIT2, SELECTOR, encode } from '../src/abi.js'
import { explain, withLimit } from '../src/index.js'
import { COLLECTOR } from '../src/replay.js'
import { onceData, permit2Data, permitData, startChain, submitPermit, submitPermit2, tx } from './lib/chain.mjs'

let chain
let run
const YEAR = 365 * 86_400
before(async () => {
	chain = await startChain()
	run = (request, options = {}) => explain(request, { provider: chain.provider, ...options })
})
after(() => chain?.stop())
const steps = (grant) => Object.fromEntries(grant.steps.map((step) => [step.id, step.ok ? step.taken : 0n]))
const approve = (token, amount, spender = chain.app) => tx(chain.me, token, encode(SELECTOR.approve, spender, amount))

test('an unlimited approval takes today’s balance, takes a payment that arrives a year later, and stops when switched off', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1_250_000_000n)
	const report = await run(approve(token, MAX_UINT256))
	const [grant] = report.grants
	assert.equal(report.status, 'explained')
	assert.match(report.headline, /can take all your COIN, now and whenever more arrives\.$/)
	assert.deepEqual(steps(grant), { now: 1_250_000_000n, later: 1_250_000_000n, off: 0n })
	assert.equal(grant.steps.find((step) => step.id === 'later').at - report.block.time, BigInt(YEAR))
	assert.equal(await chain.balance(token, chain.me), 1_250_000_000n, 'the chain itself is unchanged')
})

test('a limit is used up: the later payment is refused', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 500_000_000n)
	const [grant] = (await run(approve(token, 100_000_000n))).grants
	assert.deepEqual(steps(grant), { now: 100_000_000n, later: 0n, off: 0n })
	assert.match(grant.meaning, /can take up to 100 COIN in total, with no end date/)
	assert.match(grant.steps[1].result, /“allowance too low”.*used up/)
})

test('a limit above the balance leaves the rest for later', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 60_000_000n)
	await chain.mint(token, chain.other, 1_000_000_000_000n)
	const [grant] = (await run(approve(token, 100_000_000n))).grants
	assert.deepEqual(steps(grant), { now: 60_000_000n, later: 40_000_000n, off: 0n })
})

test('an account that holds none is tested with a payment from someone who does', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.other, 5_000_000_000n)
	const [grant] = (await run(approve(token, MAX_UINT256))).grants
	assert.deepEqual(steps(grant), { later: 100_000_000n, off: 0n })
})

test('a permit signature explains what submitting it would do, and predicts it exactly', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 9_000_000n)
	const deadline = (await chain.now()) + 3600
	const message = { owner: chain.me, spender: chain.app, value: '7000000', nonce: '0', deadline: String(deadline) }
	const typed = permitData(token, 'COIN', message)
	const report = await run({ method: 'eth_signTypedData_v4', params: [chain.me, JSON.stringify(typed)] })
	assert.equal(report.signature.usable, 'ready')
	assert.deepEqual(steps(report.grants[0]), { now: 7_000_000n, later: 0n, late: 7_000_000n, off: 0n })
	assert.match(report.grants[0].offText, /does not cancel an unused signature/)

	const signature = await chain.sign(chain.me, typed)
	// The warning above, for real: switch it off first, then submit the signature anyway.
	assert.ok((await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, chain.app, 0n) })).ok)
	assert.ok((await chain.mine({ from: chain.app, to: token, data: submitPermit(message, signature) })).ok)
	assert.ok(
		(
			await chain.mine({
				from: chain.app,
				to: token,
				data: encode(SELECTOR.transferFrom, chain.me, chain.app, 7_000_000n),
			})
		).ok,
	)
	assert.equal(await chain.balance(token, chain.me), 2_000_000n)

	const again = await run(typed)
	assert.equal(again.status, 'unusable')
	assert.equal(again.signature.usable, 'used')
})

test('a Permit2 signature ends on its date, and only invalidateNonces cancels it unused', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 3_000_000n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const now = await chain.now()
	const message = {
		details: { token, amount: String(MAX_UINT160), expiration: String(now + 30 * 86_400), nonce: '0' },
		spender: chain.app,
		sigDeadline: String(now + 1800),
	}
	const typed = permit2Data(message.details, message.spender, message.sigDeadline)
	const report = await run(typed, { account: chain.me })
	const [grant] = report.grants
	assert.deepEqual(steps(grant), { now: 3_000_000n, later: 3_000_000n, ended: 0n, off: 0n })
	assert.ok(grant.steps.find((step) => step.id === 'later').at < BigInt(now + 30 * 86_400))
	assert.equal(grant.steps.find((step) => step.id === 'ended').reason, 'AllowanceExpired')
	assert.equal(grant.off.length, 2)

	const signature = await chain.sign(chain.me, typed)
	const submit = { from: chain.app, to: PERMIT2, data: submitPermit2(chain.me, message, signature) }
	const [cancel, lockdown] = grant.off.map(({ params }) => ({ from: chain.me, to: params[0].to, data: params[0].data }))
	const snapshot = await chain.rpc('evm_snapshot')
	assert.ok((await chain.mine(lockdown)).ok)
	assert.ok((await chain.mine(submit)).ok, 'lockdown alone leaves the signature usable')
	await chain.rpc('evm_revert', [snapshot])
	assert.ok((await chain.mine(cancel)).ok)
	assert.equal((await chain.mine(submit)).ok, false, 'the first off request cancels it')
	assert.equal((await run(typed, { account: chain.me })).signature.usable, 'used')
})

test('a Permit2 permission that cannot work yet says what would wake it up', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 3_000_000n)
	const now = await chain.now()
	const details = { token, amount: '5', expiration: String(now + 86_400), nonce: '0' }
	const [grant] = (await run(permit2Data(details, chain.app, String(now + 60)), { account: chain.me })).grants
	assert.deepEqual(steps(grant), { now: 0n, woken: 5n, ended: 0n, off: 0n })
	assert.match(grant.notes.join(' '), /not approved Permit2 for COIN.*starts working/)
})

test('a Permit2 end time of zero still allows a withdrawal while the signature is used', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 3_000_000n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const details = { token, amount: String(MAX_UINT160), expiration: '0', nonce: '0' }
	const [grant] = (await run(permit2Data(details, chain.app, String((await chain.now()) + 600)), { account: chain.me }))
		.grants
	assert.deepEqual(steps(grant), { now: 3_000_000n, ended: 0n, off: 0n })
	assert.match(grant.meaning, /in the moment the signature is used/)
})

test('an address that does not answer like a token is never reported as harmless', async () => {
	const report = await run(approve(chain.other, MAX_UINT256))
	assert.match(report.headline, /We could not read what/)
	assert.match(report.grants[0].notes.join(' '), /Do not treat this as harmless/)
})

test('a one-time Permit2 transfer is taken once and names no lasting permission', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 3_000_000n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const deadline = String((await chain.now()) + 1800)
	const typed = onceData(token, '2000000', chain.app, '7', deadline)
	const report = await run(typed, { account: chain.me })
	assert.deepEqual(steps(report.grants[0]), { now: 2_000_000n })
	assert.match(report.headline, /can take up to 2 COIN, once/)
	await chain.mine({ from: chain.me, to: PERMIT2, data: encode(SELECTOR.invalidateUnorderedNonces, 0n, 1n << 7n) })
	assert.equal((await run(typed, { account: chain.me })).signature.usable, 'used')
})

test('approving Permit2 itself: a stranger is refused, then one signature is enough', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 3_000_000n)
	const [grant] = (await run(approve(token, MAX_UINT256, PERMIT2))).grants
	assert.equal(grant.gateway, true)
	assert.deepEqual(steps(grant), { now: 0n, signed: 3_000_000n, off: 0n })
	assert.match(grant.meaning, /One more signature will be enough for any app/)
})

test('a collection approval covers an NFT that comes back a year later; a single approval does not', async () => {
	const items = await chain.deploy('Items', '1'.padStart(64, '0'))
	await chain.mintItem(items, chain.me)
	const all = await run(tx(chain.me, items, encode(SELECTOR.setApprovalForAll, chain.app, true)))
	assert.deepEqual(steps(all.grants[0]), { now: 1n, later: 1n, off: 0n })
	assert.match(all.headline, /every ITEM NFT you own, now and any you get later/)
	const one = await run(tx(chain.me, items, encode(SELECTOR.approve, chain.app, 1n)))
	assert.equal(one.grants[0].standard, 'item')
	assert.deepEqual(steps(one.grants[0]), { now: 1n, later: 0n, off: 0n })
})

test('a collection that hides its list is explained but never reported as run', async () => {
	const items = await chain.deploy('Items', '0'.padStart(64, '0'))
	await chain.mintItem(items, chain.me)
	const { grants } = await run(tx(chain.me, items, encode(SELECTOR.setApprovalForAll, chain.app, true)))
	assert.deepEqual(grants[0].steps, [])
	assert.match(grants[0].notes.join(' '), /could not run a withdrawal/)
})

test('tokens with their own rules', async (t) => {
	await t.test('USDT refuses to change a limit that is not zero', async () => {
		const token = await chain.deploy('StrictToken')
		await chain.mint(token, chain.me, 5n)
		await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, chain.app, 1n) })
		const report = await run(approve(token, 9n))
		assert.equal(report.status, 'would-fail')
		assert.match(report.headline, /would fail right now.*reset to zero first/)
	})
	await t.test('UNI’s largest limit is smaller and still never runs out', async () => {
		const token = await chain.deploy('SmallToken')
		await chain.mint(token, chain.me, 5n * 10n ** 18n)
		const [grant] = (await run(approve(token, MAX_UINT256))).grants
		assert.equal(grant.unlimited, true)
		assert.deepEqual(steps(grant), { now: 5n * 10n ** 18n, later: 5n * 10n ** 18n, off: 0n })
	})
	await t.test('a token that ignores the off switch is caught by running it', async () => {
		const token = await chain.deploy('SilentToken')
		await chain.mint(token, chain.me, 1000n)
		const [grant] = (await run(approve(token, MAX_UINT256))).grants
		assert.equal(steps(grant).off, 1000n)
		assert.match(grant.steps.at(-1).result, /still took/)
	})
	await t.test('a token that reports success but moves nothing is not reported as taken', async () => {
		const token = await chain.deploy('NoopToken')
		await chain.mint(token, chain.me, 1000n)
		const [grant] = (await run(approve(token, MAX_UINT256))).grants
		assert.equal(steps(grant).now, 0n)
		assert.equal(grant.asset.symbol, 'USDC', 'control characters are removed')
	})
	await t.test('a token that keeps a fee still shows the whole loss', async () => {
		const token = await chain.deploy('FeeToken')
		await chain.mint(token, chain.me, 1000n)
		const [grant] = (await run(approve(token, MAX_UINT256))).grants
		assert.equal(steps(grant).now, 1000n)
	})
})

test('a batch shows what moves and what stays allowed', async () => {
	const [give, get, shop] = [await chain.token('GIVE'), await chain.token('GET'), await chain.deploy('Shop')]
	await chain.mint(give, chain.me, 100_000_000n)
	const report = await run({
		method: 'wallet_sendCalls',
		params: [
			{
				version: '2.0.0',
				chainId: '0x7a69',
				from: chain.me,
				calls: [
					{ to: give, data: encode(SELECTOR.approve, shop, MAX_UINT256) },
					{ to: shop, data: encode('8a0ccd56', give, 10_000_000n, get, 5_000_000n) },
				],
			},
		],
	})
	assert.deepEqual(report.moves.map((move) => move.text).sort(), ['You receive 5 GET', 'You send 10 GIVE'])
	assert.equal(steps(report.grants[0]).now, 90_000_000n)
})

test('an approval inside a multicall is found', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	const inner = encode(SELECTOR.approve, chain.app, MAX_UINT256).slice(2)
	const data = `0x${SELECTOR.multicall}${[32n, 1n, 32n, 68n].map((n) => n.toString(16).padStart(64, '0')).join('')}${inner.padEnd(192, '0')}`
	const [grant] = (await run(tx(chain.me, token, data))).grants
	assert.equal(grant.spender, chain.app)
	assert.equal(steps(grant).now, 1000n)
})

test('switching off, raising and repeating a permission are told apart', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1_000_000_000n)
	assert.match((await run(approve(token, 0n))).headline, /gets no permission/)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, chain.app, 5_000_000n) })
	const off = await run(approve(token, 0n))
	assert.match(off.headline, /This switches off/)
	assert.deepEqual(off.grants[0].steps, [])
	const more = (await run(tx(chain.me, token, encode(SELECTOR.increaseAllowance, chain.app, 1_000_000n)))).grants[0]
	assert.equal(more.after, 6_000_000n)
	assert.match(more.notes.join(' '), /could already take 5 COIN/)
	assert.match((await run(approve(token, 5_000_000n))).headline, /This changes nothing/)
})

test('a smaller limit keeps the rest of the request and changes the result', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1_000_000_000n)
	const request = tx(chain.me, token, encode(SELECTOR.approve, chain.app, MAX_UINT256), { gas: '0x1234' })
	const smaller = withLimit(request, 25_000_000n)
	assert.equal(smaller.params[0].gas, '0x1234')
	assert.deepEqual(steps((await run(smaller)).grants[0]), { now: 25_000_000n, later: 0n, off: 0n })
})

test('the replay predicts what really happens, over many balances and limits', async () => {
	let seed = 20261228
	const random = (max) => {
		seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
		return BigInt(seed) % max
	}
	for (let round = 0; round < 12; round++) {
		const token = await chain.token()
		const holds = 1n + random(10n ** 9n)
		const limit = round % 4 === 0 ? MAX_UINT256 : 1n + random(2n * 10n ** 9n)
		await chain.mint(token, chain.me, holds)
		await chain.mint(token, chain.other, 10n ** 12n)
		const request = approve(token, limit)
		const predicted = steps((await run(request)).grants[0])
		const snapshot = await chain.rpc('evm_snapshot')
		const { from, to, data } = request.params[0]
		await chain.mine({ from, to, data })
		const first = holds < limit ? holds : limit
		const take = (value) =>
			chain.mine({ from: chain.app, to: token, data: encode(SELECTOR.transferFrom, chain.me, COLLECTOR, value) })
		await take(first)
		assert.equal(holds - (await chain.balance(token, chain.me)), predicted.now, `round ${round}`)
		await chain.wait(YEAR)
		await chain.mine({ from: chain.other, to: token, data: encode(SELECTOR.transfer, chain.me, first) })
		const before = await chain.balance(token, chain.me)
		const rest = limit === MAX_UINT256 ? first : limit - first
		await take(rest > 0n && rest < first ? rest : first)
		assert.equal(before - (await chain.balance(token, chain.me)), predicted.later, `round ${round}, a year later`)
		await chain.rpc('evm_revert', [snapshot])
	}
})
