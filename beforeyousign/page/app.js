import { examples } from '../src/examples.js'
import { http, BY_HAND, NodeError, RequestError, explain, parseAmount, publicNode, withLimit } from '../src/index.js'
import { readRequest } from '../src/request.js'

const $ = (id) => document.getElementById(id)
/** Builds elements from text only. Token names and revert reasons come from contracts, so they never become markup. */
function el(tag, props = {}, ...children) {
	const node = document.createElement(tag)
	for (const [key, value] of Object.entries(props)) {
		if (key === 'on') for (const [name, handler] of Object.entries(value)) node.addEventListener(name, handler)
		else if (value !== null && value !== undefined && value !== false)
			node.setAttribute(key, value === true ? '' : value)
	}
	node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false))
	return node
}
const revive = (value) =>
	JSON.parse(value, (_, item) => (typeof item === 'string' && /^n:\d+$/.test(item) ? BigInt(item.slice(2)) : item))
const recorded = revive(document.getElementById('recorded')?.textContent || '{}')
const samples = examples()
let turn = 0
let current = null

function where() {
	const custom = $('node').value.trim()
	let host = 'a public node'
	if (custom) host = URL.canParse(custom) ? new URL(custom).host : 'the node below'
	$('where').textContent = `Runs on ${host}`
}

function invalidate() {
	turn++
	$('go').disabled = false
	$('result').removeAttribute('aria-busy')
	$('status').textContent = ''
	$('problem').textContent = ''
	$('request').removeAttribute('aria-invalid')
}

// Replacing the result removes the button or field that started the run.
function losingFocus() {
	return $('result').contains(document.activeElement) || document.activeElement === document.body
}

