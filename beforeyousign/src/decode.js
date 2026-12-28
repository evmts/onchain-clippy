// Reads which permissions a request names. Nothing here is trusted as the outcome: replay.js runs it and reads the result.
import { MAX_UINT160, MAX_UINT256, PERMIT2, SELECTOR, ZERO, encode, reader } from './abi.js'
import { RequestError, address, quantity } from './request.js'

const TYPES = {
	Permit: [
		'Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)',
		'Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)',
	],
	PermitSingle: [
		'PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)',
	],
	PermitBatch: [
		'PermitBatch(PermitDetails[] details,address spender,uint256 sigDeadline)PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)',
	],
	PermitTransferFrom: [
		'PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)',
	],
	PermitBatchTransferFrom: [
		'PermitBatchTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)',
	],
	TransferWithAuthorization: [
		'TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)',
	],
	ReceiveWithAuthorization: [
		'ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)',
	],
}
const WITNESS = {
	PermitWitnessTransferFrom: 'TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,',
	PermitBatchWitnessTransferFrom: 'TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline,',
}

/** The EIP-712 type string: what the signature actually covers. A field missing from `types` is shown by some wallets but never signed. */
export function encodeType(types, primary) {
	const seen = new Set()
	const visit = (name) => {
		if (seen.has(name) || !Array.isArray(types[name])) return
		seen.add(name)
		for (const field of types[name]) visit(String(field.type).replace(/\[\d*\]$/, ''))
	}
	visit(primary)
	seen.delete(primary)
	return [primary, ...[...seen].sort()]
		.map((name) => `${name}(${(types[name] ?? []).map((field) => `${field.type} ${field.name}`).join(',')})`)
		.join('')
}

const uint = (value, label, max = MAX_UINT256) => {
	const number = quantity(value, label)
	if (number > max) throw new RequestError(`${label} is too large`)
	return number
}
const flag = (value) => {
	if (value === true || value === 'true' || value === 1 || value === '1') return true
	if (value === false || value === 'false' || value === 0 || value === '0') return false
	throw new RequestError('"allowed" must be true or false')
}

/**
 * Explains what a typed-data signature authorizes, plus calls from the signer that leave the same on-chain state as
 * submitting the signature. The signature itself does not exist yet, so the replay uses those calls.
 * Returns null for anything whose signed fields are not exactly a known permission.
 */
