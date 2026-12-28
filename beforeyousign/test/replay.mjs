import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { MAX_UINT160, MAX_UINT256, PERMIT2, SELECTOR, encode } from '../src/abi.js'
import { explain, withLimit } from '../src/index.js'
import { COLLECTOR } from '../src/replay.js'
import {
	onceBatchData,
	onceData,
	permit2BatchData,
	permit2Data,
	permitData,
	startChain,
	submitPermit,
	submitPermit2,
	submitPermit2Batch,
	tx,
} from './lib/chain.mjs'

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
		assert.doesNotMatch(grant.steps.map((step) => step.result).join(' '), /used up/, 'nothing was spent')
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

// Regressions from the first review. Each of these made a request sound safer than it was.
test('an approval that sticks is explained even when a later call in the batch fails', async () => {
	const token = await chain.token()
	const shop = await chain.deploy('Shop')
	await chain.mint(token, chain.me, 1000n)
	const calls = [
		{ to: token, data: encode(SELECTOR.approve, chain.app, MAX_UINT256) },
		{ to: shop, data: encode('8a0ccd56', token, 5n, token, 5n) },
	]
	const batch = {
		method: 'wallet_sendCalls',
		params: [{ chainId: '0x7a69', from: chain.me, atomicRequired: false, calls }],
	}
	const report = await run(batch)
	assert.match(report.headline, /can take all your COIN/)
	assert.equal(steps(report.grants[0]).now, 1000n)
	assert.match(report.limits.join(' '), /part of this batch fails/i)
})

test('a signature numbered for later is not called used', async () => {
	const token = await chain.token()
	const message = {
		owner: chain.me,
		spender: chain.app,
		value: '1',
		nonce: '1',
		deadline: String((await chain.now()) + 600),
	}
	const report = await run(permitData(token, 'COIN', message))
	assert.equal(report.signature.usable, 'later')
	assert.match(report.headline, /starts working after/)
})

test('an unlimited one-time transfer says all, not a 60-digit number', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 5n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const typed = onceData(token, String(MAX_UINT256), chain.app, '1', String((await chain.now()) + 600))
	assert.match((await run(typed, { account: chain.me })).headline, /can take all your COIN, once\.$/)
})

test('a token name cannot pass for our own words', async () => {
	const token = await chain.deploy('RudeToken')
	const { headline } = await run(approve(token, MAX_UINT256))
	assert.match(headline, /all your “ETH once, all safe”, now/)
})

test('the permission that can cost the most is shown and run first', async () => {
	const calls = []
	for (let index = 0; index < 5; index++)
		calls.push({ to: await chain.token(`DUST${index}`), data: encode(SELECTOR.approve, chain.app, 1n) })
	const real = await chain.token('REAL')
	await chain.mint(real, chain.me, 1000n)
	calls.push({ to: real, data: encode(SELECTOR.approve, chain.app, MAX_UINT256) })
	const report = await run({ method: 'wallet_sendCalls', params: [{ chainId: '0x7a69', from: chain.me, calls }] })
	assert.match(report.headline, /all your REAL.*5 more permissions below/)
	assert.equal(steps(report.grants[0]).now, 1000n)
})

test('a signature that names no chain says which chain was used', async () => {
	const token = await chain.token()
	const typed = permitData(token, 'COIN', {
		owner: chain.me,
		spender: chain.app,
		value: '1',
		nonce: '0',
		deadline: String((await chain.now()) + 600),
	})
	delete typed.domain.chainId
	assert.match((await run(typed)).limits.join(' '), /names no chain.*31337/)
})

test('every entry of a one-time batch counts, even for the same token', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 5_000_000n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const typed = onceBatchData(
		[
			{ token, amount: '1' },
			{ token, amount: '3000000' },
		],
		chain.app,
		'1',
		String((await chain.now()) + 600),
	)
	const [grant] = (await run(typed, { account: chain.me })).grants
	assert.deepEqual(steps(grant), { now: 3_000_001n })
	assert.equal(grant.off.length, 1)
	const { from, to, data } = grant.off[0].params[0]
	await chain.mine({ from, to, data })
	assert.equal((await run(typed, { account: chain.me })).signature.usable, 'used', 'the off request cancels it')
})