async function run(pasted, { limit = null, original = null } = {}) {
	const mine = ++turn
	$('problem').textContent = ''
	$('request').removeAttribute('aria-invalid')
	const options = { account: $('account').value.trim() || undefined, to: $('to').value.trim() || undefined }
	$('go').disabled = true
	$('result').setAttribute('aria-busy', 'true')
	$('status').textContent = 'Running'
	try {
		const request = readRequest(pasted, options)
		const input = request.raw
		const chainId = request.chainId ?? 1
		const url = $('node').value.trim() || publicNode(chainId)
		if (!url) throw new RequestError(`Add a node for chain ${chainId} below`)
		if (!/^https?:\/\//.test(url)) throw new RequestError('The node address must start with https:// or http://')
		// Pass only a chain the request names. Otherwise the report must say which chain we assumed.
		const report = await explain(input, {
			provider: http(url),
			account: request.account ?? undefined,
			chainId: request.chainId ?? undefined,
		})
		if (mine !== turn) return
		show(report, { original: original ?? input, input, limit, live: true })
	} catch (error) {
		if (mine !== turn) return
		const lost = losingFocus()
		$('result').replaceChildren()
		const known = error instanceof RequestError || error instanceof NodeError
		$('problem').textContent =
			`${known ? error.message : 'Something went wrong on this page'}.${error instanceof NodeError ? ' Nothing was explained. Try again or use another node below.' : ''}`
		if (!known) console.error(error)
		const missing = /account that will sign|different account/.test(error.message)
		const contract = /contract it is sent to/.test(error.message)
		if (missing || contract || error instanceof NodeError || /node/.test(error.message)) $('settings').open = true
		if (missing) $('account').focus()
		else if (contract) $('to').focus()
		else {
			if (error instanceof RequestError) $('request').setAttribute('aria-invalid', 'true')
			if (lost) $('problem').focus()
		}
		$('status').textContent = ''
	} finally {
		if (mine === turn) {
			$('go').disabled = false
			$('result').removeAttribute('aria-busy')
		}
	}
}

function show(report, view) {
	current = { report, ...view }
	const many = report.grants.length > 1
	const parts = [
		el(
			'p',
			{ class: 'source' },
			view.live
				? report.block
					? `Ran after block ${report.block.number}. Nothing was sent.`
					: 'Read only. Nothing was sent.'
				: `This is an example, not your account. Recorded at block ${report.block.number}. `,
			view.live ? null : el('button', { type: 'button', on: { click: () => run($('request').value) } }, 'Run it now'),
		),
		el('h2', { id: 'headline', tabindex: -1 }, report.headline),
		report.moves.length
			? el(
					'ul',
					{ class: 'moves' },
					report.moves.map((move) => el('li', { class: move.gain ? 'gain' : null }, move.text)),
				)
			: null,
		...report.grants.map((grant) => permission(grant, report, view, many)),
		report.limits.length
			? action(
					'What this does not tell you',
					el(
						'ul',
						{},
						report.limits.map((line) => el('li', {}, line)),
					),
				)
			: null,
	]
	const lost = view.live && losingFocus()
	$('result').replaceChildren(...parts.filter(Boolean))
	if (lost) $('headline').focus()
	$('status').textContent = lost ? '' : report.headline
}

const action = (title, ...body) => el('div', { class: 'action' }, el('h4', {}, title), el('div', {}, body))

function permission(grant, report, view, many) {
	return el(
		'article',
		{ class: 'permission' },
		many || !report.headline.startsWith(grant.meaning) ? el('h3', {}, grant.meaning) : null,
		grant.steps.length ? replay(grant) : null,
		grant.notes.length
			? el(
					'div',
					{ class: 'notes' },
					grant.notes.map((note) => el('p', {}, note)),
				)
			: null,
		grant.canLimit && report.status === 'explained' ? less(grant, report, view) : null,
		grant.offText ? off(grant) : null,
		action(
			'Addresses',
			el(
				'dl',
				{},
				el('dt', {}, 'Token'),
				el('dd', {}, grant.asset.address),
				el('dt', {}, 'Allowed'),
				el('dd', {}, grant.spender),
			),
		),
	)
}

function replay(grant) {
	const nft = grant.standard === 'item' || grant.standard === 'collection'
	const columns = grant.steps.map((step) => {
		const start = nft ? 1n : step.had
		const share = step.ok && start > 0n ? Number((step.taken * 1000n) / start) / 10 : 0
		return el(
			'li',
			{ 'data-taken': String(step.ok) },
			el(
				'div',
				{ class: 'bar', 'aria-hidden': 'true', style: `--taken:${step.ok ? Math.max(share, 3) : 0}%` },
				el('i'),
			),
			el('div', {}, el('p', { class: 'when' }, step.title), el('p', { class: 'what' }, step.result)),
		)
	})
	return el(
		'div',
		{},
		el('ol', { class: 'replay', 'aria-label': 'What happened when we ran it' }, columns),
		el('p', { class: 'key', 'aria-hidden': 'true' }, el('span', {}, 'Still yours'), el('span', {}, 'Taken')),
	)
}

function less(grant, report, view) {
	const { decimals, symbol } = grant.asset
	const signed = report.kind === 'signature'
	const input = el('input', {
		id: 'limit',
		inputmode: 'decimal',
		autocomplete: 'off',
		value: view.limit ?? '',
		placeholder: '100',
		'aria-label': `Limit in ${symbol ?? 'tokens'}`,
		'aria-describedby': 'limit-problem',
	})
	const problem = el('p', { id: 'limit-problem', class: 'problem', role: 'alert' })
	input.addEventListener('input', () => {
		// Keep this draft in place if a previous run finishes while the user is typing.
		invalidate()
		input.removeAttribute('aria-invalid')
		problem.textContent = ''
	})
	const submit = (event) => {
		event.preventDefault()
		const value = parseAmount(input.value, decimals)
		if (value === null) {
			problem.textContent = `Enter an amount such as 100${decimals ? `, with at most ${decimals} decimals` : ''}.`
			input.setAttribute('aria-invalid', 'true')
			return input.focus()
		}
		let smaller
		try {
			smaller = withLimit(view.input, value, { account: report.account })
		} catch (error) {
			problem.textContent = `${error.message}.`
			return input.focus()
		}
		run(smaller, {
			limit: input.value.trim(),
			original: view.original,
		})
	}
	const edited = view.limit !== null
	return action(
		'Ask for less',
		el(
			'p',
			{},
			edited
				? signed
					? 'This is the changed request. The app has to ask you for it. A signature cannot be edited in your wallet.'
					: 'This is the changed request. Many wallets let you type this number as the spending cap.'
				: 'Set the most it may take, then run it again.',
		),
		el(
			'form',
			{ class: 'row', on: { submit } },
			input,
			el('span', { class: 'unit' }, symbol ?? 'units'),
			el('button', {}, 'Run with this limit'),
			edited ? copy('Copy changed request', JSON.stringify(view.input, null, 2)) : null,
			edited ? el('button', { type: 'button', on: { click: () => run(view.original) } }, 'Undo') : null,
		),
		problem,
	)
}

function off(grant) {
	const label = (index) => (grant.off.length > 1 ? `Copy off request ${index + 1}` : 'Copy off request')
	return action(
		'Switch it off',
		el('p', {}, grant.offText),
		grant.off.length ? el('p', {}, BY_HAND) : null,
		...grant.offByHand.map(({ to, text }) =>
			el('p', { class: 'call' }, el('code', {}, text), ' on ', el('code', {}, to)),
		),
		grant.off.length
			? el(
					'div',
					{ class: 'row' },
					grant.off.map((request, index) => copy(label(index), JSON.stringify(request, null, 2))),
				)
			: null,
	)
}

function copy(label, value) {
	const button = el('button', { type: 'button' }, label)
	button.addEventListener('click', async () => {
		try {
			await navigator.clipboard.writeText(value)
			button.textContent = 'Copied'
			$('status').textContent = 'Copied'
			setTimeout(() => {
				button.textContent = label
			}, 1600)
		} catch {
			const text = el('textarea', { readonly: true, rows: 5, 'aria-label': label }, value)
			button.replaceWith(text)
			text.focus()
			text.select()
			$('status').textContent = 'Your browser blocked copying. The request is selected.'
		}
	})
	return button
}

const buttons = Object.entries(samples).map(([name, { title, request }]) =>
	el('button', { type: 'button', 'aria-pressed': 'false', on: { click: () => choose(name, request) } }, title),
)
function mark(active) {
	buttons.forEach((button, index) =>
		button.setAttribute('aria-pressed', String(Object.keys(samples)[index] === active)),
	)
}
function choose(name, request) {
	invalidate()
	$('request').value = JSON.stringify(request, null, 1)
	mark(name)
	if (recorded[name] && !$('node').value.trim()) {
		// The recording has its own deadlines, so show the request it was made from.
		$('request').value = JSON.stringify(recorded[name].request, null, 1)
		show(recorded[name].report, {
			original: recorded[name].request,
			input: recorded[name].request,
			limit: null,
			live: false,
		})
	} else run(request)
}

$('examples').append(...buttons)
$('form').addEventListener('submit', (event) => {
	event.preventDefault()
	run($('request').value)
})
$('request').addEventListener('input', () => mark(null))
// A result must never sit beside a request it does not describe.
$('form').addEventListener('input', () => {
	invalidate()
	$('result').replaceChildren(el('p', { class: 'source' }, 'You changed the request. Run it to see what it allows.'))
})
$('request').addEventListener('keydown', (event) => {
	if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
		event.preventDefault()
		run($('request').value)
	}
})
$('node').addEventListener('input', where)
where()
// Link to an example with its name, such as beforeyousign.html#permit
const linked = Object.hasOwn(samples, location.hash.slice(1)) ? location.hash.slice(1) : 'unlimited'
choose(linked, samples[linked].request)
