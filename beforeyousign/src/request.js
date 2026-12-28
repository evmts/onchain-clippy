// Turns what a wallet is asked to sign into one shape: who, on which chain, and either calls or typed data.

/** A problem with the input that the person can fix. */
export class RequestError extends Error {
	name = 'RequestError'
}

const ADDRESS = /^0x[\da-f]{40}$/i
/** Requests that ask for a signature or a permission, but whose content we cannot replay. */
const UNREAD = new Set([
	'eth_sign',
	'personal_sign',
	// ERC-7715, by its current and earlier names
	'wallet_requestExecutionPermissions',
	'wallet_grantPermissions',
])
const HEX = /^0x([\da-f]{2})*$/i

/** Accepts `0X` and mixed case. Changing the case of hex once slipped past a scanner, so normalize before reading. */
export function address(value, label) {
	const text = typeof value === 'string' ? value.trim().replace(/^0X/, '0x') : ''
	if (!ADDRESS.test(text)) throw new RequestError(`${label} is not an Ethereum address`)
	return text.toLowerCase()
}

export function quantity(value, label) {
	if (typeof value === 'bigint' && value >= 0n) return value
	if (typeof value === 'number') {
		if (Number.isSafeInteger(value) && value >= 0) return BigInt(value)
		throw new RequestError(`${label} lost precision as a JSON number. Put it in quotes`)
	}
	if (typeof value === 'string' && /^(0x[\da-f]+|\d+)$/i.test(value.trim())) return BigInt(value.trim().toLowerCase())
	throw new RequestError(`${label} is not a whole number`)
}

function hex(value, label) {
	const text = typeof value === 'string' ? value.trim().replace(/^0X/, '0x') : ''
	if (!HEX.test(text)) throw new RequestError(`${label} is not complete hex data`)
	return text.toLowerCase()
}

const chain = (value) => {
	if (value === undefined || value === null || value === '') return null
	const id = Number(quantity(value, 'The chain ID'))
	if (!Number.isSafeInteger(id) || id < 1) throw new RequestError('The chain ID is not valid')
	return id
}

function readCall(tx, from, label = 'The transaction') {
	if (!tx || typeof tx !== 'object') throw new RequestError(`${label} is missing`)
	const input = tx.data ?? tx.input ?? '0x'
	if (tx.data !== undefined && tx.input !== undefined && hex(tx.data, 'data') !== hex(tx.input, 'input')) {
		throw new RequestError(`${label} has different values in "data" and "input"`)
	}
	return {
		from,
		to: tx.to ? address(tx.to, 'The "to" field') : null,
		data: hex(input, 'The "data" field'),
		value: tx.value === undefined || tx.value === null ? 0n : quantity(tx.value, 'The "value" field'),
	}
}

function readTyped(value) {
	let typed = value
	if (typeof typed === 'string') {
		try {
			typed = JSON.parse(typed)
		} catch {
			throw new RequestError('The typed data is not valid JSON')
		}
	}
	if (!typed || typeof typed !== 'object' || !typed.types || !typed.primaryType || !typed.message) {
		throw new RequestError('The typed data needs "types", "primaryType" and "message"')
	}
	const fields = Object.values(typed.types)
	const readable = fields.every((list) => Array.isArray(list) && list.every((field) => field?.name && field?.type))
	if (!readable) throw new RequestError('The "types" in the typed data are not complete')
	return typed.domain === null ? { ...typed, domain: {} } : typed
}

/**
 * @param {string | object} input  A JSON-RPC request, a transaction or EIP-712 typed data, as an object or JSON text.
 * @param {{ account?: string, chainId?: number | string, to?: string }} [options]  Used when the request does not name them.
 *   `to` is only for bare hex data.
 */
export function readRequest(input, options = {}) {
	let raw = input
	if (typeof raw === 'string') {
		// Many wallets show only this hex and the contract it goes to.
		if (/^\s*0x[\da-f]*\s*$/i.test(raw)) {
			if (!options.to) throw new RequestError('That is only the data. Add the contract it is sent to')
			raw = { to: options.to, data: raw.trim() }
			if (options.account) raw.from = options.account
			if (options.chainId) raw.chainId = options.chainId
		} else
			try {
				raw = JSON.parse(raw)
			} catch {
				throw new RequestError('That is not JSON. Paste the whole request, from the first { to the last }')
			}
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new RequestError('Paste one request object')
	const account = options.account ? address(options.account, 'The account') : null
	const named = (value) => {
		const from = value ? address(value, 'The "from" field') : null
		if (from && account && from !== account) throw new RequestError('The request is for a different account')
		return from ?? account
	}
	const base = { raw, chainId: chain(raw.chainId ?? options.chainId), typed: null, calls: [], delegates: [] }

	const { method, params } = raw
	if (typeof method === 'string') {
		if (!Array.isArray(params)) throw new RequestError('The request needs a "params" list')
		if (/^eth_signTypedData(_v[34])?$/.test(method)) {
			// eth_signTypedData_v4 sends [account, data]. The oldest form sends [data, account].
			const reversed = !(typeof params[0] === 'string' && ADDRESS.test(params[0].trim()))
			const [account, data] = reversed ? [params[1], params[0]] : params
			return finishTyped(base, readTyped(data), named(account))
		}
		if (method === 'eth_sendTransaction' || method === 'eth_signTransaction') {
			return finishTransaction(base, params[0], named(params[0]?.from))
		}
		if (method === 'wallet_sendCalls') {
			const batch = params[0]
			if (!Array.isArray(batch?.calls) || !batch.calls.length) throw new RequestError('The batch has no calls')
			const from = named(batch.from)
			if (!from) throw new RequestError('Add the account that will sign')
			const calls = batch.calls.map((call, index) => readCall(call, from, `Call ${index + 1}`))
			const delegates = [batch, ...batch.calls].flatMap(readDelegates)
			return { ...base, kind: 'batch', chainId: chain(batch.chainId) ?? base.chainId, account: from, calls, delegates }
		}
		if (UNREAD.has(method)) return { ...base, kind: 'message', method, account }
		throw new RequestError(`${method.slice(0, 40)} is not a signing request`)
	}
	if (raw.types && raw.primaryType) return finishTyped(base, readTyped(raw), account)
	if ('to' in raw || 'data' in raw || 'input' in raw) return finishTransaction(base, raw, named(raw.from))
	throw new RequestError('Paste a transaction, a typed-data signature or a wallet request')
}

/** EIP-7702: code the account would run from now on. */
const readDelegates = ({ authorizationList: list }) =>
	Array.isArray(list)
		? list.map((item) => address(item?.address ?? item?.contractAddress, 'The delegation target'))
		: []

function finishTransaction(base, tx, from) {
	if (!from) throw new RequestError('Add the account that will sign')
	const call = readCall(tx, from)
	return {
		...base,
		kind: 'transaction',
		chainId: chain(tx.chainId) ?? base.chainId,
		account: from,
		calls: [call],
		delegates: readDelegates(tx),
	}
}

function finishTyped(base, typed, account) {
	const chainId = chain(typed.domain?.chainId)
	if (chainId && base.chainId && chainId !== base.chainId) {
		throw new RequestError(`The signature is for chain ${chainId}, not chain ${base.chainId}`)
	}
	return { ...base, kind: 'signature', chainId: chainId ?? base.chainId, account, typed }
}
