// All the sentences. Rules: name the actor and the token, say what happened in the replay, never say "safe".

export const short = (address) => `${address.slice(0, 6)}…${address.slice(-4)}`

/** Rounds down, so a number on screen is never more than the real one. */
export function amount(value, decimals, places = 6) {
	if (decimals === null || decimals > 30) return `${group(value)} units`
	const base = 10n ** BigInt(decimals)
	const whole = value / base
	const keep = whole >= 1000n ? 2 : places
	const fraction = (value % base).toString().padStart(decimals, '0').slice(0, keep).replace(/0+$/, '')
	if (value && !whole && !fraction) return `less than 0.${'0'.repeat(Math.min(places, decimals) - 1)}1`
	return `${group(whole)}${fraction ? `.${fraction}` : ''}`
}
const group = (value) => value.toString().replace(/\B(?=(\d{3})+$)/g, ',')

/** Reads "12.5" or "1,000" as base units. Returns null for anything else: "0,5" is a half to many people, not five. */
export function parseAmount(value, decimals) {
	const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d*))?$/.exec(String(value).trim())
	if (!match) return null
	const whole = match[1].replaceAll(',', '')
	const fraction = match[2] ?? ''
	const places = decimals ?? 0
	if (fraction.length > places) return null
	return BigInt(whole + fraction.padEnd(places, '0'))
}

export function date(seconds) {
	const time = Number(seconds) * 1000
	if (!Number.isSafeInteger(time) || time > 8.64e15) return 'the distant future'
	return `${new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`
}

/** The token picks its own name. Quote any name that could pass for part of our sentence or for another token. */
const label = (asset) =>
	asset.symbol === null
		? `token ${short(asset.address)}`
		: /^[\w.$₮+-]{1,16}$/.test(asset.symbol)
			? asset.symbol
			: `“${asset.symbol.replace(/[“”"]/g, '')}”`
const token = ({ asset }) => label(asset)
const coins = (grant, value) => `${amount(value, grant.asset.decimals)} ${token(grant)}`
const list = (items) =>
	items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

export const BY_HAND =
	'Your wallet may have its own button for this. If not, find the contract on a block explorer, open its “Write” tab, connect the same account and call:'

const KIND = {
	account:
		'looks like an ordinary wallet, not a contract. Whoever holds its key decides. Apps normally ask for permission from a contract.',
	delegated: 'is someone’s wallet running delegated code. Whoever holds its key decides.',
	contract: 'is a contract.',
	upgradeable: 'is a contract whose code can be replaced. What it does today may not be what it does later.',
	permit2: 'is Permit2, a contract many apps share.',
}

const isAll = ({ asset }, value) => value >= (1n << 160n) - 1n || (asset.supply > 0n && value >= asset.supply)

function meaning(grant, report) {
	const name = short(grant.spender)
	const signed = report.kind === 'signature'
	const most = grant.unlimited ? `all your ${token(grant)}` : `up to ${coins(grant, grant.after)}`
	// Permit2 reads an end time of zero as "this block": useless later, but enough to withdraw in the same transaction.
	const until =
		grant.expiration === 0n
			? ' in the moment the signature is used'
			: grant.expires !== null
				? ` until ${date(grant.expires)}`
				: ''
	if (report.status === 'unusable' || report.status === 'would-fail') {
		const asked = grant.amount ?? grant.asked
		if (grant.by)
			return `It asks to ${grant.by > 0n ? 'raise' : 'lower'} the amount of ${token(grant)} ${name} can take by ${coins(grant, grant.by > 0n ? grant.by : -grant.by)}.`
		if (asked === 0n) return `It asks to switch off ${name}’s permission to take your ${token(grant)}.`
		if (grant.standard === 'item') return `It asks to let ${name} take your ${token(grant)} NFT #${grant.tokenId}.`
		if (grant.standard === 'collection') return `It asks to let ${name} take every ${token(grant)} NFT you own.`
		return `It asks to let ${name} take ${asked === undefined || isAll(grant, asked) ? `all your ${token(grant)}` : `up to ${coins(grant, asked)}`}.`
	}
	if (grant.unread) return `We could not read what ${name} would be allowed to take from ${token(grant)}.`
	if (grant.change === 'removed') return `This switches off ${name}’s permission to take your ${token(grant)}.`
	if (grant.change === 'none') return `${name} gets no permission to take your ${token(grant)}.`
	if (grant.gateway) return `One more signature will be enough for any app to take ${most}.`
	if (grant.standard === 'collection')
		return `${name} can take every ${token(grant)} NFT you own, now and any you get later.`
	if (grant.standard === 'item') return `${name} can take your ${token(grant)} NFT #${grant.tokenId}.`
	if (grant.standard === 'once') {
		return grant.via
			? `${name} can take ${most}, once${grant.closed ? ', as soon as you approve Permit2 for it' : ''}.`
			: `This sends ${coins(grant, grant.after)} to ${name}.`
	}
	if (grant.closed) {
		return `${name} can take ${most}${until} as soon as you approve Permit2 for it.`
	}
	if (grant.unlimited && grant.expiration === 0n) return `${name} can take all your ${token(grant)}${until}.`
	if (grant.unlimited) return `${name} can take all your ${token(grant)}, now and whenever more arrives${until}.`
	const lead = grant.change === 'same' && !signed ? 'This changes nothing: ' : ''
	return `${lead}${name} can take up to ${coins(grant, grant.after)} in total${until || ', with no end date'}.`
}

