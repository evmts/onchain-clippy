// Requests to try. The accounts are public exchange and treasury wallets, used only for their balances.
import { MAX_UINT160, MAX_UINT256, PERMIT2, SELECTOR, encode } from './abi.js'

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const APE = '0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d'
const HOLDER = '0xdfd5293d8e347dfe59e90efd55b2956a1343963d'
const APP = '0x66a9893cc07d91d95644aedd05d03f95e1dba8af'
const PERSON = '0x9e5b1c3f8a7d42e6b0c4d5a1f3e8b7c6d2a49051'

const send = (from, to, data) => ({
	method: 'eth_sendTransaction',
	params: [{ from, to, value: '0x0', data, chainId: '0x1' }],
})
const sign = (account, typed) => ({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(typed)] })
const fields = (text) => text.split(',').map((field) => ({ type: field.split(' ')[0], name: field.split(' ')[1] }))

export function examples(now = Math.floor(Date.now() / 1000)) {
	return {
		unlimited: { title: 'Unlimited approval', request: send(HOLDER, USDC, encode(SELECTOR.approve, APP, MAX_UINT256)) },
		limited: {
			title: 'Approval for 100 USDC',
			request: send(HOLDER, USDC, encode(SELECTOR.approve, APP, 100_000_000n)),
		},
		permit: {
			title: 'Permit signature',
			request: sign(HOLDER, {
				types: { Permit: fields('address owner,address spender,uint256 value,uint256 nonce,uint256 deadline') },
				primaryType: 'Permit',
				domain: { name: 'USD Coin', version: '2', chainId: 1, verifyingContract: USDC },
				message: {
					owner: HOLDER,
					spender: PERSON,
					value: String(MAX_UINT256),
					nonce: '0',
					deadline: String(now + 30 * 86_400),
				},
			}),
		},
		permit2: {
			title: 'Permit2 signature',
			request: sign(HOLDER, {
				types: {
					PermitSingle: fields('PermitDetails details,address spender,uint256 sigDeadline'),
					PermitDetails: fields('address token,uint160 amount,uint48 expiration,uint48 nonce'),
				},
				primaryType: 'PermitSingle',
				domain: { name: 'Permit2', chainId: 1, verifyingContract: PERMIT2 },
				message: {
					details: { token: USDC, amount: String(MAX_UINT160), expiration: String(now + 30 * 86_400), nonce: '0' },
					spender: APP,
					sigDeadline: String(now + 1800),
				},
			}),
		},
		nfts: {
			title: 'All your NFTs',
			request: send(
				'0xdbfd76af2157dc15ee4e57f3f942bb45ba84af24',
				APE,
				encode(SELECTOR.setApprovalForAll, PERSON, true),
			),
		},
		gateway: {
			title: 'Approving Permit2',
			request: send(HOLDER, USDC, encode(SELECTOR.approve, PERMIT2, MAX_UINT256)),
		},
	}
}
