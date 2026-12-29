import { describe, expect, it } from 'vitest'

import { pluginKotlinValidation } from './index.js'

import { buildDocument } from '@/model/build-document.js'

/** The rules written for a body whose one property is `schema`. */
async function rulesOf(schema: unknown): Promise<string> {
	const files = await pluginKotlinValidation({
		packageName: 'com.acme.api',
	}).generate(
		buildDocument({
			info: {
				title: 'Things',
				version: '1.0.0',
			},
			openapi: '3.1.0',
			paths: {
				'/thing': {
					post: {
						operationId: 'saveThing',
						requestBody: {
							content: {
								'application/json': {
									schema: {
										properties: {
											value: schema,
										},
										type: 'object',
									},
								},
							},
						},
						responses: {},
					},
				},
			},
		}),
		{
			logger: {
				info: () => undefined,
				warn: () => undefined,
			},
			output: '/output',
		},
	)

	return files
		.map(
			(file) =>
				/validateSchema\(.*\{\n([\s\S]*?)\n?\}\n$/.exec(file.content)?.[1],
		)
		.join('\n')
}

describe('Kotlin validation rules', () => {
	it.each([
		[
			'whole bounds of an integer as integers',
			{
				maximum: 9,
				minimum: 1,
				type: 'integer',
			},
			'context.integer(this.value, "value", minimum = 1, maximum = 9)',
		],
		[
			'a fractional bound of an integer as a number',
			{
				minimum: 0.5,
				type: 'integer',
			},
			'context.number(this.value?.toDouble(), "value", minimum = 0.5)',
		],
		[
			'the bounds of a double as doubles',
			{
				exclusiveMaximum: 1,
				type: 'number',
			},
			'context.number(this.value, "value", exclusiveMaximum = 1.0)',
		],
		[
			'the bounds of a decimal digit by digit',
			{
				format: 'decimal',
				multipleOf: 0.01,
				type: 'number',
			},
			'context.number(this.value, "value", multipleOf = BigDecimal("0.01"))',
		],
		[
			'a list with no repeated item',
			{
				items: {
					type: 'integer',
				},
				maxItems: 3,
				type: 'array',
				uniqueItems: true,
			},
			'context.array(this.value, "value", maxItems = 3, uniqueItems = true)',
		],
	])('checks %s', async (_, schema, rule) => {
		expect((await rulesOf(schema)).trim()).toBe(rule)
	})

	it('names the items of a list inside a list apart', async () => {
		expect(
			await rulesOf({
				items: {
					items: {
						format: 'email',
						type: 'string',
					},
					type: 'array',
				},
				type: 'array',
			}),
		).toBe(
			[
				'    context.array(this.value, "value") { item, segment ->',
				'        context.array(item, segment) { item2, segment2 ->',
				'            context.string(item2, segment2, format = StringFormat.Email)',
				'        }',
				'    }',
			].join('\n'),
		)
	})

	it('checks the values of a map, a nullable one through a safe call', async () => {
		expect(
			await rulesOf({
				additionalProperties: {
					format: 'uuid',
					type: [
						'string',
						'null',
					],
				},
				type: 'object',
			}),
		).toBe(
			[
				'    context.map(this.value, "value") { item, segment ->',
				'        context.string(item?.toString(), segment, format = StringFormat.Uuid)',
				'    }',
			].join('\n'),
		)
	})

	it.each([
		[
			'a map of free text',
			{
				additionalProperties: {
					type: 'string',
				},
				type: 'object',
			},
		],
		[
			'a list of free text',
			{
				items: {
					type: 'string',
				},
				type: 'array',
			},
		],
		[
			'a format the runtime cannot check',
			{
				format: 'ipv4',
				type: 'string',
			},
		],
		[
			'any value',
			{},
		],
	])('writes no rule for %s', async (_, schema) => {
		expect(await rulesOf(schema)).not.toContain('context.')
	})
})
