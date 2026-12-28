/** Public nodes that answered eth_simulateV1 from a browser on 28 December 2026. Your own node keeps the request private. */
const PUBLIC = {
	1: 'https://eth.drpc.org',
	56: 'https://bsc-rpc.publicnode.com',
	137: 'https://polygon-bor-rpc.publicnode.com',
	8453: 'https://base-rpc.publicnode.com',
	42161: 'https://arbitrum-one-rpc.publicnode.com',
}
export const publicNode = (chainId) => PUBLIC[chainId] ?? null

/** A minimal EIP-1193 provider for an HTTP node. */
export function http(url, { timeout = 20_000, fetch = globalThis.fetch, pause = 600 } = {}) {
	let id = 0
	return {
		async request(call, last = false) {
			const { method, params = [] } = call
			const response = await fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
				signal: AbortSignal.timeout(timeout),
			})
			const body = await response.json().catch(() => null)
			const busy =
				response.status === 429 ||
				response.status >= 500 ||
				body?.error?.code === -32005 ||
				/too many requests|rate limit/i.test(body?.error?.message)
			if (busy && !last) {
				await new Promise((resolve) => setTimeout(resolve, pause))
				return this.request(call, true)
			}
			if (!body) throw new Error(`the node answered HTTP ${response.status}`)
			if (body.error) throw new Error(body.error.message ?? 'the node returned an error')
			return body.result
		},
	}
}
