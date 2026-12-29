import { describe, expect, it } from 'vitest'

import {
	declaredTypeNames,
	enumCases,
	errorCodeTypeName,
	facadeName,
	requestReached,
	requestShapes,
	tagTypeName,
	unionVariants,
} from '@/model/derived-names.js'
import type {
	MoldaDocument,
	NamedSchema,
	Operation,
	Schema,
} from '@/model/types.js'

describe('enumCases', () => {
	it('names a string value in camelCase and keeps the value beside it', () => {
		expect(
			enumCases([
				'available',
				'console:member.invite',
				'HTTPStatus',
			]),
		).toEqual([
			{
				name: 'available',
				value: 'available',
			},
			{
				name: 'consoleMemberInvite',
				value: 'console:member.invite',
			},
			{
				name: 'httpStatus',
				value: 'HTTPStatus',
			},
		])
	})

	it('puts value in front of a name that would open with a digit, integers included', () => {
		expect(
			enumCases([
				1,
				-1,
				'2fa',
				'3',
			]).map((entry) => entry.name),
		).toEqual([
			'value1',
			'valueMinus1',
			'value2fa',
			'value3',
		])
	})

	it('names a value with no letter or digit by its position', () => {
		expect(
			enumCases([
				'+',
				'',
			]).map((entry) => entry.name),
		).toEqual([
			'value1',
			'value2',
		])
	})

	it('puts Value after a name an open enum already uses', () => {
		expect(
			enumCases([
				'unknown',
				'fallback',
				'raw_value',
				'raw',
				'is_known',
				'resolved',
				'serializer',
				'companion',
				'known_cases',
				'known_raw_values',
			]).map((entry) => entry.name),
		).toEqual([
			'unknownValue',
			'fallbackValue',
			'rawValueValue',
			'rawValueValue4',
			'isKnownValue',
			'resolvedValue',
			'serializerValue',
			'companionValue',
			'knownCasesValue',
			'knownRawValuesValue',
		])
	})

	it('numbers a name an earlier value took with its own position', () => {
		expect(
			enumCases([
				'a-b',
				'a_b',
				'aB2',
			]).map((entry) => entry.name),
		).toEqual([
			'aB',
			'aB2',
			'aB23',
		])
	})
})

describe('unionVariants', () => {
	const reference = (name: string): Schema => ({
		kind: 'ref',
		name,
	})

	it('names a reference by its schema, without the union name in front of a word', () => {
		expect(
			unionVariants('Pet', [
				reference('Cat'),
				reference('PetDog'),
				reference('PetsList'),
				reference('PetVariant4'),
			]).map((variant) => variant.name),
		).toEqual([
			'cat',
			'dog',
			'petsList',
			'variant4',
		])
	})

	it('names any other variant variant<N> and keeps the schema beside the name', () => {
		const text: Schema = {
			kind: 'string',
		}

		expect(
			unionVariants('Limit', [
				{
					format: 'int64',
					kind: 'integer',
				},
				text,
			])[1],
		).toEqual({
			name: 'variant2',
			schema: text,
		})
	})

	it('keeps unknown for the values no variant reads and numbers a repeat', () => {
		expect(
			unionVariants('Thing', [
				reference('Unknown'),
				reference('Cat'),
				reference('Cat'),
			]).map((variant) => variant.name),
		).toEqual([
			'unknownValue',
			'cat',
			'cat3',
		])
	})
})

describe('type names', () => {
	it('derives the tag API, the error-code enum and the facade', () => {
		expect(tagTypeName('userProfile')).toBe('UserProfileApi')
		expect(errorCodeTypeName('createOrder')).toBe('CreateOrderErrorCode')
		expect(facadeName('Acme · console')).toBe('AcmeConsoleApi')
	})
})

