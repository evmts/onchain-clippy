import { MAX_UINT48, MAX_UINT256, PERMIT2, SELECTOR, TOPIC, ZERO, encode, reader, text } from './abi.js'
// Runs the request, then runs what it allows. Everything happens in eth_simulateV1 on one pinned block: nothing is sent.
import { RequestError } from './request.js'

export const DAY = 86_400n
export const YEAR = 365n * DAY
/** Unused addresses that stand in for wherever the spender would send the tokens, and for an app you never approved. */
export const COLLECTOR = '0x5afe0000000000000000000000000000b4c0113c'
export const STRANGER = '0x5afe0000000000000000000000000000057a4637'
// EIP-1967 implementation and beacon. Either one means someone may be able to swap the code.
const PROXY_SLOTS = [
	'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
	'0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50',
]

/** The node could not answer. This says nothing about the request. */
export class NodeError extends Error {
	name = 'NodeError'
}

/**
 * Every call gets its own gas. Without a limit one call may use the whole block: USDT burns all it is given when it
 * refuses a transfer, and nothing after that can run.
 */
const CALL_GAS = 3_000_000n
/** The request itself may be a large swap. This is the most one Ethereum transaction can use. */
const REQUEST_GAS = 16_000_000n
/** Half a block at most, so that a request that burns its gas still leaves some for the readings after it. */
export const withGas = (calls, blockGas) => {
	const gas = blockGas / 2n < REQUEST_GAS ? blockGas / 2n : REQUEST_GAS
	return calls.map((call) => ({ ...call, gas }))
}

const hexed = (value) => `0x${BigInt(value).toString(16)}`

export class Replay {
	/** @param {{ request(args: { method: string, params?: unknown[] }): Promise<any> }} provider Any EIP-1193 provider. */
	constructor(provider) {
		this.provider = provider
	}

	async rpc(method, params = []) {
		try {
			return await this.provider.request({ method, params })
		} catch (error) {
			throw new NodeError(`${method}: ${String(error?.message ?? error).slice(0, 200)}`, { cause: error })
		}
	}

	async pin(expected) {
		const [chain, block] = await Promise.all([
			this.rpc('eth_chainId'),
			this.rpc('eth_getBlockByNumber', ['latest', false]),
		])
		if (!block?.number) throw new NodeError('The node returned no latest block')
		this.chainId = Number(BigInt(chain))
		if (expected && expected !== this.chainId) {
			throw new NodeError(`This request is for chain ${expected}, but the node is on chain ${this.chainId}`)
		}
		this.block = block.number
		this.number = BigInt(block.number)
		this.gasLimit = BigInt(block.gasLimit ?? 30_000_000n)
		// The replay runs in the block after this one.
		this.time = BigInt(block.timestamp) + (this.chainId === 1 ? 12n : 2n)
	}

	/**
	 * @param {{ at?: bigint, calls: { from?: string, to: string | null, data?: string, value?: bigint }[] }[]} blocks
	 * @returns {Promise<{ ok: boolean, data: string, logs: any[], reason: string | null }[][]>}
	 */
	async run(blocks) {
		const blockStateCalls = blocks.map(({ at = this.time, calls }) => ({
			// Always explicit: anvil otherwise runs the block at second 1, where no permission has expired yet.
			blockOverrides: { time: hexed(at) },
			calls: calls.map(({ from = ZERO, to, data = '0x', value = 0n, gas = CALL_GAS }) => ({
				from,
				gas: hexed(gas),
				...(to ? { to } : {}),
				input: data,
				value: hexed(value),
			})),
		}))
		const result = await this.rpc('eth_simulateV1', [{ blockStateCalls, validation: false }, this.block])
		const complete =
			Array.isArray(result) &&
			result.length >= blocks.length &&
			blocks.every((block, index) => result.slice(-blocks.length)[index]?.calls?.length === block.calls.length)
		if (!complete) throw new NodeError('eth_simulateV1: the node returned an incomplete result')
		return result.slice(-blocks.length).map((block) =>
			block.calls.map((call) => ({
				ok: call.status === '0x1',
				data: call.returnData ?? '0x',
				logs: call.logs ?? [],
				reason: call.status === '0x1' ? null : reason(call),
			})),
		)
	}

