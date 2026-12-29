import { describe, expect, it } from 'vitest'

import {
	camelCase,
	operationIdFromPath,
	pascalCase,
	pointerToken,
	unescapePointerToken,
} from '@/model/naming.js'

describe('camelCase', () => {
	it('joins words without abbreviating them', () => {
		expect(camelCase('birth_date')).toBe('birthDate')
		expect(camelCase('user-profile')).toBe('userProfile')
		expect(camelCase('X-Request-Id')).toBe('xRequestId')
		expect(camelCase('HTTPStatus')).toBe('httpStatus')
		expect(camelCase('getConsoleRoles')).toBe('getConsoleRoles')
		expect(camelCase('get_console_roles')).toBe('getConsoleRoles')
	})

	it('keeps an identifier that opens with a digit valid, and returns empty without letters', () => {
		expect(camelCase('2fa_enabled')).toBe('_2faEnabled')
		expect(camelCase('---')).toBe('')
	})
})

describe('pascalCase', () => {
	it('upper-cases each word', () => {
		expect(pascalCase('pet_type')).toBe('PetType')
		expect(pascalCase('Pet')).toBe('Pet')
		expect(pascalCase('getConsoleRoles')).toBe('GetConsoleRoles')
		expect(pascalCase('404')).toBe('_404')
	})
})

describe('operationIdFromPath', () => {
	it('joins the method and every path word with _', () => {
		expect(operationIdFromPath('post', '/orders/{order_id}:cancel')).toBe(
			'post_orders_order_id_cancel',
		)
		expect(operationIdFromPath('get', '/')).toBe('get')
	})
})

describe('pointer tokens', () => {
	it('escapes and unescapes / and ~', () => {
		expect(pointerToken('/pets/{id}~x')).toBe('~1pets~1{id}~0x')
		expect(unescapePointerToken('~1pets~1{id}~0x')).toBe('/pets/{id}~x')
	})
})