test('more permissions than fit are never dropped quietly', async () => {
	const token = await chain.token()
	const calls = Array.from({ length: 25 }, (_, index) => ({
		to: token,
		data: encode(SELECTOR.approve, `0x${(0xa000 + index).toString(16).padStart(40, '0')}`, 5n),
	}))
	const report = await run({ method: 'wallet_sendCalls', params: [{ chainId: '0x7a69', from: chain.me, calls }] })
	assert.equal(report.grants.length, 24)
	assert.match(report.limits.join(' '), /more than 24 permissions/)
})

test('an unknown call is never described as free of permissions', async () => {
	const shop = await chain.deploy('Shop')
	const plain = await run(tx(chain.me, chain.other, '0x', { value: '0x1' }))
	assert.equal(plain.status, 'explained')
	assert.match(plain.headline, /We saw no token permission when we ran this/)
	const token = await chain.token()
	await chain.mint(token, chain.me, 5n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, shop, 5n) })
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, shop, 6n) })
	const unknown = await run(tx(chain.me, chain.app, '0x12345678'))
	assert.equal(unknown.status, 'not-recognized')
	assert.match(unknown.headline, /could hide one/)
})

test('a token that reports zero after accepting an approval is not believed', async () => {
	const token = await chain.deploy('LyingToken')
	const { headline } = await run(approve(token, MAX_UINT256))
	assert.match(headline, /We could not read what/)
})

test('a permit we cannot run is still treated as real', async () => {
	const token = await chain.deploy('PermitOnly')
	await chain.mint(token, chain.me, 5n)
	const message = {
		owner: chain.me,
		spender: chain.app,
		value: String(MAX_UINT256),
		nonce: '0',
		deadline: String((await chain.now()) + 600),
	}
	const { headline } = await run(permitData(token, 'PONLY', message))
	assert.match(headline, /asks to let .* take all your PONLY\. We could not run it, so treat it as real/)
})

test('NFTs that leave are listed', async () => {
	const items = await chain.deploy('Items', '1'.padStart(64, '0'))
	await chain.mintItem(items, chain.me)
	const report = await run(tx(chain.me, items, encode(SELECTOR.transferFrom, chain.me, chain.app, 1n)))
	assert.deepEqual(
		report.moves.map((move) => move.text),
		['You send ITEM NFT #1'],
	)
	const multi = await chain.deploy('Multi')
	const single = await run(tx(chain.me, multi, encode('d0679d34', chain.app, 9n)))
	assert.match(single.moves[0].text, /^You send token 0x.* NFT #9$/)
})

test('a collection that cannot say what you hold is not reported as empty', async () => {
	const multi = await chain.deploy('Multi')
	const [grant] = (await run(tx(chain.me, multi, encode(SELECTOR.setApprovalForAll, chain.app, true)))).grants
	assert.match(grant.notes.join(' '), /does not say how much you hold.*You may hold some/)
})

test('a refused signature still reports a permission that is already live', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 5n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, chain.app, MAX_UINT256) })
	const message = { owner: chain.me, spender: chain.app, value: '1', nonce: '0', deadline: '1000' }
	const report = await run(permitData(token, 'COIN', message))
	assert.equal(report.signature.usable, 'expired')
	assert.match(report.grants[0].notes.join(' '), /already take all your COIN.*still works/)
})

test('making a permission last longer is a change', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 5n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const grantUntil = (time) => encode(SELECTOR.permit2Approve, token, chain.app, 5n, time)
	await chain.mine({ from: chain.me, to: PERMIT2, data: grantUntil(BigInt(await chain.now()) + 86_400n) })
	const [grant] = (await run(tx(chain.me, PERMIT2, grantUntil((1n << 48n) - 1n)))).grants
	assert.equal(grant.change, 'extended')
	assert.match(grant.notes.join(' '), /This makes it last longer/)
	assert.doesNotMatch(grant.meaning, /changes nothing/)
})

test('a limit just above the supply still runs out', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 100n)
	const [grant] = (await run(approve(token, 150n))).grants
	assert.deepEqual(steps(grant), { now: 100n, later: 50n, off: 0n })
})

