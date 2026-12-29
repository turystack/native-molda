import { describe, expect, it } from 'vitest'

import { buildDocument } from '@/model/build-document.js'
import {
	progressParameterName,
	timeoutParameterName,
	transfersFile,
} from '@/model/transfer.js'
import type { MoldaDocument, Operation } from '@/model/types.js'

const file = {
	format: 'binary',
	type: 'string',
}

function documentOf(paths: Record<string, unknown>): MoldaDocument {
	return buildDocument({
		components: {
			schemas: {
				Photo: file,
			},
		},
		info: {
			title: 'Files',
			version: '1.0.0',
		},
		openapi: '3.1.0',
		paths,
	})
}

const answer = (mediaType: string, schema: unknown) => ({
	'200': {
		content: {
			[mediaType]: {
				schema,
			},
		},
		description: 'OK',
	},
})

function operation(document: MoldaDocument, id: string): Operation {
	return document.operations.find((candidate) => candidate.id === id)!
}

const query = (name: string) => ({
	in: 'query',
	name,
	schema: {
		type: 'string',
	},
})

describe('transfersFile', () => {
	const document = documentOf({
		'/a': {
			post: {
				operationId: 'sendForm',
				requestBody: {
					content: {
						'multipart/form-data': {
							schema: {
								properties: {
									file,
								},
								type: 'object',
							},
						},
					},
				},
				responses: answer('application/json', {
					type: 'string',
				}),
			},
		},
		'/b': {
			put: {
				operationId: 'sendBytes',
				requestBody: {
					content: {
						'application/octet-stream': {
							schema: file,
						},
					},
				},
				responses: {
					'204': {
						description: 'Stored',
					},
				},
			},
		},
		'/c': {
			get: {
				operationId: 'download',
				responses: answer('image/png', {
					$ref: '#/components/schemas/Photo',
				}),
			},
		},
		'/d': {
			get: {
				operationId: 'readText',
				responses: answer('text/plain', {
					type: 'string',
				}),
			},
		},
		'/e': {
			get: {
				operationId: 'readJsonBytes',
				responses: answer('application/json', file),
			},
		},
		'/f': {
			post: {
				operationId: 'sendUrlEncoded',
				requestBody: {
					content: {
						'application/x-www-form-urlencoded': {
							schema: {
								properties: {
									name: {
										type: 'string',
									},
								},
								type: 'object',
							},
						},
					},
				},
				responses: {
					'204': {
						description: 'Sent',
					},
				},
			},
		},
	})

	it('is a multipart or binary body, or a binary answer that is not JSON, read through its reference', () => {
		expect(
			document.operations
				.filter((candidate) => transfersFile(document, candidate))
				.map((candidate) => candidate.id)
				.sort(),
		).toEqual([
			'download',
			'sendBytes',
			'sendForm',
		])
		expect(transfersFile(document, operation(document, 'readJsonBytes'))).toBe(
			false,
		)
		expect(transfersFile(document, operation(document, 'readText'))).toBe(false)
		expect(transfersFile(document, operation(document, 'sendUrlEncoded'))).toBe(
			false,
		)
	})
})

describe('progressParameterName', () => {
	function named(...parameters: string[]): Operation {
		return operation(
			documentOf({
				'/a': {
					get: {
						operationId: 'download',
						parameters: parameters.map(query),
						responses: answer('application/octet-stream', file),
					},
				},
			}),
			'download',
		)
	}

	it('is progress, then transferProgress, then numbered until no parameter takes it', () => {
		expect(progressParameterName(named())).toBe('progress')
		expect(progressParameterName(named('progress'))).toBe('transferProgress')
		expect(progressParameterName(named('progress', 'transferProgress'))).toBe(
			'transferProgress2',
		)
		expect(
			progressParameterName(
				named('progress', 'transferProgress', 'transferProgress2'),
			),
		).toBe('transferProgress3')
	})
})

describe('timeoutParameterName', () => {
	function named(...parameters: string[]): Operation {
		return operation(
			documentOf({
				'/a': {
					get: {
						operationId: 'download',
						parameters: parameters.map(query),
						responses: answer('application/octet-stream', file),
					},
				},
			}),
			'download',
		)
	}

	it('is timeout, then transferTimeout, then numbered until no parameter takes it', () => {
		expect(timeoutParameterName(named())).toBe('timeout')
		expect(timeoutParameterName(named('timeout'))).toBe('transferTimeout')
		expect(timeoutParameterName(named('timeout', 'transferTimeout'))).toBe(
			'transferTimeout2',
		)
		expect(
			timeoutParameterName(
				named('timeout', 'transferTimeout', 'transferTimeout2'),
			),
		).toBe('transferTimeout3')
	})

	it('never takes the progress handler’s name, nor the body’s', () => {
		const operation = named('progress', 'timeout')

		expect(progressParameterName(operation)).toBe('transferProgress')
		expect(timeoutParameterName(operation)).toBe('transferTimeout')
		expect(timeoutParameterName(named('body', 'requestBody'))).toBe('timeout')
	})
})
