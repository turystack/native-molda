import { describe, expect, it } from 'vitest'

import { KotlinGeneration } from './kotlin-generation.js'

import { buildDocument } from '@/model/build-document.js'

const document = buildDocument({
	info: {
		title: 'Things',
		version: '1.0.0',
	},
	openapi: '3.1.0',
	paths: {},
})

describe('KotlinGeneration', () => {
	it('refuses a package or a facade Kotlin cannot name', () => {
		expect(
			() =>
				new KotlinGeneration(document, {
					packageName: 'com.acme-api',
				}),
		).toThrow(
			'packageName "com.acme-api" is not a Kotlin package name (dot-separated identifiers: com.acme.api)',
		)
		expect(
			() =>
				new KotlinGeneration(document, {
					facade: 'Things Api',
					packageName: 'com.acme',
				}),
		).toThrow('facade "Things Api" is not a Kotlin class name')
	})

	it('places files under the package folder and hands them back in path order', () => {
		const generation = new KotlinGeneration(document, {
			packageName: 'com.acme',
		})
		const file = (name: string) => ({
			content: name,
			path: generation.filePath(name),
		})
		const files = [
			file('Pet'),
			file('Cat'),
			file('Pet'),
			file('Dog'),
		]

		expect(generation.sorted(files).map((sorted) => sorted.path)).toEqual([
			'com/acme/Cat.kt',
			'com/acme/Dog.kt',
			'com/acme/Pet.kt',
			'com/acme/Pet.kt',
		])
		expect(files[0]!.path).toBe('com/acme/Pet.kt')
	})
})