	/** What kind of address this is, and whether its code can be swapped later. */
	async identify(address) {
		if (address === PERMIT2) return 'permit2'
		const code = await this.rpc('eth_getCode', [address, this.block])
		if (typeof code !== 'string') throw new NodeError('eth_getCode: the node returned nothing')
		if (code === '0x') return 'account'
		if (code.toLowerCase().startsWith('0xef0100')) return 'delegated'
		const slots = await Promise.all(
			PROXY_SLOTS.map((slot) => this.rpc('eth_getStorageAt', [address, slot, this.block])),
		)
		return slots.some((slot) => BigInt(slot || '0x0')) ? 'upgradeable' : 'contract'
	}

	/** Someone who recently received this token, to stand in for a future payment to an account that holds none. */
	async findDonor(token, exclude) {
		// Busy tokens overflow a long search, and public nodes refuse old blocks. Look further only when nobody is near.
		return (await this.recentHolder(token, exclude, 40n)) ?? this.recentHolder(token, exclude, 500n)
	}

	async recentHolder(token, exclude, window) {
		const back = this.number > window ? this.number - window : 0n
		const logs = await this.rpc('eth_getLogs', [
			{ address: token, topics: [TOPIC.transfer], fromBlock: hexed(back), toBlock: this.block },
		]).catch(() => [])
		const people = [...new Set((logs ?? []).filter((log) => log.topics.length === 3).map((log) => topic(log, 2)))]
			.filter((address) => !exclude.includes(address) && address !== ZERO)
			.slice(-12)
		if (!people.length) return null
		const [balances] = await this.run([{ calls: people.map((who) => balanceOf(token, who)) }])
		let best = null
		balances.forEach((call, index) => {
			const amount = call.ok ? number(call) : 0n
			if (amount > (best?.amount ?? 0n)) best = { address: people[index], amount }
		})
		return best
	}
}

/** Revert reasons are written by the contract, so they are data to quote, never instructions. */
function reason(call) {
	// Some nodes put the revert bytes in error.data and leave returnData empty.
	let data = call.returnData ?? '0x'
	const nested = call.error?.data
	if (data === '0x' && typeof nested === 'string' && /^0x(?:[0-9a-f]{2})+$/i.test(nested)) {
		data = nested
	}
	if (data.startsWith('0x08c379a0')) {
		try {
			return text(`0x${data.slice(10)}`, 80) || null
		} catch {}
	}
	if (data.startsWith('0xd81b2f2e')) return 'AllowanceExpired'
	if (data.startsWith('0xf96fb071')) return 'InsufficientAllowance'
	const message = String(call.error?.message ?? '').replace(/^execution reverted:?\s*/i, '')
	return message.replace(/[\p{C}]/gu, '').slice(0, 80) || null
}

export const topic = (log, index) => `0x${log.topics[index].slice(-40).toLowerCase()}`
export const balanceOf = (token, who) => ({ to: token, data: encode(SELECTOR.balanceOf, who) })

export function number(call) {
	try {
		return call.ok ? reader(call.data).number(0) : 0n
	} catch {
		return 0n
	}
}

/** The current limit, as the contract reports it. */
function readLimit(grant, account) {
	const { standard, token, spender } = grant
	if (standard === 'permit2') return { to: PERMIT2, data: encode(SELECTOR.permit2Allowance, account, token, spender) }
	if (standard === 'collection') return { to: token, data: encode(SELECTOR.isApprovedForAll, account, spender) }
	if (standard === 'item') return { to: token, data: encode(SELECTOR.getApproved, grant.tokenId) }
	if (standard === 'once') return { to: token, data: encode(SELECTOR.allowance, account, grant.via ?? spender) }
	return { to: token, data: encode(SELECTOR.allowance, account, spender) }
}

function parseLimit(grant, call, time) {
	// No answer is not a zero. Say it could not be read, or the report would sound safer than it is.
	if (!call.ok || call.data.length < 66) return { amount: 0n, unread: true }
	const data = reader(call.data)
	try {
		if (grant.standard === 'permit2') {
			const expires = data.number(1)
			return { amount: expires < time ? 0n : data.number(0), expires, nonce: data.number(2) }
		}
		if (grant.standard === 'item') return { amount: data.address(0) === grant.spender ? 1n : 0n }
		return { amount: data.number(0) }
	} catch {
		return { amount: 0n, unread: true }
	}
}

