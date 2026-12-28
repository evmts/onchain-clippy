import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { MAX_UINT256, SELECTOR, encode } from '../src/abi.js'
import { permitData, startChain, tx } from './lib/chain.mjs'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
const run = (args, input = '') =>
	new Promise((resolve) => {
		const child = execFile(
			process.execPath,
			[cli, ...args],
			{ env: { PATH: process.env.PATH } },
			(error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
		)
		child.stdin.on('error', () => {})
		child.stdin.end(input)
	})
let chain
let request
before(async () => {
	chain = await startChain()
	const token = await chain.token()
	await chain.mint(token, chain.me, 1_250_000_000n)
	request = JSON.stringify(tx(chain.me, token, encode(SELECTOR.approve, chain.app, MAX_UINT256)))
})
after(() => chain?.stop())

test('explains a piped request', async () => {
	const { code, stdout, stderr } = await run(['--rpc', chain.url], request)
	assert.equal(stderr, '')
	assert.equal(code, 0)
	for (const line of ['took 1,250 COIN', 'You receive 1,250 COIN', 'If you switch it off first', 'Nothing was sent'])
		assert.ok(stdout.includes(line), line)
})

test('--limit explains and prints the smaller request', async () => {
	const { code, stdout } = await run(['--rpc', chain.url, '--limit', '25'], request)
	assert.equal(code, 0)
	assert.match(stdout, /up to 25 COIN in total/)
	const smaller = stdout.trim().split('\n').at(-1)
	assert.ok(JSON.parse(smaller).params[0].data.endsWith((25_000_000).toString(16).padStart(64, '0')))
	assert.equal((await run(['--rpc', chain.url, '--limit', 'lots'], request)).code, 2)
})

test('explains the bare data a wallet shows', async () => {
	const [{ from, to, data }] = JSON.parse(request).params
	const { code, stdout } = await run(['--rpc', chain.url, '--to', to, '--account', from, '--limit', '25'], data)
	assert.equal(code, 0)
	assert.match(stdout, /up to 25 COIN in total/)
	const alone = await run(['--rpc', chain.url], data)
	assert.equal(alone.code, 2)
	assert.match(alone.stderr, /only the data. Add the contract/)
})

test('--json is valid JSON', async () => {
	const { stdout } = await run(['--rpc', chain.url, '--json'], request)
	assert.equal(JSON.parse(stdout).grants[0].steps[0].taken, '1250000000')
})

test('exit codes separate bad input, a dead node and a request we cannot explain', async () => {
	assert.equal((await run([], 'hello')).code, 2)
	assert.equal((await run(['missing.json'])).code, 2)
	assert.equal((await run(['--nope'])).code, 2)
	const dead = await run(['--rpc', 'http://127.0.0.1:9'], request)
	assert.equal(dead.code, 1)
	assert.match(dead.stderr, /Nothing was explained/)
	const blind = await run(['--rpc', chain.url], JSON.stringify({ method: 'eth_sign', params: [chain.me, '0x00'] }))
	assert.equal(blind.code, 3)
	assert.match(blind.stdout, /a code nobody can read/)
	const lasting = { method: 'wallet_grantPermissions', params: [{ permissions: [] }] }
	const session = await run([], JSON.stringify(lasting))
	assert.equal(session.stderr, '', 'nothing was sent, so no node saw it')
	assert.equal(session.code, 3)
	assert.match(session.stdout, /a lasting permission that we do not read/)
	assert.equal((await run(['x.json', '--limit'])).code, 2)
	const only = await chain.deploy('PermitOnly')
	const message = { owner: chain.me, spender: chain.app, value: '1', nonce: '0', deadline: '99999999999' }
	const unrun = await run(['--rpc', chain.url], JSON.stringify(permitData(only, 'COIN', message)))
	assert.equal(unrun.code, 3)
	assert.match(unrun.stdout, /could not run it, so treat it\s+as real/)
	const { params } = JSON.parse(request)
	const refused = { ...params[0], data: encode(SELECTOR.transfer, chain.app, MAX_UINT256) }
	assert.equal((await run(['--rpc', chain.url], JSON.stringify(refused))).code, 4)
})

test('a request that names no chain says which chain was used', async () => {
	const { chainId, ...open } = JSON.parse(request).params[0]
	assert.ok(chainId)
	const { code, stdout } = await run(['--rpc', chain.url], JSON.stringify(open))
	assert.equal(code, 0)
	assert.match(stdout, /names no chain. We used chain 31337/)
	const other = await run(['--rpc', chain.url, '--chain', '1'], JSON.stringify(open))
	assert.match(other.stderr, /for chain 1, but the node is on chain 31337/)
})

test('a node on another chain is refused', async () => {
	const wrong = request.replace('0x7a69', '0x1')
	const { code, stderr } = await run(['--rpc', chain.url], wrong)
	assert.equal(code, 1)
	assert.match(stderr, /for chain 1, but the node is on chain 31337/)
})