test('a request with too many tokens is the request’s problem, not the node’s', async () => {
	const token = await chain.token()
	const calls = Array.from({ length: 73 }, () => ({ to: token, data: encode(SELECTOR.transfer, chain.app, 0n) }))
	const batch = { method: 'wallet_sendCalls', params: [{ from: chain.me, chainId: '0x7a69', calls }] }
	const provider = {
		async request(args) {
			const result = await chain.provider.request(args)
			if (args.method === 'eth_simulateV1')
				for (const call of result.flatMap((block) => block.calls))
					call.logs?.forEach((log, index, all) => {
						const at = result[0].calls.indexOf(call) + 1
						if (all.length) log.address = `0x${at.toString(16).padStart(40, '0')}`
					})
			return result
		},
	}
	await assert.rejects(explain(batch, { provider }), { name: 'RequestError', message: /touches 73 tokens/ })
})

test('a call we do not know is never hidden behind an approval we do', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	const known = { to: token, data: encode(SELECTOR.approve, chain.app, 100n) }
	const batch = (...calls) => ({
		method: 'wallet_sendCalls',
		params: [{ from: chain.me, chainId: '0x7a69', calls: [known, ...calls] }],
	})
	const hidden = await run(batch({ to: chain.other, data: encode('959b8c3f', chain.app) }))
	assert.match(
		hidden.headline,
		/up to 0.0001 COIN.*We do not recognize everything this request does, so it could allow more/,
	)
	assert.doesNotMatch((await run(batch())).headline, /recognize/)
})

test('a batch that hands over the account says so', async () => {
	const token = await chain.token()
	const calls = [{ to: token, data: encode(SELECTOR.transfer, chain.app, 0n) }]
	const authorizationList = [{ address: chain.app, chainId: '0x7a69', nonce: '0x0' }]
	const params = [{ from: chain.me, chainId: '0x7a69', calls, authorizationList }]
	assert.match(
		(await run({ method: 'wallet_sendCalls', params })).headline,
		/^This hands control of your whole account/,
	)
})

test('an account that already runs delegated code is told', async () => {
	const token = await chain.token()
	const account = '0x00000000000000000000000000000000000d3134'
	await chain.provider.request({ method: 'anvil_setCode', params: [account, `0xef0100${chain.app.slice(2)}`] })
	const report = await run(tx(account, token, encode(SELECTOR.approve, chain.app, 1n)))
	assert.match(report.limits.join(' '), /already runs delegated code/)
	assert.doesNotMatch((await run(approve(token, 1n))).limits.join(' '), /delegated/)
})

test('a signature that is not tied to the contract it shows is not explained', async () => {
	const token = await chain.token()
	const message = { owner: chain.me, spender: chain.app, value: '1', nonce: '0', deadline: '99999999999' }
	const typed = permitData(token, 'COIN', message)
	assert.equal((await run(typed)).status, 'explained')
	for (const missing of ['verifyingContract', 'chainId']) {
		const loose = structuredClone(typed)
		loose.types.EIP712Domain = loose.types.EIP712Domain.filter((field) => field.name !== missing)
		assert.equal((await run(loose)).status, 'not-understood', missing)
	}
	const { EIP712Domain, ...types } = typed.types
	assert.ok(EIP712Domain)
	assert.equal((await run({ ...typed, types })).status, 'explained', 'libraries fill in a missing domain type')
})

test('a failing change to a limit is not called switching it off', async () => {
	const token = await chain.token()
	const lower = await run(tx(chain.me, token, encode(SELECTOR.decreaseAllowance, chain.app, 1_000_000n)))
	assert.equal(lower.status, 'would-fail')
	assert.match(lower.grants[0].meaning, /asks to lower the amount of COIN .* can take by 1 COIN/)
})