/** How the spender takes tokens. Called as the spender, straight on the token, so a spender's own code cannot hide it. */
function pull(grant, account, amount) {
	if (grant.standard === 'permit2') {
		return {
			from: grant.spender,
			to: PERMIT2,
			data: encode(SELECTOR.permit2TransferFrom, account, COLLECTOR, amount, grant.token),
		}
	}
	// An EIP-3009 signature is a transfer by the account itself, for exactly the signed amount.
	if (grant.standard === 'once' && !grant.via) {
		return { from: account, to: grant.token, data: encode(SELECTOR.transfer, COLLECTOR, grant.amount) }
	}
	return {
		from: grant.via ?? grant.spender,
		to: grant.token,
		data: encode(SELECTOR.transferFrom, account, COLLECTOR, amount),
	}
}

/** The calls that turn a permission off, sent by the account that granted it. */
export function offCalls(grant, account, { signed = false } = {}) {
	const { standard, token, spender } = grant
	/** `text` is the same call as a person would enter it on a block explorer. */
	const call = (to, data, text) => ({ from: account, to, data, value: 0n, text })
	if (standard === 'permit2') {
		const lockdown = `0x${SELECTOR.lockdown}${[32n, 1n].map((n) => n.toString(16).padStart(64, '0')).join('')}${encode('', token, spender).slice(2)}`
		// lockdown leaves the nonce alone, so a signed permit that nobody has submitted yet would survive it.
		const lock = call(PERMIT2, lockdown, `lockdown([["${token}", "${spender}"]])`)
		if (!signed) return [lock]
		const next = grant.nonce + 1n
		return [
			call(
				PERMIT2,
				encode(SELECTOR.invalidateNonces, token, spender, next),
				`invalidateNonces(${token}, ${spender}, ${next})`,
			),
			lock,
		]
	}
	if (standard === 'once') {
		if (!grant.via) return []
		const [word, mask] = [grant.nonce >> 8n, 1n << (grant.nonce & 255n)]
		return [
			call(
				PERMIT2,
				encode(SELECTOR.invalidateUnorderedNonces, word, mask),
				`invalidateUnorderedNonces(${word}, ${mask})`,
			),
		]
	}
	if (standard === 'collection')
		return [call(token, encode(SELECTOR.setApprovalForAll, spender, false), `setApprovalForAll(${spender}, false)`)]
	if (standard === 'item')
		return [call(token, encode(SELECTOR.approve, ZERO, grant.tokenId), `approve(${ZERO}, ${grant.tokenId})`)]
	return [call(token, encode(SELECTOR.approve, spender, 0n), `approve(${spender}, 0)`)]
}

const MOST = 24