export function readSignature(typed, signer) {
	const { primaryType, message, domain = {} } = typed
	const type = encodeType(typed.types, primaryType)
	const witness = Object.hasOwn(WITNESS, primaryType) ? WITNESS[primaryType] : undefined
	const known =
		(Object.hasOwn(TYPES, primaryType) && TYPES[primaryType].includes(type)) ||
		(witness && type.startsWith(`${primaryType}(${witness}`))
	if (!known) return null
	// Some wallets hash only the domain fields this type lists. If it leaves out the contract or the chain, the signature
	// is not tied to the one shown.
	const listed = typed.types.EIP712Domain
	if (
		Array.isArray(listed) &&
		['verifyingContract', 'chainId'].some((name) => name in domain && !listed.some((field) => field.name === name))
	)
		return null
	const contract = domain.verifyingContract ? address(domain.verifyingContract, 'The verifying contract') : null
	if (!contract) return null
	const need = (value) => {
		const account = value ?? signer
		if (!account) throw new RequestError('Add the account that will sign. This signature does not name it')
		if (signer && account !== signer) throw new RequestError('The signature is for a different account')
		return account
	}

	if (primaryType === 'Permit') {
		// Decide by the signed type. A stray unsigned field in the message must not change the meaning.
		const dai = type === TYPES.Permit[1]
		const owner = need(address(dai ? message.holder : message.owner, 'The owner'))
		const spender = address(message.spender, 'The spender')
		const amount = dai ? (flag(message.allowed) ? MAX_UINT256 : 0n) : uint(message.value, 'The amount')
		const deadline = uint(dai ? message.expiry : message.deadline, 'The deadline')
		return {
			type: dai ? 'dai' : 'eip2612',
			account: owner,
			contract,
			nonce: uint(message.nonce, 'The nonce'),
			deadline: dai && deadline === 0n ? MAX_UINT256 : deadline,
			grants: [{ standard: 'erc20', token: contract, spender, amount }],
			calls: [{ from: owner, to: contract, data: encode(SELECTOR.approve, spender, amount), value: 0n }],
		}
	}

	if (primaryType === 'PermitSingle' || primaryType === 'PermitBatch') {
		if (contract !== PERMIT2) return null
		const owner = need(null)
		const spender = address(message.spender, 'The spender')
		const details = [message.details].flat()
		if (!details.length || details.length > 20) throw new RequestError('The signature lists too many tokens')
		const grants = details.map((detail) => ({
			standard: 'permit2',
			token: address(detail?.token, 'A token'),
			spender,
			amount: uint(detail.amount, 'The amount', MAX_UINT160),
			expiration: uint(detail.expiration, 'The expiration', (1n << 48n) - 1n),
			nonce: uint(detail.nonce, 'The nonce', (1n << 48n) - 1n),
		}))
		return {
			type: 'permit2',
			account: owner,
			contract,
			deadline: uint(message.sigDeadline, 'The deadline'),
			grants,
			calls: grants.map(({ token, amount, expiration }) => ({
				from: owner,
				to: PERMIT2,
				data: encode(SELECTOR.permit2Approve, token, spender, amount, expiration),
				value: 0n,
			})),
		}
	}

	if (primaryType.endsWith('WithAuthorization')) {
		const owner = need(address(message.from, 'The owner'))
		const to = address(message.to, 'The recipient')
		if (!/^0x[\da-f]{64}$/i.test(message.nonce)) throw new RequestError('The nonce is not 32 bytes of hex')
		return {
			type: 'eip3009',
			account: owner,
			contract,
			nonceKey: message.nonce,
			validAfter: uint(message.validAfter, 'The start time'),
			// The contract requires now < validBefore, so the last usable second is one earlier.
			deadline: uint(message.validBefore, 'The deadline') - 1n,
			grants: [{ standard: 'once', token: contract, spender: to, amount: uint(message.value, 'The amount') }],
			calls: [],
		}
	}

	if (contract !== PERMIT2) return null
	const owner = need(null)
	const spender = address(message.spender, 'The spender')
	const permitted = [message.permitted].flat()
	if (!permitted.length || permitted.length > 20) throw new RequestError('The signature lists too many tokens')
	// One signature can list a token more than once, and each entry can be taken.
	const totals = new Map()
	for (const item of permitted) {
		const token = address(item?.token, 'A token')
		const total = (totals.get(token) ?? 0n) + uint(item.amount, 'The amount')
		totals.set(token, total > MAX_UINT256 ? MAX_UINT256 : total)
	}
	return {
		type: 'permit2-once',
		account: owner,
		contract,
		witness: Boolean(witness),
		nonce: uint(message.nonce, 'The nonce'),
		deadline: uint(message.deadline, 'The deadline'),
		grants: [...totals].map(([token, amount]) => ({
			standard: 'once',
			token,
			spender,
			amount,
			via: PERMIT2,
			nonce: uint(message.nonce, 'The nonce'),
		})),
		calls: [],
	}
}

/** Unwraps `multicall` so a permission inside it is named too. */
function unwrap(call, depth = 0) {
	const selector = call.data.slice(2, 10)
	const start = selector === SELECTOR.multicall ? 0 : selector === SELECTOR.multicallDeadline ? 1 : -1
	if (start < 0 || depth > 3) return [call]
	try {
		const data = reader(call.data.slice(10))
		const list = data.offset(start)
		const count = Number(data.number(list))
		if (count > 100) return [call]
		return Array.from({ length: count }, (_, index) => ({
			...call,
			data: data.bytes(data.offset(list + 1 + index, list + 1)),
		})).flatMap((inner) => unwrap(inner, depth + 1))
	} catch {
		return [call]
	}
}

