// Rebuilds contracts.json from contracts.sol. Run `npm i --no-save solc@0.8.30` first.
import { readFileSync, writeFileSync } from 'node:fs'
import solc from 'solc'
const file = (name) => new URL(name, import.meta.url)
const output = JSON.parse(
	solc.compile(
		JSON.stringify({
			language: 'Solidity',
			sources: { a: { content: readFileSync(file('contracts.sol'), 'utf8') } },
			settings: { optimizer: { enabled: true, runs: 1 }, metadata: { bytecodeHash: 'none' }, outputSelection: { '*': { '*': ['evm.bytecode.object'] } } },
		}),
	),
)
const errors = (output.errors ?? []).filter((item) => item.severity === 'error')
if (errors.length) throw new Error(errors.map((item) => item.formattedMessage).join('\n'))
const built = Object.fromEntries(Object.entries(output.contracts.a).map(([name, item]) => [name, `0x${item.evm.bytecode.object}`]))
const text = `${JSON.stringify({ ...built, Permit2: JSON.parse(readFileSync(file('permit2.json'), 'utf8')).code }, null, '\t')}\n`
if (process.argv[2] === '--check') {
	if (readFileSync(file('contracts.json'), 'utf8') !== text) throw new Error('contracts.json is stale')
} else writeFileSync(file('contracts.json'), text)