/** Runs the effects once and lists every permission it changed or named, with the limit before and after. */
export async function survey(replay, account, effects, named) {
	const [first] = effects.length ? await replay.run([{ calls: effects }]) : [[]]
	const failed = first.find((call) => !call.ok) ?? null
	const candidates = new Map()
	let more = false
	const add = (grant) => {
		if (grant.spender === ZERO) return
		const key = [grant.standard, grant.token, grant.spender, grant.tokenId ?? ''].join()
		if (candidates.size >= MOST && !candidates.has(key)) more = true
		// The last call on a permission decides it.
		else candidates.set(key, { ...candidates.get(key), ...grant, by: grant.by })
	}
	const door = (token) => ({ to: token, data: encode(SELECTOR.allowance, account, PERMIT2) })
	const contracts = [...new Set(named.filter((grant) => grant.standard === 'approve').map((grant) => grant.token))]
	const kinds = await detect(replay, contracts)
	for (const grant of named) {
		if (grant.standard !== 'approve') add(grant)
		else if (kinds.get(grant.token) === 'erc721') add({ ...grant, standard: 'item', tokenId: grant.asked, asked: 1n })
		else add({ ...grant, standard: 'erc20' })
	}
	const moved = new Set()
	const items = new Map()
	const move = (token, id, log, from) => {
		const change = Number(topic(log, from + 1) === account) - Number(topic(log, from) === account)
		if (change) items.set(`${token}${id}`, { token, id, change: change + (items.get(`${token}${id}`)?.change ?? 0) })
	}
	for (const log of first.flatMap((call) => call.logs)) {
		const token = log.address.toLowerCase()
		const count = log.topics.length
		if (log.topics[0] === TOPIC.transfer && count === 3 && [topic(log, 1), topic(log, 2)].includes(account))
			moved.add(token)
		if (log.topics[0] === TOPIC.transfer && count === 4) move(token, BigInt(log.topics[3]), log, 1)
		if (log.topics[0] === TOPIC.transferSingle && count === 4) move(token, number({ ok: true, data: log.data }), log, 2)
		if (log.topics[0] === TOPIC.transferBatch && count === 4) move(token, null, log, 2)
		if (count < 3 || topic(log, 1) !== account) continue
		if (log.topics[0] === TOPIC.approval && count === 3) add({ standard: 'erc20', token, spender: topic(log, 2) })
		if (log.topics[0] === TOPIC.approval && count === 4) {
			add({ standard: 'item', token, spender: topic(log, 2), tokenId: BigInt(log.topics[3]) })
		}
		if (log.topics[0] === TOPIC.approvalForAll) add({ standard: 'collection', token, spender: topic(log, 2) })
		if (token === PERMIT2 && (log.topics[0] === TOPIC.permit2Approval || log.topics[0] === TOPIC.permit2Permit)) {
			add({ standard: 'permit2', token: topic(log, 2), spender: topic(log, 3) })
		}
	}
	const grants = [...candidates.values()]
	const tokens = [
		...new Set([...grants.map((grant) => grant.token), ...moved, ...[...items.values()].map((item) => item.token)]),
	]
	if (tokens.length > 3 * MOST)
		throw new RequestError(`This request touches ${tokens.length} tokens. We can check ${3 * MOST}`)
	const limits = grants.map((grant) => readLimit(grant, account))
	const balances = tokens.map((token) => balanceOf(token, account))
	const facts = tokens.flatMap((token) => [
		{ to: token, data: encode(SELECTOR.symbol) },
		{ to: token, data: encode(SELECTOR.decimals) },
		{ to: token, data: encode(SELECTOR.totalSupply) },
	])
	const [calls] = await replay.run([
		{
			calls: [
				...limits,
				...balances,
				...effects,
				...limits,
				...balances,
				...grants.map((grant) => door(grant.token)),
				...facts,
			],
		},
	])
	const take = (count) => calls.splice(0, count)
	const before = take(limits.length)
	const held = take(balances.length)
	take(effects.length)
	const after = take(limits.length)
	const left = take(balances.length)
	const doors = take(grants.length)
	const assets = new Map(
		tokens.map((token, index) => {
			const [symbol, decimals, supply] = take(3)
			const places = decimals.ok && decimals.data.length === 66 ? Number(number(decimals)) : null
			return [
				token,
				{
					address: token,
					symbol: safeSymbol(symbol),
					decimals: places !== null && places <= 77 ? places : null,
					supply: number(supply),
					before: number(held[index]),
					after: number(left[index]),
					readable: left[index].ok && left[index].data.length >= 66,
				},
			]
		}),
	)
	return {
		failed: failed ? { reason: failed.reason } : null,
		assets,
		moved,
		more,
		items: [...items.values()].filter((item) => item.change),
		grants: dropGuesses(
			grants.map((grant, index) => {
				const now = parseLimit(grant, after[index], replay.time)
				const was = parseLimit(grant, before[index], replay.time)
				return {
					...grant,
					before: grant.standard === 'once' ? 0n : was.amount,
					beforeExpires: grant.standard === 'permit2' && was.expires !== MAX_UINT48 ? was.expires : null,
					after: grant.standard === 'once' ? grant.amount : now.amount,
					expires: grant.standard === 'permit2' && now.expires !== MAX_UINT48 ? now.expires : null,
					/** Permit2 can only move a token the account has approved it for. */
					closed: (grant.standard === 'permit2' || grant.via === PERMIT2) && number(doors[index]) === 0n,
					nonce: grant.nonce ?? now.nonce,
					// A token that accepts an approval and then reports zero is not a reason to relax.
					unread: grant.standard !== 'once' && Boolean(now.unread || (grant.asked && !failed && now.amount === 0n)),
					stored: was.nonce,
				}
			}),
		),
	}
}

