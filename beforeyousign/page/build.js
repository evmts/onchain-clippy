// Writes one self-contained page: no server, no bundler, no request until you run something.
import { readFileSync, writeFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const files = ['abi', 'request', 'decode', 'words', 'replay', 'explain', 'node', 'index', 'examples']
const link = (source) => source.replace(/(from\s+')(?:\.\.\/src|\.)\/(\w+)\.js'/g, "$1bys/$2'")
const imports = Object.fromEntries(
	files.map((name) => [
		`bys/${name}`,
		`data:text/javascript;base64,${Buffer.from(link(read(`../src/${name}.js`))).toString('base64')}`,
	]),
)
const safe = (text) => text.replaceAll('<', '\\u003c')
const page = read('index.html')
	.replace('<!-- style -->', () => `<style>\n${read('style.css')}</style>`)
	.replace(
		'<!-- script -->',
		() => `<script type="application/json" id="recorded">${safe(JSON.stringify(JSON.parse(read('recorded.json'))))}</script>
<script type="importmap">${JSON.stringify({ imports })}</script>
<script type="module">\n${link(read('app.js')).replaceAll('</script', '<\\/script')}</script>`,
	)
writeFileSync(new URL('../beforeyousign.html', import.meta.url), page)
console.log(`beforeyousign.html ${(page.length / 1024).toFixed(0)} KB`)