function stepText(step, grant, report) {
	const name = short(grant.spender)
	const took =
		grant.standard === 'item' || grant.standard === 'collection'
			? `${token(grant)} #${step.tokenId}`
			: coins(grant, step.taken)
	const refused = step.accepted
		? 'The contract accepted it, but your balance did not change.'
		: step.reason
			? `Refused. The contract said “${step.reason}”.`
			: 'Refused.'
	if (grant.gateway) {
		if (step.id === 'now')
			return [
				'An app you never approved tries',
				step.ok ? `It took ${took}.` : 'Refused. It needs your signature first.',
			]
		if (step.id === 'signed')
			return ['You sign one Permit2 message for it', step.ok ? `It took ${took}. You sent no transaction.` : refused]
		return ['You switch Permit2 off, then sign the same message', step.ok ? `It still took ${took}.` : 'Refused.']
	}
	if (step.id === 'woken')
		return ['Later you approve Permit2, for this or any other app', step.ok ? `${name} took ${took}.` : refused]
	if (step.id === 'now' && grant.closed && !step.ok)
		return ['Right after you sign', `Refused. Permit2 cannot move your ${token(grant)} yet.`]
	if (step.id === 'now') {
		return [
			'Right after you sign',
			step.ok ? `${grant.standard === 'once' && !grant.via ? 'It moved' : `${name} took`} ${took}.` : refused,
		]
	}
	if (step.id === 'later') {
		const when = `${date(step.at)
			.split(' at ')[0]
			.replace(/,? \d\d:\d\d UTC$/, '')}`
		const event =
			step.payment !== undefined ? `You receive ${coins(grant, step.payment)}` : `You get #${step.tokenId} back`
		const spent = grant.steps.some((item) => item.id === 'now' && item.taken >= grant.after)
		return [
			`${when}. ${event}`,
			step.ok ? `${name} took ${took}.` : `${refused}${spent ? ' The permission was used up.' : ''}`,
		]
	}
	if (step.id === 'ended')
		return ['One second after it ends', step.ok ? `${name} still took ${took}.` : 'Refused. The permission had ended.']
	if (step.id === 'late')
		return [
			'You switch it off before the signature is used',
			step.ok ? `They used it anyway. ${name} took ${took}.` : 'Refused. Nothing was taken.',
		]
	if (!step.switched) return ['You try to switch it off', 'The contract refused to switch it off.']
	const title = ['eip2612', 'dai'].includes(report.signature?.type)
		? 'You switch it off after it is used'
		: 'If you switch it off first'
	return [title, step.ok ? `${name} still took ${took}.` : 'Refused. Nothing was taken.']
}

