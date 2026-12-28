#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs, styleText } from 'node:util'
import { examples } from './examples.js'
import { http, BY_HAND, NodeError, RequestError, explain, parseAmount, publicNode, withLimit } from './index.js'

const HELP = `See what a token permission allows before you sign it.

  beforeyousign <request.json>      explain a request from a file
  beforeyousign < request.json      or from standard input
  beforeyousign --example unlimited try one: ${Object.keys(examples(0)).join(', ')}

  --rpc <url>       Ethereum node to run on. It must support eth_simulateV1
  --account <0x…>   who will sign, when the request does not say
  --to <0x…>        the contract, when you only have the data your wallet shows
  --chain <id>      which chain, when the request does not say (default 1)
  --limit <amount>  explain the same request with a smaller limit, such as 100
  --json            print the full report
  --help            show this text

A request is what your wallet receives: eth_sendTransaction, wallet_sendCalls,
eth_signTypedData_v4, a plain transaction or plain typed data.

Exit codes: 0 explained, 1 could not run, 2 bad input, 3 not understood,
4 the contract would refuse it now.`

const wrap = (text, indent = '') => {
	const width = Math.min(process.stdout.columns ?? 88, 88) - indent.length
	const lines = ['']
	for (const word of text.split(' ')) {
		if (lines.at(-1) && lines.at(-1).length + word.length + 1 > width) lines.push('')
		lines[lines.length - 1] += (lines.at(-1) ? ' ' : '') + word
	}
	return lines.map((line) => indent + line).join('\n')
}
const paint = (style, text) => styleText(style, text, { stream: process.stdout })

export function print(report) {
	const out = ['', paint('bold', wrap(report.headline)), '']
	for (const move of report.moves) out.push(wrap(move.text), '')
	report.grants.forEach((grant, index) => {
		if (!report.headline.startsWith(grant.meaning) || report.grants.length > 1)
			out.push(paint('bold', wrap(grant.meaning)), '')
		if (grant.steps.length) out.push(paint('dim', 'We ran it. Nothing was sent.'), '')
		for (const step of grant.steps) {
			out.push(
				`  ${paint(step.ok ? 'red' : 'green', step.ok ? '●' : '○')} ${step.title}`,
				wrap(step.result, '    '),
				'',
			)
		}
		for (const note of grant.notes) out.push(wrap(note), '')
		out.push(paint('dim', `Token    ${grant.asset.address}`), paint('dim', `Allowed  ${grant.spender}`), '')
		if (grant.offText && grant.after > 0n) {
			out.push(paint('bold', 'To switch it off'), wrap(grant.offText))
			if (grant.off.length) out.push('', wrap(BY_HAND))
			grant.offByHand.forEach(({ to, text }, index) =>
				out.push('', `  contract  ${to}`, `  call      ${text}`, `  data      ${grant.off[index].params[0].data}`),
			)
			out.push('')
		}
	})
	if (report.limits.length)
		out.push(paint('bold', 'What this does not tell you'), ...report.limits.map((line) => wrap(line, '  ')), '')
	return out.join('\n')
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			rpc: { type: 'string' },
			account: { type: 'string' },
			to: { type: 'string' },
			chain: { type: 'string' },
			limit: { type: 'string' },
			example: { type: 'string' },
			json: { type: 'boolean' },
			help: { type: 'boolean', short: 'h' },
		},
	})
	if (values.help || (!positionals.length && !values.example && process.stdin.isTTY)) return console.log(HELP)
	if (positionals.length > 1) throw new RequestError('Give one request at a time')
	let input
	if (values.example) {
		input = examples()[values.example]?.request
		if (!input)
			throw new RequestError(`No example called ${values.example}. Try: ${Object.keys(examples(0)).join(', ')}`)
	} else input = readFileSync(positionals[0] ?? 0, 'utf8')

	const options = { account: values.account, chainId: values.chain, to: values.to }
	const { readRequest } = await import('./request.js')
	const request = readRequest(input, options)
	input = request.raw
	const chainId = request.chainId ?? 1
	const url = values.rpc ?? process.env.ETH_RPC_URL ?? publicNode(chainId)
	if (!url) throw new RequestError(`Add --rpc with a node for chain ${chainId}`)
	const node = http(url)
	let told = Boolean(values.rpc || process.env.ETH_RPC_URL)
	const provider = {
		request(args) {
			if (!told)
				console.error(`Using ${new URL(url).host}, a public node. It sees this request. Use --rpc for your own.`)
			told = true
			return node.request(args)
		},
	}
	const settings = { provider, account: request.account ?? undefined, chainId: values.chain }
	let report = await explain(input, settings)
	if (values.limit !== undefined) {
		const [grant] = report.grants
		if (!grant?.canLimit) throw new RequestError('This request’s amount cannot be changed')
		const limit = parseAmount(values.limit, grant.asset.decimals)
		if (limit === null)
			throw new RequestError(`--limit needs an amount such as 100, with at most ${grant.asset.decimals ?? 0} decimals`)
		const smaller = withLimit(input, limit, options)
		report = { ...(await explain(smaller, settings)), changedRequest: smaller }
	}
	if (values.json)
		console.log(JSON.stringify(report, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2))
	else {
		console.log(print(report))
		if (report.changedRequest)
			console.log(`${paint('bold', 'The changed request')}\n${JSON.stringify(report.changedRequest)}\n`)
	}
	// A signature we cannot run is not one the contract would refuse.
	const unknown = report.status === 'would-fail' && report.kind === 'signature'
	if (unknown || ['not-understood', 'not-recognized'].includes(report.status)) process.exitCode = 3
	else if (['would-fail', 'unusable'].includes(report.status)) process.exitCode = 4
}

if (import.meta.main ?? process.argv[1]?.endsWith('cli.js')) {
	main().catch((error) => {
		const input =
			error instanceof RequestError || String(error?.code).startsWith('ERR_PARSE_ARGS') || error?.code === 'ENOENT'
		console.error(input || error instanceof NodeError ? error.message : error)
		if (error instanceof NodeError)
			console.error('Nothing was explained. Try again, or use --rpc with a node that supports eth_simulateV1.')
		process.exitCode = input ? 2 : 1
	})
}