/** Permissions named directly in calldata. An ERC-20 and an ERC-721 `approve` look identical, so both are returned as `approve`. */
export function readCalls(calls) {
	const found = []
	for (const call of calls.flatMap((item) => unwrap(item))) {
		if (!call.to) continue
		const data = reader(call.data.slice(10))
		try {
			switch (call.data.slice(2, 10)) {
				case SELECTOR.approve:
					found.push({ standard: 'approve', token: call.to, spender: data.address(0), asked: data.number(1) })
					break
				case SELECTOR.increaseAllowance:
				case SELECTOR.decreaseAllowance: {
					const more = call.data.startsWith(`0x${SELECTOR.increaseAllowance}`)
					const by = data.number(1)
					found.push({
						standard: 'approve',
						token: call.to,
						spender: data.address(0),
						asked: more ? by : 0n,
						by: more ? by : -by,
					})
					break
				}
				case SELECTOR.setApprovalForAll:
					found.push({ standard: 'collection', token: call.to, spender: data.address(0), asked: data.number(1) })
					break
				case SELECTOR.permit2Approve:
					if (call.to === PERMIT2) {
						found.push({
							standard: 'permit2',
							token: data.address(0),
							spender: data.address(1),
							expiration: data.number(3),
						})
					}
					break
				case SELECTOR.lockdown: {
					if (call.to !== PERMIT2) break
					const list = data.offset(0)
					for (let index = 0; index < Math.min(20, Number(data.number(list))); index++) {
						const at = list + 1 + index * 2
						found.push({ standard: 'permit2', token: data.address(at), spender: data.address(at + 1) })
					}
				}
			}
		} catch (error) {
			if (!(error instanceof RangeError)) throw error
		}
	}
	return found.filter((grant) => grant.spender !== ZERO)
}

const PLAIN = new Set([
	'',
	SELECTOR.transfer,
	SELECTOR.transferFrom,
	SELECTOR.invalidateNonces,
	SELECTOR.invalidateUnorderedNonces,
])

/** Whether every call is one whose permissions we know how to look for. */
export function recognizes(calls) {
	return calls
		.flatMap((call) => unwrap(call))
		.every((call) => PLAIN.has(call.data.slice(2, 10)) || readCalls([call]).length > 0)
}

/**
 * Rewrites the request to ask for less. Returns null where the amount is not the request's to change,
 * such as an approval nested inside another contract's call.
 */
export function limitRequest(request, amount) {
	const raw = structuredClone(request.raw)
	if (request.kind === 'signature') {
		const target = typedTarget(raw)
		const { message, primaryType } = target.typed
		if (primaryType === 'Permit' && 'value' in message) message.value = String(uint(amount, 'The amount'))
		else if (primaryType === 'PermitSingle') message.details.amount = String(uint(amount, 'The amount', MAX_UINT160))
		else if (primaryType === 'PermitTransferFrom') message.permitted.amount = String(uint(amount, 'The amount'))
		else return null
		return target.write()
	}
	if (request.kind !== 'transaction') return null
	const tx = raw.params ? raw.params[0] : raw
	const data = request.calls[0].data
	const selector = data.slice(2, 10)
	if (selector !== SELECTOR.approve && selector !== SELECTOR.permit2Approve) return null
	const index = selector === SELECTOR.approve ? 1 : 2
	const max = selector === SELECTOR.approve ? MAX_UINT256 : MAX_UINT160
	const at = 10 + index * 64
	if (data.length < at + 64) return null
	const next = data.slice(0, at) + uint(amount, 'The amount', max).toString(16).padStart(64, '0') + data.slice(at + 64)
	if (tx.input !== undefined) tx.input = next
	if (tx.data !== undefined || tx.input === undefined) tx.data = next
	return raw
}

function typedTarget(raw) {
	if (!raw.params) return { typed: raw, write: () => raw }
	const index = raw.params.findIndex((item) => typeof item === 'object' || String(item).trim().startsWith('{'))
	const text = typeof raw.params[index] === 'string'
	const typed = text ? JSON.parse(raw.params[index]) : raw.params[index]
	return {
		typed,
		write: () => {
			if (text) raw.params[index] = JSON.stringify(typed)
			return raw
		},
	}
}
