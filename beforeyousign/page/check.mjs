// Drives the built page in Chromium. Run: npm i --no-save playwright-core && node page/check.mjs
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { MAX_UINT256, SELECTOR, encode } from '../src/abi.js'
import { startChain, tx } from '../test/lib/chain.mjs'

const url = new URL('../beforeyousign.html', import.meta.url).href
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const chain = await startChain()
const errors = []
const check = async (name, body, options = {}) => {
	const page = await browser.newPage(options)
	page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`))
	page.on('console', (message) => message.type() === 'error' && errors.push(`${name}: ${message.text()}`))
	const outside = []
	page.on('request', (request) => /^https?:/.test(request.url()) && outside.push(request.url()))
	page.setDefaultTimeout(10_000)
	await page.goto(url)
	try {
		await body(page, outside)
		console.log(`ok ${name}`)
	} catch (error) {
		console.log(`FAIL ${name}`)
		if (!process.env.KEEP_GOING) throw error
		process.exitCode = 1
	}
	await page.close()
}
const headline = (page) => page.locator('#headline')
const paste = async (page, request, node = chain.url) => {
	await page.locator('summary').click()
	await page.getByLabel('Ethereum node').fill(node)
	await page.locator('#request').fill(typeof request === 'string' ? request : JSON.stringify(request))
	await page.getByRole('button', { name: 'Show what it allows' }).click()
}
try {
	const token = await chain.token('<img src=x onerror=alert(1)>'.slice(0, 24))
	await chain.mint(token, chain.me, 1_250_000_000n)
	const request = tx(chain.me, token, encode(SELECTOR.approve, chain.app, MAX_UINT256))

	await check('opens with a recorded result and contacts nobody', async (page, outside) => {
		await headline(page).waitFor()
		assert.match(await headline(page).textContent(), /can take all your USDC, now and whenever more arrives/)
		assert.match(await page.locator('.source').textContent(), /This is an example, not your account. Recorded at block/)
		assert.match(await page.locator('.call').first().textContent(), /^approve\(0x[\da-f]{40}, 0\) on 0x[\da-f]{40}$/)
		assert.equal(await page.locator('.replay li').count(), 3)
		assert.deepEqual(outside, [])
		assert.doesNotMatch(await page.locator('#result').textContent(), /null|undefined|\[object/)
	})
	await check('every example shows a result', async (page, outside) => {
		for (const button of await page.locator('#examples button').all()) {
			await button.click()
			assert.ok((await headline(page).textContent()).length > 20)
			assert.doesNotMatch(await page.locator('#result').textContent(), /null|undefined|\[object/)
			assert.equal(await button.getAttribute('aria-pressed'), 'true')
		}
		assert.deepEqual(outside, [])
	})
	await check('runs a pasted request, then a smaller one, then undoes it', async (page) => {
		await paste(page, request)
		await page.getByText('took 1,250').first().waitFor()
		assert.equal(await page.locator('#result img').count(), 0, 'a token name is never markup')
		await page.locator('#limit').fill('lots')
		await page.getByRole('button', { name: 'Run with this limit' }).click()
		assert.match(await page.locator('#limit-problem').textContent(), /Enter an amount such as 100/)
		await page.locator('#limit').fill('9'.repeat(78))
		await page.locator('#limit').press('Enter')
		assert.match(await page.locator('#limit-problem').textContent(), /too large/)
		await page.locator('#limit').fill('25')
		await page.locator('#limit').press('Enter')
		await page.getByText('up to 25').first().waitFor()
		assert.equal(await page.locator('.replay li').nth(1).getAttribute('data-taken'), 'false')
		assert.equal(await page.locator('#limit').inputValue(), '25')
		await page.getByRole('button', { name: 'Undo' }).click()
		await page.getByText('now and whenever more arrives').first().waitFor()
	})
	await check('editing the request removes the old answer', async (page) => {
		await headline(page).waitFor()
		await page.locator('#request').press('End')
		await page.keyboard.type(' ')
		assert.equal(await headline(page).count(), 0)
		await page.getByText('You changed the request').waitFor()
	})
	await check('editing a request or choosing an example clears its invalid state', async (page) => {
		const input = page.locator('#request')
		for (const edit of [() => input.fill(' '), () => page.locator('#examples button').first().press('Enter')]) {
			await input.fill('')
			await input.press('Control+Enter')
			assert.equal(await input.getAttribute('aria-invalid'), 'true')
			await edit()
			assert.equal(await input.getAttribute('aria-invalid'), null)
			assert.equal(await page.locator('#problem').textContent(), '')
		}
		await headline(page).waitFor()
	})
	await check('correcting a limit clears its validation message', async (page) => {
		const input = page.locator('#limit')
		await input.fill('lots')
		await input.press('Enter')
		assert.equal(await input.getAttribute('aria-invalid'), 'true')
		await input.fill('100')
		assert.equal(await input.getAttribute('aria-invalid'), null)
		assert.equal(await page.locator('#limit-problem').textContent(), '')
	})

	// Hold only this page's local node calls. Wait for the response bodies too so a late reply
	// has finished updating the page before checking the draft.
	const holdLimit = async (page) => {
		await paste(page, request)
		const input = page.locator('#limit')
		await input.fill('100')
		await page.evaluate(() => {
			const gate = Promise.withResolvers()
			const fetch = window.fetch
			window.release = gate.resolve
			window.pending = 0
			window.fetch = async (...args) => {
				window.pending++
				try {
					if (await gate.promise) throw new Error('Test node unavailable')
					const response = await fetch(...args)
					const body = await response.json()
					return { status: response.status, json: async () => body }
				} finally {
					window.pending--
				}
			}
		})
		await input.press('Enter')
		await page.waitForFunction(() => window.pending > 0)
		assert.equal(await page.locator('#result').getAttribute('aria-busy'), 'true')
		return async (fail) => {
			await page.evaluate((fail) => window.release(fail), fail)
			await page.waitForFunction(() => window.pending === 0)
		}
	}
	for (const fail of [false, true]) {
		await check(`editing a limit ignores a late ${fail ? 'failure' : 'success'}`, async (page) => {
			const release = await holdLimit(page)
			const input = page.locator('#limit')
			await input.fill('25')
			await release(fail)
			assert.equal(await page.evaluate(() => document.activeElement.id), 'limit')
			assert.equal(await input.inputValue(), '25')
			assert.equal(await page.locator('#problem').textContent(), '')
			assert.equal(await page.locator('#result').getAttribute('aria-busy'), null)
			assert.ok(await page.locator('#go').isEnabled())
			assert.equal(await page.locator('#status').textContent(), '')
			assert.match(await headline(page).textContent(), /now and whenever more arrives/)
		})
	}
	await check(
		'a failed limit focuses the visible error after removing the input',
		async (page) => {
			const release = await holdLimit(page)
			await release(true)
			const problem = page.locator('#problem')
			assert.match(await problem.textContent(), /Nothing was explained/)
			assert.equal(await page.evaluate(() => document.activeElement.id), 'problem')
			const box = await problem.boundingBox()
			assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height)
		},
		{ viewport: { width: 320, height: 650 } },
	)
	await check('a failed limit leaves focus alone outside the result', async (page) => {
		const release = await holdLimit(page)
		await page.locator('#request').focus()
		await release(true)
		assert.match(await page.locator('#problem').textContent(), /Nothing was explained/)
		assert.equal(await page.evaluate(() => document.activeElement.id), 'request')
	})
	await check('says which chain it assumed', async (page) => {
		const { chainId, ...open } = request.params[0]
		assert.ok(chainId)
		await paste(page, open)
		await page.getByText('names no chain. We used chain 31337').waitFor()
	})
	await check('keeps keyboard focus, and shows the text when copying is blocked', async (page) => {
		await page.addInitScript(() => {
			Object.defineProperty(navigator, 'clipboard', { value: undefined })
		})
		await page.reload()
		await paste(page, request)
		await page.locator('#limit').fill('0,5')
		await page.locator('#limit').press('Enter')
		assert.match(await page.locator('#limit-problem').textContent(), /Enter an amount/)
		await page.locator('#limit').fill('25')
		await page.locator('#limit').press('Enter')
		await page.getByText('up to 25').first().waitFor()
		assert.equal(await page.evaluate(() => document.activeElement.id), 'headline')
		await page.getByRole('button', { name: 'Copy off request' }).click()
		const selected = await page.evaluate(() => {
			const { value, selectionStart, selectionEnd } = document.activeElement
			return value.slice(selectionStart, selectionEnd)
		})
		assert.equal(JSON.parse(selected).method, 'eth_sendTransaction')
	})
	await check('says what is missing and puts the cursor there', async (page) => {
		const { from, ...rest } = request.params[0]
		await paste(page, rest)
		await page.getByText('Add the account that will sign').waitFor()
		assert.equal(await page.evaluate(() => document.activeElement.id), 'account')
		await page.keyboard.type(from)
		await page.keyboard.press('Enter')
		await page.getByText('took 1,250').first().waitFor()
	})
	await check('runs the bare data a wallet shows', async (page) => {
		const [{ from, to, data }] = request.params
		await paste(page, data)
		await page.getByText('Add the contract it is sent to').waitFor()
		assert.equal(await page.evaluate(() => document.activeElement.id), 'to')
		await page.keyboard.type(to)
		await page.keyboard.press('Enter')
		await page.getByText('Add the account that will sign').waitFor()
		await page.keyboard.type(from)
		await page.keyboard.press('Enter')
		await page.getByText('took 1,250').first().waitFor()
		await page.locator('#limit').fill('25')
		await page.locator('#limit').press('Enter')
		await page.getByText('up to 25').first().waitFor()
	})
	await check('a failed node clears the old answer', async (page) => {
		await headline(page).waitFor()
		await paste(page, request, 'http://127.0.0.1:9')
		await page.getByText('Nothing was explained').waitFor()
		assert.equal(await page.locator('#result').textContent(), '')
		errors.length = 0 // the browser logs the refused connection
	})
	await check(
		'fits a small phone',
		async (page) => {
			await headline(page).waitFor()
			assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 320)
		},
		{ viewport: { width: 320, height: 640 } },
	)
	await check('a link opens an example', async (page) => {
		await page.goto('about:blank')
		await page.goto(`${url}#permit`)
		await page.getByText('They used it anyway').waitFor()
	})
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	chain.stop()
}