function grantNotes(grant, report) {
	const notes = []
	const active = grant.after > 0n && report.status === 'explained'
	if (grant.unread)
		notes.push(
			'This address did not answer like a token on this chain. Check that the token and the chain are right. Do not treat this as harmless.',
		)
	if (grant.after > 0n) notes.push(`${short(grant.spender)} ${KIND[grant.spenderKind]}`)
	if (active && grant.change === 'raised' && !grant.gateway)
		notes.push(
			`It could already take ${isAll(grant, grant.before) ? 'all of it' : coins(grant, grant.before)}. This raises the limit.`,
		)
	if (!active && grant.before > 0n && report.status !== 'explained') {
		const held = isAll(grant, grant.before) ? `all your ${token(grant)}` : coins(grant, grant.before)
		notes.push(
			`It can already take ${['item', 'collection'].includes(grant.standard) ? `your ${token(grant)} NFTs` : held}. That earlier permission still works.`,
		)
	}
	if (
		report.status === 'would-fail' &&
		grant.standard === 'erc20' &&
		grant.before > 0n &&
		grant.asked > 0n &&
		!grant.by
	)
		notes.push('Some tokens, such as USDT, refuse a new limit until the old one is set to zero.')
	if (active && grant.change === 'extended')
		notes.push(`It already had this limit until ${date(grant.beforeExpires)}. This makes it last longer.`)
	if (active && grant.change === 'same') notes.push('It already has this permission.')
	if (active && !grant.steps.length) {
		if (grant.standard === 'once' && !grant.asset.after)
			notes.push(
				`You hold no ${token(grant)} now, so it would fail today. The signature keeps working until its deadline.`,
			)
		else if (grant.skipped) notes.push('We ran the first four permissions only. This one was read, not run.')
		else if (!grant.asset.readable)
			notes.push('This token does not say how much you hold, so we could not run a withdrawal. You may hold some.')
		else if (grant.asset.after === 0n)
			notes.push(
				`You hold no ${token(grant)} now, so we could not run a withdrawal. The permission still covers any that arrives later.`,
			)
		else notes.push('This collection does not list which NFTs you hold, so we could not run a withdrawal.')
	}
	const gone = grant.steps.find((step) => step.id === 'now')
	if (active && grant.closed) {
		notes.push(
			`You have not approved Permit2 for ${token(grant)}, so nothing can be taken yet. If you approve it later for any app, this permission starts working too.`,
		)
	} else if (gone && !gone.ok && !grant.gateway)
		notes.push('The withdrawal failed today. The permission stays, so it may work once the contract allows it.')
	if (active && grant.standard === 'collection')
		notes.push('You cannot set a smaller limit. This kind of permission always covers the whole collection.')
	const lasting = active && ['erc20', 'permit2'].includes(grant.standard) && !grant.gateway && !grant.closed
	const time = grant.expires === null || grant.expires > report.block.time + 120n
	if (lasting && time && grant.steps.length && !grant.steps.some((step) => step.id === 'later'))
		notes.push(
			'We could not run a later payment in this token. The permission still covers tokens that arrive later, up to its limit.',
		)
	if (grant.standard === 'once' && active)
		notes.push('The signature works one time. A second use is refused by the contract’s rules.')
	return notes
}

/** The part people miss: switching off a permission does not cancel a signature nobody has submitted yet. */
function offText(grant, report) {
	const type = report.signature?.type
	const deadline = report.signature?.deadline
	const wait = deadline ? `until ${date(deadline)}` : 'with no deadline'
	if (type === 'eip2612' || type === 'dai') {
		return `Your signature can be submitted ${wait}. Setting the limit to zero does not cancel an unused signature. Send this after it is used. Only another permit for this token, signed and submitted by you, cancels it sooner.`
	}
	if (type === 'permit2')
		return 'Send both. The first cancels the signature if nobody has used it yet. The second clears the limit if they have.'
	if (type === 'permit2-once') return `The signature can be used ${wait}. Send this first to cancel it.`
	if (type === 'eip3009')
		return `The signature can be used ${wait}. Cancelling needs another signature, “cancelAuthorization”, which we cannot build here. It also fails while you hold less than that amount.`
	return 'You can end the permission at any time.'
}

const UNUSABLE = {
	expired: 'This signature’s deadline has passed. The contract would refuse it now.',
	used: 'The contract would refuse this signature. Its number has been used or cancelled.',
	later: 'This signature cannot be used yet. It starts working after another one from you is used.',
	early: 'This signature is not valid yet. It starts working later.',
}

const LASTING =
	'This asks for a lasting permission that we do not read. It may let the app take tokens later without asking you.'
const UNREAD = {
	eth_sign: 'This asks you to sign a code nobody can read. It could be anything, including a transfer.',
	wallet_requestExecutionPermissions: LASTING,
	wallet_grantPermissions: LASTING,
}