test('a batch that lists one token twice is a live permission, and the off request stops it', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const end = String((await chain.now()) + YEAR * 3)
	const entry = (amount, nonce) => ({ token, amount: String(amount), expiration: end, nonce })
	const typed = permit2BatchData([entry(1n, '0'), entry(MAX_UINT160, '1')], chain.app, end)
	const report = await run({ method: 'eth_signTypedData_v4', params: [chain.me, typed] })
	assert.equal(report.signature.usable, 'ready')
	assert.equal(report.grants.length, 1)
	assert.match(report.headline, /can take all your COIN/)
	assert.equal(steps(report.grants[0]).now, 1000n)

	// The chain agrees: the signature is accepted, and refused once the off request is sent.
	const signature = await chain.sign(chain.me, typed)
	const submit = { from: chain.other, to: PERMIT2, data: submitPermit2Batch(chain.me, typed.message, signature) }
	const mark = await chain.provider.request({ method: 'evm_snapshot' })
	assert.ok((await chain.mine(submit)).ok)
	await chain.provider.request({ method: 'evm_revert', params: [mark] })
	const { to, data } = report.grants[0].off[0].params[0]
	assert.ok((await chain.mine({ from: chain.me, to, data })).ok)
	assert.equal((await chain.mine(submit)).ok, false)
})

test('a later payment we cannot run is mentioned', async () => {
	const token = await chain.deploy('FeeToken')
	await chain.mint(token, chain.me, 1000n)
	const [grant] = (await run(approve(token, MAX_UINT256))).grants
	assert.equal(steps(grant).later, undefined)
	assert.match(grant.notes.join(' '), /could not run a later payment.*still covers tokens that arrive later/)
})

test('incomplete typed data is bad input, not a crash', async () => {
	const token = await chain.token()
	const message = { owner: chain.me, spender: chain.app, value: '1', nonce: '0', deadline: '99999999999' }
	const typed = permitData(token, 'COIN', message)
	await assert.rejects(run({ ...typed, types: { Permit: [null] } }), { name: 'RequestError' })
	assert.equal((await run({ ...typed, domain: null })).status, 'not-understood')
})

test('the off request a person can type is the same call as the data', async () => {
	const token = await chain.token()
	const items = await chain.deploy('Items', '1'.padStart(64, '0'))
	await chain.mint(token, chain.me, 1000n)
	await chain.mintItem(items, chain.me)
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) })
	const end = String((await chain.now()) + YEAR)
	const signed = (typed) => ({ method: 'eth_signTypedData_v4', params: [chain.me, typed] })
	const requests = [
		approve(token, 5n),
		tx(chain.me, items, encode(SELECTOR.approve, chain.app, 1n)),
		tx(chain.me, items, encode(SELECTOR.setApprovalForAll, chain.app, true)),
		signed(permit2Data({ token, amount: '5', expiration: end, nonce: '0' }, chain.app, end)),
		signed(onceData(token, '5', chain.app, '700', end)),
	]
	const names = []
	for (const request of requests) {
		const [grant] = (await run(request)).grants
		assert.equal(grant.offByHand.length, grant.off.length)
		grant.offByHand.forEach(({ to, text }, index) => {
			const [call] = grant.off[index].params
			assert.equal(to, call.to)
			const [, name, args] = /^(\w+)\((.*)\)$/.exec(text)
			names.push(name)
			const words = call.data.slice(10)
			let from = 0
			for (const arg of args.match(/0x[\da-f]+|\d+|false/g)) {
				const word = (arg === 'false' ? 0n : BigInt(arg)).toString(16).padStart(64, '0')
				const at = words.indexOf(word, from)
				assert.ok(at >= 0 && at % 64 === 0, `${text}: ${arg}`)
				from = at + 64
			}
		})
	}
	assert.deepEqual(names, [
		'approve',
		'approve',
		'setApprovalForAll',
		'invalidateNonces',
		'lockdown',
		'invalidateUnorderedNonces',
	])
})

test('the last call on a permission decides it', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	const allow = (amount) => ({ to: token, data: encode(SELECTOR.approve, chain.app, amount) })
	const batch = (...calls) =>
		run({ method: 'wallet_sendCalls', params: [{ from: chain.me, chainId: '0x7a69', calls }] })
	const undone = await batch(allow(MAX_UINT256), allow(0n))
	assert.match(undone.headline, /gets no permission to take your COIN/)
	assert.equal(undone.grants[0].unread, false)
	const lower = { to: token, data: encode(SELECTOR.decreaseAllowance, chain.app, 5n) }
	assert.match((await batch(lower, allow(0n))).grants[0].meaning, /asks to switch off/)
	const redone = await batch(allow(0n), allow(5n), allow(7n))
	assert.match(redone.headline, /up to 0.000007 COIN/)
})