describe('requestShapes', () => {
	const object = (
		properties: {
			name: string
			readOnly?: boolean
			writeOnly?: boolean
			required?: boolean
			schema?: Schema
		}[],
	): Schema => ({
		kind: 'object',
		properties: properties.map((property) => ({
			name: property.name,
			readOnly: property.readOnly ?? false,
			required: property.required ?? false,
			schema: property.schema ?? {
				kind: 'string',
			},
			wireName: property.name,
			writeOnly: property.writeOnly ?? false,
		})),
	})
	const posting = (name: string): Operation => ({
		body: {
			contentType: 'json',
			mediaType: 'application/json',
			required: true,
			schema: {
				kind: 'ref',
				name,
			},
		},
		errorCodes: [],
		extensions: {},
		id: `post_${name}`,
		method: 'post',
		name: `post${name}`,
		parameters: [],
		path: `/${name}`,
		responses: [],
		success: undefined,
		successStatuses: [],
		tag: 'default',
	})

	it('gives a request shape to a sent object with a readOnly or a required writeOnly property, and to what holds one', () => {
		const schemas: NamedSchema[] = [
			{
				name: 'Account',
				schema: object([
					{
						name: 'id',
						readOnly: true,
					},
				]),
			},
			{
				name: 'Login',
				schema: object([
					{
						name: 'password',
						required: true,
						writeOnly: true,
					},
				]),
			},
			{
				name: 'Note',
				schema: object([
					{
						name: 'secret',
						writeOnly: true,
					},
				]),
			},
			{
				name: 'Accounts',
				schema: {
					items: {
						kind: 'ref',
						name: 'Account',
					},
					kind: 'array',
				},
			},
			{
				name: 'Holder',
				schema: object([
					{
						name: 'accounts',
						schema: {
							kind: 'ref',
							name: 'Accounts',
						},
					},
					{
						name: 'echo',
						readOnly: true,
						schema: {
							kind: 'ref',
							name: 'Login',
						},
					},
				]),
			},
			{
				name: 'Unsent',
				schema: object([
					{
						name: 'id',
						readOnly: true,
					},
				]),
			},
		]

		expect(
			Object.fromEntries(
				requestShapes(schemas, [
					posting('Holder'),
					posting('Login'),
					posting('Note'),
				]),
			),
		).toEqual({
			Account: 'AccountRequest',
			Accounts: 'AccountsRequest',
			Holder: 'HolderRequest',
			Login: 'LoginRequest',
		})
		// Login is reached by its own operation; through Holder only a readOnly property holds it.
		expect(
			[
				...requestReached(schemas, [
					posting('Holder'),
					posting('Note'),
				]),
			].sort(),
		).toEqual([
			'Account',
			'Accounts',
			'Holder',
			'Note',
		])
	})
})

describe('declaredTypeNames', () => {
	const document: MoldaDocument = {
		facadeName: 'ShopApi',
		operations: [],
		schemas: [
			{
				name: 'Pet',
				requestName: 'PetRequest',
				schema: {
					kind: 'string',
				},
			},
		],
		servers: [],
		tags: [
			{
				identifier: 'pet',
				name: 'Pet',
				typeName: 'PetApi',
			},
		],
		title: 'Shop',
		version: '1',
	}

	it('lists every top-level type with what claims it, the facade last', () => {
		expect(Object.fromEntries(declaredTypeNames(document))).toEqual({
			Pet: 'the schema Pet',
			PetApi: 'the operations of the tag Pet',
			PetRequest: 'the request shape of Pet',
			ShopApi: 'the client facade ShopApi',
		})
	})

	it('refuses a facade named like another type, naming both', () => {
		expect(() => declaredTypeNames(document, 'PetApi')).toThrow(
			'the operations of the tag Pet and the client facade PetApi would both be the type PetApi; rename one of them',
		)
		expect(() => declaredTypeNames(document, 'PetRequest')).toThrow(
			'the request shape of Pet and the client facade PetRequest would both be the type PetRequest',
		)
		expect(declaredTypeNames(document, 'StoreApi').has('StoreApi')).toBe(true)
	})
})

describe('a case spelled like its own type', () => {
	it('gets Value after it, in an enum and in a union', () => {
		expect(
			enumCases(
				[
					'kind',
					'other',
				],
				'Kind',
			).map((entry) => entry.name),
		).toEqual([
			'kindValue',
			'other',
		])
		expect(
			unionVariants('Shape', [
				{
					kind: 'ref',
					name: 'ShapeShape',
				},
			]).map((variant) => variant.name),
		).toEqual([
			'shapeValue',
		])
	})
})
