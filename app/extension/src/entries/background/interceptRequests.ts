import { callParameters, previewRequest } from './preview.js'
import { resolveSimulateArgs, simulateTx } from './simulate.js'

async function preview(input: unknown) {
	const request = previewRequest(input)
	const { abi } = await resolveSimulateArgs(request.to, request.chainId)
	return simulateTx(callParameters(request, abi), request.chainId)
}

chrome.runtime.onMessage.addListener((message) => {
	const request = message?.message
	if (request?.method !== 'eth_sendTransaction') return
	preview(request.params?.[0]).then(
		(result) => console.log('Transaction preview', result),
		() => console.warn('Transaction preview unavailable'),
	)
})