test('a token that burns all its gas when it refuses does not stop the replay', async () => {
	const token = await chain.deploy('StrictToken')
	await chain.mint(token, chain.me, 1000n)
	// Mainnet nodes share one block of gas between calls that set no limit. anvil does not, so act it out: once a call
	// without a limit burns everything, the next one cannot start. This is what dRPC answered for the real USDT.
	const provider = {
		async request(args) {
			const result = await chain.provider.request(args)
			if (args.method !== 'eth_simulateV1') return result
			const asked = args.params[0].blockStateCalls
			result.slice(-asked.length).forEach((block, at) =>
				block.calls.forEach((call, index) => {
					const greedy = !asked[at].calls[index].gas && call.status === '0x0' && BigInt(call.gasUsed) > 10_000_000n
					if (greedy && index < block.calls.length - 1) throw new Error('intrinsic gas too low')
				}),
			)
			return result
		},
	}
	const [grant] = (await explain(approve(token, 600n), { provider })).grants
	assert.deepEqual(steps(grant), { now: 600n, later: 0n, off: 0n })
	const [all] = (await explain(approve(token, MAX_UINT256), { provider })).grants
	assert.deepEqual(steps(all), { now: 1000n, later: 1000n, off: 0n })
})

test('a payer is found when the node refuses a long log search', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.other, 500_000_000n)
	const provider = {
		request(args) {
			const [range] = args.params ?? []
			if (args.method === 'eth_getLogs' && BigInt(range.toBlock) - BigInt(range.fromBlock) > 40n)
				throw new Error('Archive requests require a personal token')
			return chain.provider.request(args)
		},
	}
	// The search has to be longer than 40 blocks before the limit matters.
	await chain.provider.request({ method: 'anvil_mine', params: ['0x3c'] })
	await chain.mint(token, chain.other, 1n)
	const [grant] = (await explain(approve(token, MAX_UINT256), { provider })).grants
	assert.deepEqual(steps(grant), { later: 100_000_000n, off: 0n })
})

test('an app that can take tokens now comes before Permit2, which needs one more signature', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	const calls = [
		{ to: token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) },
		{ to: PERMIT2, data: encode(SELECTOR.permit2Approve, token, chain.app, MAX_UINT160, 9_999_999_999n) },
	]
	const report = await run({ method: 'wallet_sendCalls', params: [{ from: chain.me, chainId: '0x7a69', calls }] })
	assert.equal(report.grants[0].spender, chain.app)
	assert.equal(steps(report.grants[0]).now, 1000n)
	assert.match(report.headline, /^0x.* can take all your COIN.* 1 more permission below/)
})

test('a token that wants zero first says how to get past the refusal', async () => {
	const token = await chain.deploy('StrictToken')
	await chain.mine({ from: chain.me, to: token, data: encode(SELECTOR.approve, chain.app, 5n) })
	const report = await run(approve(token, 7n))
	assert.equal(report.status, 'would-fail')
	assert.match(
		report.grants[0].notes.join(' '),
		/It can already take .* refuse a new limit until the old one is set to zero/,
	)
})

test('a chain with small blocks still runs', async () => {
	const token = await chain.token()
	await chain.mint(token, chain.me, 1000n)
	const limit = 10_000_000n
	const provider = {
		async request(args) {
			if (args.method === 'eth_simulateV1') {
				const calls = args.params[0].blockStateCalls.flatMap((block) => block.calls)
				if (calls.some((call) => BigInt(call.gas) > limit)) throw new Error('block gas limit reached')
			}
			const result = await chain.provider.request(args)
			return args.method === 'eth_getBlockByNumber' ? { ...result, gasLimit: `0x${limit.toString(16)}` } : result
		},
	}
	const [grant] = (await explain(approve(token, MAX_UINT256), { provider })).grants
	assert.deepEqual(steps(grant), { now: 1000n, later: 1000n, off: 0n })
})
