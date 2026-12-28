// Records the example results shown when the page opens. Needs a mainnet node: node page/record.js [url]
import { writeFileSync } from 'node:fs'
import { examples } from '../src/examples.js'
import { http, explain, publicNode } from '../src/index.js'

const provider = http(process.argv[2] ?? publicNode(1))
const entries = await Promise.all(
	Object.entries(examples()).map(async ([name, { request }]) => [
		name,
		{ request, report: await explain(request, { provider }) },
	]),
)
const text = JSON.stringify(
	Object.fromEntries(entries),
	(_, value) => (typeof value === 'bigint' ? `n:${value}` : value),
	'\t',
)
writeFileSync(new URL('recorded.json', import.meta.url), `${text}\n`)
for (const [name, { report }] of entries) console.log(name, report.status, report.headline)
