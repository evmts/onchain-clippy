import { type Abi, type Address, type Hex, decodeFunctionData, isAddress, isHex } from 'viem'

type PreviewRequest = {
	chainId: number
	data: Hex
	from: Address
	to: Address
	value: bigint
}

function quantity(value: unknown): bigint {
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
	if (typeof value === 'string' && /^(0x[\da-f]+|[0-9]+)$/i.test(value)) return BigInt(value)
	throw new Error('Expected a nonnegative integer or hex quantity')
}

export function previewRequest(input: unknown): PreviewRequest {
	if (!input || typeof input !== 'object') throw new Error('Missing transaction')
	const { chainId, data, from, to, value } = input as Record<string, unknown>
	const chain = Number(quantity(chainId))
	if (!Number.isSafeInteger(chain) || chain < 1) throw new Error('Invalid chain ID')
	if (typeof from !== 'string' || !isAddress(from) || typeof to !== 'string' || !isAddress(to)) {
		throw new Error('Invalid contract call addresses')
	}
	if (!isHex(data) || data.length < 10 || data.length % 2 !== 0) throw new Error('Expected contract calldata')
	return { chainId: chain, data, from, to, value: value === undefined ? 0n : quantity(value) }
}

export function callParameters({ data, to, from, value }: PreviewRequest, abi: Abi) {
	const { functionName, args } = decodeFunctionData({ abi, data })
	return { abi, functionName, args, to, from, value, skipBalance: true }
}
