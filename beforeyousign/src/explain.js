import { MAX_UINT256, PERMIT2, SELECTOR, encode } from './abi.js'
import { limitRequest, readCalls, readSignature, recognizes } from './decode.js'
import { Replay, drain, drainGateway, number, offCalls, survey, withGas } from './replay.js'
import { readRequest } from './request.js'
import { describe } from './words.js'

const MAX_REPLAYS = 4

/**
 * Explains the token permissions in a signing request by running them.
 *
 * @param {string | object} input  A wallet JSON-RPC request, a transaction or EIP-712 typed data.
 * @param {{ provider: { request(args: { method: string, params?: unknown[] }): Promise<any> }, account?: string, chainId?: number }} options
 *   `provider` needs eth_simulateV1. `account` is only required when the request does not name the signer.
 */
export async function explain(input, { provider, account, chainId } = {}) {
	const request = readRequest(input, { account, chainId })
	const signature = request.typed ? readSignature(request.typed, request.account) : null
	const base = {
		version: 1,
		kind: request.kind,
		account: signature?.account ?? request.account,
		chainId: request.chainId,
		block: null,
		grants: [],
		moves: [],
		value: request.calls.reduce((sum, call) => sum + call.value, 0n),
		delegates: request.delegates,
		signature: null,
	}
	if (request.kind === 'message' || (request.kind === 'signature' && !signature)) {
		return describe({
			...base,
			status: 'not-understood',
			subject: request.kind === 'message' ? request.method : String(request.typed.primaryType).slice(0, 60),
		})
	}

	const replay = new Replay(provider)
	await replay.pin(request.chainId)
	const effects = withGas(signature ? signature.calls : request.calls, replay.gasLimit)
	const named = signature ? signature.grants : readCalls(request.calls)
	const [found, accountKind] = await Promise.all([
		survey(replay, base.account, effects, named),
		replay.identify(base.account),
	])
	const usable = signature ? await checkSignature(replay, signature, found) : null
	const report = {
		...base,
		chainId: replay.chainId,
		block: { number: replay.number, time: replay.time },
		signature: signature && { ...signatureFacts(signature), usable },
		status: 'explained',
		failure: found.failed && { reason: found.failed.reason },
		moves: [...found.moved].map((token) => found.assets.get(token)).filter(({ before, after }) => before !== after),
		items: found.items.map((item) => ({ ...item, asset: found.assets.get(item.token) })),
		more: found.more,
		accountKind,
		/** A call we do not know can allow more than the permissions we found. */
		partial: !signature && !recognizes(request.calls),
		assumedChain: request.chainId === null || (request.typed !== null && request.typed.domain?.chainId === undefined),
	}
	// In a batch, an approval can stay even though a later call fails.
	const sticks = request.kind === 'batch' && found.grants.some((grant) => grant.after > grant.before)
	if (usable && !['ready', 'unchecked'].includes(usable)) report.status = 'unusable'
	else if (found.failed && !sticks) report.status = 'would-fail'
	else if (report.partial && !found.grants.length) report.status = 'not-recognized'

	const live = found.grants.filter(
		(grant) =>
			grant.before > 0n ||
			grant.after > 0n ||
			signature ||
			named.some((item) => item.token === grant.token && item.spender === grant.spender),
	)
	// Most to lose first: active, then no limit, then something to take today. Permit2 itself needs one more signature.
	const order = (grant) => {
		const asset = found.assets.get(grant.token)
		if (!grant.after) return grant.unread ? 8 : 9
		if (grant.standard === 'erc20' && grant.spender === PERMIT2) return asset.after > 0n ? 3 : 7
		return (isUnlimited(grant, asset) ? 0 : 2) + (asset.after > 0n ? 0 : 4)
	}
	live.sort((a, b) => order(a) - order(b))
	const spenders = new Map()
	await Promise.all(
		[...new Set(live.map((grant) => grant.spender))].map(async (who) => spenders.set(who, await replay.identify(who))),
	)
	const signed = Boolean(signature)
	report.grants = await Promise.all(
		live.map(async (grant, index) => {
			const asset = found.assets.get(grant.token)
			const gateway = grant.standard === 'erc20' && grant.spender === PERMIT2
			const replayed = report.status === 'explained' && grant.after > 0n && index < MAX_REPLAYS
			const steps = !replayed
				? []
				: gateway
					? await drainGateway(replay, base.account, effects, grant, asset)
					: await drain(replay, base.account, effects, grant, asset, { signed })
			return {
				...grant,
				gateway,
				asset,
				spenderKind: spenders.get(grant.spender),
				change: change(grant),
				unlimited: isUnlimited(grant, asset),
				steps,
				skipped: grant.after > 0n && index >= MAX_REPLAYS,
				off: grant.after > 0n ? offRequests(grant, base.account, replay.chainId, signed) : [],
				offByHand:
					grant.after > 0n ? offCalls(grant, base.account, { signed }).map(({ to, text }) => ({ to, text })) : [],
				canLimit:
					index === 0 && ['erc20', 'permit2', 'once'].includes(grant.standard) && limitRequest(request, 0n) !== null,
			}
		}),
	)
	return describe(report)
}