export function describe(report) {
	const { status, kind } = report
	const limits = []
	let headline
	const grants = report.grants.map((grant) => ({
		...grant,
		meaning: meaning(grant, report),
		notes: grantNotes(grant, report),
		steps: grant.steps.map((step) => {
			const [title, result] = stepText(step, grant, report)
			return { ...step, title, result }
		}),
		offText: grant.after > 0n && status === 'explained' ? offText(grant, report) : null,
	}))
	const moves = report.moves.map((asset) => {
		const gain = asset.after > asset.before
		const change = gain ? asset.after - asset.before : asset.before - asset.after
		return {
			...asset,
			gain,
			text: `${gain ? 'You receive' : 'You send'} ${amount(change, asset.decimals)} ${label(asset)}`,
		}
	})
	for (const { asset, id, change } of report.items ?? []) {
		moves.push({
			...asset,
			gain: change > 0,
			text: `${change > 0 ? 'You receive' : 'You send'} ${label(asset)} NFT${id === null ? 's' : ` #${id}`}`,
		})
	}
	if (report.value)
		moves.unshift({
			symbol: 'native',
			gain: false,
			text: `You send ${amount(report.value, 18)} of the network’s own coin`,
		})

	if (status === 'not-understood') {
		headline =
			kind === 'message'
				? (UNREAD[report.subject] ??
					'This signs a message we do not read. Some sites accept a signed message as an order or a login.')
				: `We can’t explain this signature. It is called “${report.subject.replace(/[^\w ]/g, '')}” and may still move your tokens.`
		limits.push('We ran nothing. No explanation is not a sign that this is fine.')
	} else if (status === 'not-recognized') {
		headline = 'We do not recognize this request. We ran it and saw no token permission, but it could hide one.'
	} else if (status === 'would-fail' && kind === 'signature') {
		headline = `${grants[0].meaning} We could not run it, so treat it as real.`
	} else if (status === 'would-fail') {
		headline = `This would fail right now${report.failure.reason ? `. The contract said “${report.failure.reason}”` : ''}.`
		limits.push('A request can fail today and work later. Do not sign it just to see what happens.')
	} else if (status === 'unusable') {
		headline = UNUSABLE[report.signature.usable]
		if (['later', 'early'].includes(report.signature.usable))
			limits.push('Someone can keep it and use it then. Do not treat it as harmless.')
	} else {
		const active = grants.filter((grant) => grant.after > 0n)
		headline = active[0]?.meaning ?? grants[0]?.meaning ?? 'We saw no token permission when we ran this.'
		if (active.length > 1) headline += ` ${active.length - 1} more permission${active.length > 2 ? 's' : ''} below.`
		if (!active.length && !grants.length)
			limits.push(
				'We read token approval events and the request itself. A token with unusual rules could still hide one.',
			)
	}
	if (report.partial && status === 'explained') {
		headline += ' We do not recognize everything this request does, so it could allow more.'
	}
	if (report.accountKind === 'delegated') {
		limits.push(
			'Your account already runs delegated code. That code has its own rules for moving your tokens, and we did not read them.',
		)
	}
	if (report.delegates.length) {
		headline = `This hands control of your whole account to the code at ${list(report.delegates.map(short))}.${grants.length ? ` ${headline}` : ''}`
		limits.push('We did not run the account delegation. It reaches every asset you hold, not just one token.')
	}
	if (status === 'explained' && report.failure)
		limits.push('Part of this batch fails right now. Your wallet may still send the parts that work.')
	if (report.more) limits.push('This request holds more than 24 permissions. The rest are not shown.')
	if (report.assumedChain && report.block) limits.push(`The request names no chain. We used chain ${report.chainId}.`)
	if (report.signature?.usable === 'unchecked')
		limits.push('We could not confirm that this token accepts the signature.')
	if (kind === 'signature' && status === 'explained') {
		limits.push('Signing is enough. The other side submits it, so you will not see a transaction of your own.')
	}
	if (report.signature?.witness) limits.push('An order is attached. We did not read what you get back.')
	if (grants.some((grant) => grant.gateway && grant.after > 0n)) {
		limits.push('Permit2 permissions you signed in the past may start working again. We cannot list them.')
	}
	if (report.block && status === 'explained' && grants.some((grant) => grant.steps.length)) {
		limits.push('The replay shows what this address could do, not what it plans to do.')
		limits.push(`It ran after block ${report.block.number}. Balances and contract rules can change after that.`)
	}
	return { ...report, headline, grants, moves, limits }
}