/**
 * An NFT that does not say it is one is first read as a token. Drop that guess only when the contract shows a live
 * permission for the same spender as an item, so an event alone can never hide a permission.
 */
const dropGuesses = (grants) =>
	grants.filter(
		(grant) =>
			grant.standard !== 'erc20' ||
			grant.after > 0n ||
			!grants.some(
				(item) =>
					item.standard === 'item' && item.after > 0n && item.token === grant.token && item.spender === grant.spender,
			),
	)

function safeSymbol(call) {
	try {
		return (call.ok && text(call.data)) || null
	} catch {
		return null
	}
}

async function detect(replay, contracts) {
	if (!contracts.length) return new Map()
	const id = `${SELECTOR.supportsInterface}80ac58cd${'0'.repeat(56)}`
	const [calls] = await replay.run([{ calls: contracts.map((to) => ({ to, data: `0x${id}` })) }])
	return new Map(
		contracts.map((token, index) => [
			token,
			calls[index].data.length === 66 && number(calls[index]) === 1n ? 'erc721' : 'erc20',
		]),
	)
}

/**
 * The spender's next moves, each measured by the change in the account's balance:
 * take everything allowed now, take again after a later payment, then try after the permission ends or is switched off.
 */
export async function drain(replay, account, effects, grant, asset, { signed = false } = {}) {
	if (grant.standard === 'collection' || grant.standard === 'item')
		return drainNft(replay, account, effects, grant, asset)
	const holds = asset.after
	const once = grant.standard === 'once'
	if (once && holds === 0n) return []
	const first = holds < grant.after ? holds : grant.after
	let donor = null
	if (first === 0n) {
		donor = await replay.findDonor(grant.token, [account, grant.spender, COLLECTOR])
		if (!donor) return []
	}
	const payment = donor ? donorAmount(donor.amount, asset.decimals) : first
	// Most tokens never lower a very large limit, and some lower every limit. Try the whole payment, then what must be left.
	const rest = donor ? grant.after : grant.after - first
	const tries = rest > 0n && rest < payment ? [payment, rest] : [payment]
	const later = once ? null : laterTime(replay.time, grant.expires)
	const read = balanceOf(grant.token, account)
	const pay = { from: donor?.address ?? COLLECTOR, to: grant.token, data: encode(SELECTOR.transfer, account, payment) }
	const blocks = [{ calls: [...effects, read, ...(donor ? [] : [pull(grant, account, first)]), read] }]
	if (later) blocks.push({ at: later, calls: [pay, read, ...tries.map((value) => pull(grant, account, value)), read] })
	const off = once ? [] : offCalls(grant, account, { signed })
	const try1 = donor ? [pay] : []
	const attempt = donor ? (payment < grant.after ? payment : grant.after) : first
	const offBlocks = [{ calls: [...effects, ...off, ...try1, read, pull(grant, account, attempt), read] }]
	const ended = grant.expires !== null && grant.expires >= replay.time
	const endBlocks = [
		{ calls: effects },
		{ at: (grant.expires ?? 0n) + 1n, calls: [...try1, read, pull(grant, account, attempt), read] },
	]
	// Clearing the limit before anyone submits the signature: the permit then sets the limit again.
	const early = signed && grant.standard === 'erc20'
	const wake = { from: account, to: grant.token, data: encode(SELECTOR.approve, PERMIT2, MAX_UINT256) }
	const [spend, stop, end, late, woken] = await Promise.all([
		replay.run(blocks),
		once ? null : replay.run(offBlocks),
		ended ? replay.run(endBlocks) : null,
		early ? replay.run([{ calls: [...off, ...effects, ...try1, read, pull(grant, account, attempt), read] }]) : null,
		grant.closed
			? replay.run([{ calls: [...effects, wake, ...try1, read, pull(grant, account, attempt), read] }])
			: null,
	])
	const steps = []
	if (!donor) steps.push(measure('now', spend[0].slice(-3), replay.time))
	if (woken) steps.push(measure('woken', woken[0].slice(-3), replay.time))
	if (later && !grant.closed && spend[1][0].ok) steps.push({ ...measure('later', spend[1].slice(1), later), payment })
	if (end) steps.push(measure('ended', end[1].slice(-3), grant.expires + 1n))
	if (late) steps.push(measure('late', late[0].slice(-3), replay.time))
	if (stop) {
		const start = effects.length
		const worked = stop[0].slice(start, start + off.length).every((call) => call.ok)
		steps.push({ ...measure('off', stop[0].slice(-3), replay.time), switched: worked })
	}
	return steps
}