function change({ before, after, beforeExpires, expires }) {
	if (before === after && after && beforeExpires !== expires)
		return expires === null || expires > beforeExpires ? 'extended' : 'lowered'
	if (before === after) return after ? 'same' : 'none'
	if (!after) return 'removed'
	if (!before) return 'new'
	return after > before ? 'raised' : 'lowered'
}

/** More than every token in existence is no limit, whatever number the token uses to say so. */
function isUnlimited({ standard, after }, { supply }) {
	if (standard === 'collection') return after > 0n
	if (standard === 'item') return false
	return after >= (1n << 160n) - 1n || (supply > 0n && after >= supply)
}

function signatureFacts({ type, deadline, witness = false }) {
	return { type, deadline: deadline >= MAX_UINT256 ? null : deadline, witness }
}

/** Whether the contract would accept this signature now. */
async function checkSignature(replay, signature, found) {
	const { type, account, contract, nonce, deadline } = signature
	if (deadline < replay.time) return 'expired'
	const ask = async (data) => {
		const [[call]] = await replay.run([{ calls: [{ to: contract, data }] }])
		return call.ok && call.data.length === 66 ? number(call) : null
	}
	if (type === 'permit2') {
		// A batch may list one token twice. Each entry uses up a number, so the second one expects the next number.
		const seen = new Map()
		const checks = signature.grants.map((grant) => {
			const earlier = seen.get(grant.token) ?? 0n
			seen.set(grant.token, earlier + 1n)
			const now = found.grants.find((item) => item.token === grant.token && item.spender === grant.spender)
			return order(now?.stored ?? null, grant.nonce - earlier)
		})
		return ['used', 'later', 'unchecked'].find((state) => checks.includes(state)) ?? 'ready'
	}
	if (type === 'permit2-once') {
		const bits = await ask(encode(SELECTOR.nonceBitmap, account, nonce >> 8n))
		return bits !== null && (bits >> (nonce & 255n)) & 1n ? 'used' : 'ready'
	}
	if (type === 'eip3009') {
		if (signature.validAfter >= replay.time) return 'early'
		const state = await ask(encode(SELECTOR.authorizationState, account, signature.nonceKey))
		return state === null ? 'unchecked' : state ? 'used' : 'ready'
	}
	const stored = await ask(encode(SELECTOR.nonces, account))
	return order(stored, nonce)
}

/** Permits are numbered. The contract accepts only the next number. */
function order(stored, nonce) {
	if (stored === null) return 'unchecked'
	return nonce === stored ? 'ready' : nonce < stored ? 'used' : 'later'
}

const offRequests = (grant, account, chainId, signed) =>
	offCalls(grant, account, { signed }).map(({ to, data }) => ({
		method: 'eth_sendTransaction',
		params: [{ from: account, to, data, value: '0x0', chainId: `0x${chainId.toString(16)}` }],
	}))

/** The same request asking for less. `amount` is in the token's smallest unit. Null when the request cannot be edited. */
export function withLimit(input, amount, options) {
	return limitRequest(readRequest(input, options), amount)
}
