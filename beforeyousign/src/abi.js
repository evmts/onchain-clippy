// The few ABI pieces this package needs. No dependency, so the page and the CLI ship the same code you read here.

export const SELECTOR = {
	approve: '095ea7b3',
	increaseAllowance: '39509351',
	decreaseAllowance: 'a457c2d7',
	permit: 'd505accf',
	daiPermit: '8fcbaf0c',
	setApprovalForAll: 'a22cb465',
	transfer: 'a9059cbb',
	transferFrom: '23b872dd',
	permit2Approve: '87517c45',
	permit2TransferFrom: '36c78516',
	permit2Permit: '2b67b570',
	permit2PermitBatch: '2a2d80d1',
	lockdown: 'cc53287f',
	invalidateNonces: '65d9723c',
	invalidateUnorderedNonces: '3ff9dcb1',
	multicall: 'ac9650d8',
	multicallDeadline: '5ae401dc',
	allowance: 'dd62ed3e',
	permit2Allowance: '927da105',
	nonceBitmap: '4fe02b44',
	authorizationState: 'e94a0102',
	balanceOf: '70a08231',
	decimals: '313ce567',
	symbol: '95d89b41',
	totalSupply: '18160ddd',
	supportsInterface: '01ffc9a7',
	isApprovedForAll: 'e985e9c5',
	getApproved: '081812fc',
	ownerOf: '6352211e',
	tokenOfOwnerByIndex: '2f745c59',
	nonces: '7ecebe00',
}

export const TOPIC = {
	transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
	approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
	approvalForAll: '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31',
	permit2Approval: '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b',
	transferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
	transferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
	permit2Permit: '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec',
}

export const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3'
export const ZERO = `0x${'0'.repeat(40)}`
export const MAX_UINT256 = (1n << 256n) - 1n
export const MAX_UINT160 = (1n << 160n) - 1n
export const MAX_UINT48 = (1n << 48n) - 1n

/** One 32-byte word: an address, a boolean or an unsigned integer. */
export function word(value) {
	if (typeof value === 'boolean') return (value ? '1' : '0').padStart(64, '0')
	if (typeof value === 'string' && value.startsWith('0x')) return value.slice(2).toLowerCase().padStart(64, '0')
	const number = BigInt(value)
	if (number < 0n || number > MAX_UINT256) throw new RangeError('Value does not fit in 256 bits')
	return number.toString(16).padStart(64, '0')
}

export const encode = (selector, ...values) => `0x${selector}${values.map(word).join('')}`

/** Reads words from calldata or return data. Missing bytes throw instead of reading as zero. */
export function reader(hex) {
	const body = hex.startsWith('0x') ? hex.slice(2) : hex
	const at = (index) => {
		const start = index * 64
		if (!Number.isSafeInteger(index) || index < 0 || start + 64 > body.length) throw new RangeError('Truncated data')
		return body.slice(start, start + 64)
	}
	const number = (index) => BigInt(`0x${at(index)}`)
	return {
		number,
		address: (index) => `0x${at(index).slice(24).toLowerCase()}`,
		/** Byte offset stored at `index`, as a word index relative to `base`. */
		offset: (index, base = 0) => {
			const bytes = number(index)
			if (bytes % 32n !== 0n || bytes > 1_000_000n) throw new RangeError('Unsupported data offset')
			return base + Number(bytes / 32n)
		},
		bytes: (index) => {
			const length = Number(number(index))
			const start = (index + 1) * 64
			if (length > 1_000_000 || start + length * 2 > body.length) throw new RangeError('Truncated data')
			return `0x${body.slice(start, start + length * 2)}`
		},
	}
}

const CONTROL = /[\p{C}\p{Zl}\p{Zp}]/gu

/** Decodes a token's `symbol()`, which may be a string or bytes32. The token picks this text, so strip anything unprintable. */
export function text(hex, max = 24) {
	const data = reader(hex)
	const size = (hex.length - 2) / 64
	let bytes
	if (size === 1) bytes = hex.slice(2).replace(/(00)+$/, '')
	else bytes = data.bytes(data.offset(0)).slice(2)
	const decoded = new TextDecoder().decode(
		Uint8Array.from(bytes.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)),
	)
	return decoded.replace(CONTROL, '').trim().slice(0, max)
}
