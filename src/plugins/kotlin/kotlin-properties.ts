import type { Shape } from './kotlin-schemas.js'
import { escapeIdentifier } from './kotlin-syntax.js'
import type { KotlinType, KotlinTypes } from './kotlin-types.js'

import type { Property } from '@/model/types.js'

/** How one property of a class is declared. */
export type PropertyPlan = {
	property: Property
	/** The escaped identifier: `` `in` ``. */
	identifier: string
	type: KotlinType
	/**
	 * `field`: optional and nullable in a class the client sends, so absent
	 * and `null` differ (`Field<T> = Field.Absent`). `value`: everything else.
	 */
	form: 'field' | 'value'
	/** The declared type: `String`, `String?`, `Field<String>`. */
	declaredType: string
	/** The constructor default, when there is one. */
	defaultValue?: string
	/** True when the declared type admits `null` (a `Field` never does). */
	nullable: boolean
	/** True when the payload may leave it out in this shape: not required, or writeOnly in the server's shape. */
	optional: boolean
}

/**
 * Plans every property of the class `owner` in `shape`:
 *
 * - required, not nullable: `T` (the schema's default, if any, as default);
 * - required, nullable: `T?`, no default (the caller says it);
 * - optional and nullable in a class the client sends: `Field<T>`, default
 *   `Field.Absent`, with `@EncodeDefault(NEVER)` so an absent one writes no key;
 * - any other optional: `T = default` when the schema has one (written when
 *   the app sets nothing: the server reads the default spelled out), else
 *   `T? = null` with `@EncodeDefault(NEVER)`, so an absent one writes no key.
 *
 * `MoldaJson` writes nulls (`explicitNulls = true`), so a required nullable
 * property left `null` reaches the wire as `null`.
 *
 * A writeOnly property is optional in the server's shape (a response leaves
 * it out); a readOnly one is not in a request shape at all.
 */
export function planProperties(
	properties: Property[],
	owner: string,
	shape: Shape,
	types: KotlinTypes,
): PropertyPlan[] {
	const index = types.index
	const sent = index.isSent(owner, shape)
	const isRequestShape = shape === 'request' && index.requestVariants.has(owner)

	return index.propertiesOf(properties, shape, owner).map((property) => {
		const type = types.typeOf(property.schema, shape)
		const optional =
			!property.required || (property.writeOnly && !isRequestShape)
		const identifier = escapeIdentifier(property.name)

		if (optional && type.nullable && sent) {
			return {
				declaredType: `${types.runtime('Field')}<${types.argument({
					...type,
					nullable: false,
				})}>`,
				defaultValue: `${types.runtime('Field')}.Absent`,
				form: 'field',
				identifier,
				nullable: false,
				optional,
				property,
				type,
			}
		}

		const schemaDefault =
			type.resolved.default !== undefined
				? types.defaultOf(type, type.resolved.default, shape)
				: undefined
		const nullable = type.nullable || (optional && schemaDefault === undefined)
		const defaultValue = schemaDefault ?? (optional ? 'null' : undefined)

		return {
			declaredType: `${type.text}${nullable ? '?' : ''}`,
			form: 'value',
			identifier,
			nullable,
			optional,
			property,
			type,
			...(defaultValue !== undefined
				? {
						defaultValue,
					}
				: {}),
		}
	})
}