const donorAmount = (available, decimals) => {
	const hundred = 100n * 10n ** BigInt(decimals ?? 0)
	return available < hundred ? available : hundred
}

/** A year from now, or shortly before the permission ends when that comes first. */
function laterTime(time, expires) {
	const year = time + YEAR
	if (expires === null || expires > year) return year
	const last = expires - 60n
	return last > time + 60n ? last : null
}

function measure(id, calls, at) {
	const [before, after] = [calls[0], calls.at(-1)]
	const attempts = calls.slice(1, -1)
	const taken = number(before) - number(after)
	const accepted = attempts.some((call) => call.ok)
	return {
		id,
		at,
		ok: accepted && taken > 0n,
		accepted,
		had: number(before),
		taken: taken > 0n ? taken : 0n,
		reason: attempts[0].reason,
	}
}

async function drainNft(replay, account, effects, grant, asset) {
	let id = grant.tokenId
	if (id === undefined) {
		if (asset.after === 0n) return []
		const [calls] = await replay.run([
			{ calls: [{ to: grant.token, data: encode(SELECTOR.tokenOfOwnerByIndex, account, 0n) }] },
		])
		if (!calls[0].ok || calls[0].data.length !== 66) return []
		id = number(calls[0])
	}
	const owner = { to: grant.token, data: encode(SELECTOR.ownerOf, id) }
	const take = pull(grant, account, id)
	const back = { from: COLLECTOR, to: grant.token, data: encode(SELECTOR.transferFrom, COLLECTOR, account, id) }
	const later = replay.time + YEAR
	const [spend, stop] = await Promise.all([
		replay.run([{ calls: [...effects, owner, take, owner] }, { at: later, calls: [back, owner, take, owner] }]),
		replay.run([{ calls: [...effects, ...offCalls(grant, account), owner, take, owner] }]),
	])
	const holder = (call) => (call.ok && call.data.length === 66 ? reader(call.data).address(0) : null)
	const step = (name, [before, attempt, after], at) => {
		const took = holder(before) === account && holder(after) !== account
		return { id: name, at, ok: took, taken: took ? 1n : 0n, tokenId: id, reason: attempt.reason }
	}
	const steps = [step('now', spend[0].slice(-3), replay.time)]
	if (spend[1][0].ok) steps.push(step('later', spend[1].slice(-3), later))
	steps.push({ ...step('off', stop[0].slice(-3), replay.time), switched: stop[0][effects.length].ok })
	return steps
}

/** Approving Permit2 itself lets nobody in yet. Show both halves: a stranger is refused, then one signature lets the stranger in. */
export async function drainGateway(replay, account, effects, grant, asset) {
	const amount = asset.after < grant.after ? asset.after : grant.after
	if (amount === 0n) return []
	const guest = { standard: 'permit2', token: grant.token, spender: STRANGER }
	const read = balanceOf(grant.token, account)
	const take = pull(guest, account, amount)
	const sign = {
		from: account,
		to: PERMIT2,
		data: encode(SELECTOR.permit2Approve, grant.token, STRANGER, amount, replay.time + DAY),
	}
	const [now, signed, off] = await Promise.all([
		replay.run([{ calls: [...effects, read, take, read] }]),
		replay.run([{ calls: [...effects, sign, read, take, read] }]),
		replay.run([{ calls: [...effects, ...offCalls(grant, account), sign, read, take, read] }]),
	])
	return [
		measure('now', now[0].slice(-3), replay.time),
		measure('signed', signed[0].slice(-3), replay.time),
		{ ...measure('off', off[0].slice(-3), replay.time), switched: off[0][effects.length].ok },
	]
}
