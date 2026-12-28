import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { PERMIT2, SELECTOR, encode, reader } from '../../src/abi.js'
import { http } from '../../src/node.js'

const code = JSON.parse(readFileSync(new URL('contracts.json', import.meta.url), 'utf8'))
const freePort = () =>
	new Promise((resolve) => {
		const server = createServer().listen(0, '127.0.0.1', () => {
			const { port } = server.address()
			server.close(() => resolve(port))
		})
	})
const text = (value) => {
	const hex = Buffer.from(value).toString('hex')
	return (hex.length / 2).toString(16).padStart(64, '0') + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')
}

/** A private anvil with the real Permit2 code at its real address. No outside network. */
export async function startChain() {
	const port = await freePort()
	const child = spawn(process.env.ANVIL ?? 'anvil', ['--port', String(port), '--silent', '--timestamp', '1798480000'], { stdio: 'inherit' })
	const url = `http://127.0.0.1:${port}`
	const provider = http(url)
	const rpc = (method, params = []) => provider.request({ method, params })
	for (let tries = 0; ; tries++) {
		try {
			await rpc('eth_chainId')
			break
		} catch (error) {
			if (tries > 200) throw error
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
	}
	const [me, app, other, ...rest] = (await rpc('eth_accounts')).map((item) => item.toLowerCase())
	await rpc('anvil_setCode', [PERMIT2, code.Permit2])
	const mine = async (tx) => {
		const hash = await rpc('eth_sendTransaction', [{ gas: '0x7a1200', ...tx }])
		let receipt = null
		while (!receipt) receipt = await rpc('eth_getTransactionReceipt', [hash])
		return { ok: receipt.status === '0x1', address: receipt.contractAddress?.toLowerCase() }
	}
	return {
		url, provider, rpc, me, app, other, rest, mine,
		stop: () => child.kill(),
		deploy: async (name, args = '') => (await mine({ from: other, data: code[name] + args })).address,
		token: async (symbol = 'COIN', decimals = 6) => {
			const args = (64).toString(16).padStart(64, '0') + decimals.toString(16).padStart(64, '0') + text(symbol)
			return (await mine({ from: other, data: code.Token + args })).address
		},
		mint: (token, to, value) => mine({ from: other, to: token, data: encode('40c10f19', to, value) }),
		mintItem: (token, to) => mine({ from: other, to: token, data: encode('6a627842', to) }),
		balance: async (token, who) => reader(await rpc('eth_call', [{ to: token, data: encode(SELECTOR.balanceOf, who) }, 'latest'])).number(0),
		sign: (from, typed) => rpc('eth_signTypedData_v4', [from, typed]),
		now: async () => Number((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp),
		wait: async (seconds) => {
			await rpc('evm_increaseTime', [seconds])
			await rpc('evm_mine')
		},
	}
}

const fields = (list) => list.split(',').map((field) => ({ type: field.split(' ')[0], name: field.split(' ')[1] }))
const domainType = fields('string name,string version,uint256 chainId,address verifyingContract')

export const permitData = (token, symbol, message) => ({
	types: { EIP712Domain: domainType, Permit: fields('address owner,address spender,uint256 value,uint256 nonce,uint256 deadline') },
	primaryType: 'Permit',
	domain: { name: symbol, version: '1', chainId: 31337, verifyingContract: token },
	message,
})
export const permit2Data = (details, spender, sigDeadline) => ({
	types: {
		EIP712Domain: fields('string name,uint256 chainId,address verifyingContract'),
		PermitSingle: fields('PermitDetails details,address spender,uint256 sigDeadline'),
		PermitDetails: fields('address token,uint160 amount,uint48 expiration,uint48 nonce'),
	},
	primaryType: 'PermitSingle',
	domain: { name: 'Permit2', chainId: 31337, verifyingContract: PERMIT2 },
	message: { details, spender, sigDeadline },
})
export const onceData = (token, amount, spender, nonce, deadline) => ({
	types: {
		EIP712Domain: fields('string name,uint256 chainId,address verifyingContract'),
		PermitTransferFrom: fields('TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline'),
		TokenPermissions: fields('address token,uint256 amount'),
	},
	primaryType: 'PermitTransferFrom',
	domain: { name: 'Permit2', chainId: 31337, verifyingContract: PERMIT2 },
	message: { permitted: { token, amount }, spender, nonce, deadline },
})
export const onceBatchData = (permitted, spender, nonce, deadline) => {
	const single = onceData('', '', spender, nonce, deadline)
	const { PermitTransferFrom: _, ...types } = single.types
	return {
		...single,
		types: { ...types, PermitBatchTransferFrom: fields('TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline') },
		primaryType: 'PermitBatchTransferFrom',
		message: { permitted, spender, nonce, deadline },
	}
}
const split = (signature) => [`0x${signature.slice(2, 66)}`, `0x${signature.slice(66, 130)}`, BigInt(`0x${signature.slice(130)}`)]
export const submitPermit = ({ owner, spender, value, deadline }, signature) => {
	const [r, s, v] = split(signature)
	return encode(SELECTOR.permit, owner, spender, BigInt(value), BigInt(deadline), v, r, s)
}
export const submitPermit2 = (owner, { details, spender, sigDeadline }, signature) =>
	encode(SELECTOR.permit2Permit, owner, details.token, BigInt(details.amount), BigInt(details.expiration), BigInt(details.nonce), spender, BigInt(sigDeadline), 256n, 65n) +
	signature.slice(2).padEnd(192, '0')
export const tx = (from, to, data, extra = {}) => ({ method: 'eth_sendTransaction', params: [{ from, to, data, chainId: '0x7a69', ...extra }] })
export const permit2BatchData = (details, spender, sigDeadline) => {
	const { PermitSingle: _, ...types } = permit2Data({}, spender, sigDeadline).types
	return {
		...permit2Data({}, spender, sigDeadline),
		types: { ...types, PermitBatch: fields('PermitDetails[] details,address spender,uint256 sigDeadline') },
		primaryType: 'PermitBatch',
		message: { details, spender, sigDeadline },
	}
}
export const submitPermit2Batch = (owner, { details, spender, sigDeadline }, signature) =>
	encode(
		SELECTOR.permit2PermitBatch,
		owner,
		96n,
		BigInt(32 * (7 + 4 * details.length)),
		96n,
		spender,
		BigInt(sigDeadline),
		BigInt(details.length),
		...details.flatMap((item) => [item.token, BigInt(item.amount), BigInt(item.expiration), BigInt(item.nonce)]),
		65n,
	) + signature.slice(2).padEnd(192, '0')
