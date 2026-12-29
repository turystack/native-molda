import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { loadInput } from '@/input/load-input.js'
import { buildDocument } from '@/model/build-document.js'

const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures')

let directory: string
let server: Server
let baseUrl: string
let receivedHeaders: Record<string, string | string[] | undefined> = {}

beforeAll(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'molda-input-'))

	const files: Record<string, string> = {
		'/api.yaml': `openapi: 3.1.0
info: { title: Remote, version: '1' }
paths: {}
components:
  schemas:
    Pet:
      $ref: './pet.yaml'
`,
		'/pet.yaml': 'type: object\nproperties:\n  name: { type: string }\n',
	}

	server = createServer((request, response) => {
		receivedHeaders = request.headers

		const body = files[request.url ?? '']

		if (body === undefined) {
			response.statusCode = 404
			response.end()
			return
		}

		response.setHeader('content-type', 'application/yaml')
		response.end(body)
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
	await new Promise((resolve) => server.close(resolve))
	await rm(directory, {
		force: true,
		recursive: true,
	})
})

describe('loadInput', () => {
	it('reads YAML 3.0 and JSON 3.0 files', async () => {
		const yaml = await loadInput(
			{
				path: 'cats.yaml',
			},
			{
				workingDirectory: FIXTURES,
			},
		)
		const json = await loadInput(
			{
				path: path.join(FIXTURES, 'turystack-console.json'),
			},
			{
				workingDirectory: directory,
			},
		)

		expect(yaml.version).toBe('3.0')
		expect(yaml.source).toBe(path.join(FIXTURES, 'cats.yaml'))
		expect(json.version).toBe('3.0')
		expect(Object.keys(json.document.paths as object)).toHaveLength(25)
	})

	it('hoists an external schema into components and points every use at it', async () => {
		const input = await loadInput(
			{
				path: 'edge-cases.yaml',
			},
			{
				workingDirectory: FIXTURES,
			},
		)
		const text = JSON.stringify(input.document)
		const components = input.document.components as {
			schemas: Record<string, unknown>
		}

		expect(input.version).toBe('3.1')
		expect(text).not.toContain('edge-cases-shared.yaml')
		expect(components.schemas.Attachment).toMatchObject({
			required: [
				'attachment_id',
				'size_bytes',
			],
			type: 'object',
		})
		expect(text.match(/#\/components\/schemas\/Attachment/g)).toHaveLength(2)
	})

	it('reads an object, resolving its relative external refs against the working directory', async () => {
		await writeFile(
			path.join(directory, 'money.yaml'),
			'type: object\nproperties:\n  amount: { type: number }\n',
		)

		const original = {
			components: {
				schemas: {},
			},
			info: {
				title: 'In memory',
				version: '1',
			},
			openapi: '3.0.3',
			paths: {
				'/price': {
					get: {
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											$ref: './money.yaml',
										},
									},
								},
								description: 'OK',
							},
						},
					},
				},
			},
		}
		const input = await loadInput(
			{
				document: original,
			},
			{
				workingDirectory: directory,
			},
		)

		expect(input.source).toBe('the input object')
		expect(
			(
				input.document.components as {
					schemas: Record<string, unknown>
				}
			).schemas.money,
		).toMatchObject({
			type: 'object',
		})
		expect(JSON.stringify(original)).toContain('./money.yaml')
	})

	it('reads a URL, sending the headers, and resolves refs relative to it', async () => {
		const input = await loadInput(
			{
				headers: {
					authorization: 'Bearer secret',
				},
				url: `${baseUrl}/api.yaml`,
			},
			{
				workingDirectory: directory,
			},
		)

		expect(receivedHeaders.authorization).toBe('Bearer secret')
		expect(
			(
				input.document.components as {
					schemas: Record<string, unknown>
				}
			).schemas.Pet,
		).toMatchObject({
			properties: {
				name: {
					type: 'string',
				},
			},
		})
	})

	it('explains what it cannot read', async () => {
		const options = {
			workingDirectory: directory,
		}

		await writeFile(path.join(directory, 'swagger.json'), '{"swagger":"2.0"}')
		await writeFile(path.join(directory, 'four.yaml'), 'openapi: 4.0.0\n')
		await writeFile(path.join(directory, 'plain.yaml'), 'title: nothing\n')
		await writeFile(path.join(directory, 'broken.yaml'), 'a: [\n')
		await writeFile(
			path.join(directory, 'dangling.yaml'),
			"openapi: 3.1.0\npaths:\n  /a:\n    get:\n      responses:\n        '200':\n          $ref: './missing.yaml'\n",
		)

		await expect(
			loadInput(
				{
					path: 'swagger.json',
				},
				options,
			),
		).rejects.toThrow('is Swagger 2.0; Molda reads OpenAPI 3.0 and 3.1')
		await expect(
			loadInput(
				{
					path: 'four.yaml',
				},
				options,
			),
		).rejects.toThrow('declares OpenAPI 4.0.0')
		await expect(
			loadInput(
				{
					path: 'plain.yaml',
				},
				options,
			),
		).rejects.toThrow('it has no "openapi" field')
		await expect(
			loadInput(
				{
					path: 'broken.yaml',
				},
				options,
			),
		).rejects.toThrow('is neither JSON nor YAML')
		await expect(
			loadInput(
				{
					path: 'nope.yaml',
				},
				options,
			),
		).rejects.toThrow('Could not read')
		await expect(
			loadInput(
				{
					path: 'dangling.yaml',
				},
				options,
			),
		).rejects.toThrow('Could not resolve the $refs')
		await expect(
			loadInput(
				{
					url: `${baseUrl}/missing.yaml`,
				},
				options,
			),
		).rejects.toThrow('answered with status 404')
		await expect(loadInput({} as never, options)).rejects.toThrow(
			'input must be { path }, { url } or { document }',
		)
	})

	it('refuses an external ref to an internal address from a file', async () => {
		await writeFile(
			path.join(directory, 'internal.yaml'),
			`openapi: 3.1.0\ninfo: { title: T, version: '1' }\npaths: {}\ncomponents:\n  schemas:\n    Pet:\n      $ref: '${baseUrl}/pet.yaml'\n`,
		)

		await expect(
			loadInput(
				{
					path: 'internal.yaml',
				},
				{
					workingDirectory: directory,
				},
			),
		).rejects.toThrow('Could not resolve the $refs')
	})

	it('rewrites discriminator mappings of an external file and keeps an alias description', async () => {
		const project = await mkdtemp(path.join(directory, 'discriminator-'))

		await writeFile(
			path.join(project, 'api.yaml'),
			`openapi: 3.1.0
info: { title: T, version: '1' }
paths:
  /animals:
    get:
      operationId: getAnimal
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Animal' }
  /whole:
    get:
      operationId: getWhole
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema: { $ref: './money.yaml#' }
  /again:
    get:
      operationId: getAgain
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema: { $ref: './money.yaml' }
components:
  schemas:
    Animal:
      $ref: './shared.yaml#/Animal'
      description: Any animal
`,
		)
		await writeFile(
			path.join(project, 'money.yaml'),
			'type: object\nproperties:\n  amount: { type: number }\n',
		)
		await writeFile(
			path.join(project, 'shared.yaml'),
			`Animal:
  oneOf:
    - $ref: '#/Dog'
    - $ref: './shared.yaml#/Cat'
  discriminator:
    propertyName: kind
    mapping:
      dog: '#/Dog'
      cat: './shared.yaml#/Cat'
Dog: { type: object, properties: { kind: { type: string } } }
Cat: { type: object, properties: { kind: { type: string } } }
`,
		)

		const input = await loadInput(
			{
				path: 'api.yaml',
			},
			{
				workingDirectory: project,
			},
		)
		const document = buildDocument(input.document)
		const animal = document.schemas.find((schema) => schema.name === 'Animal')

		expect(animal?.description).toBe('Any animal')
		expect(animal?.schema).toMatchObject({
			discriminator: {
				mapping: [
					{
						schema: 'Dog',
						value: 'dog',
					},
					{
						schema: 'Cat',
						value: 'cat',
					},
				],
			},
		})
		expect(document.schemas.map((schema) => schema.name)).toEqual([
			'Animal',
			'Cat',
			'Dog',
			'Money',
		])
	})

	it('leaves the file on disk untouched', async () => {
		const before = await readFile(
			path.join(FIXTURES, 'edge-cases.yaml'),
			'utf8',
		)

		await loadInput(
			{
				path: 'edge-cases.yaml',
			},
			{
				workingDirectory: FIXTURES,
			},
		)

		expect(await readFile(path.join(FIXTURES, 'edge-cases.yaml'), 'utf8')).toBe(
			before,
		)
	})
})
