# native-molda — architecture

native-molda reads an OpenAPI document and generates, for SwiftUI (iOS) and Compose
(Android): types, validation schemas (the
Zod equivalent), an HTTP client and, in phase 2, server state (the TanStack
Query equivalent). One neutral model feeds both platforms, so iOS and Android
come out with the same names, the same rules and the same behaviour.

This file is the contract every part is built against. Change it first, then
the code.

## Layout

```text
native-molda/
  package.json            name "@turystack/native-molda", bin "native-molda" (the generator, TypeScript)
  src/
    config/               defineConfig, loadConfig (native-molda.config.ts)
    format/               the formatter hook: swiftFormat(), ktlint(), the staging run ("Formatters")
    input/                load OpenAPI 3.0 / 3.1, YAML or JSON, file or URL; resolve $ref
    model/                the neutral model (below) and its builder
    plugin/               the Plugin contract and the runner
    plugins/swift/        pluginSwiftTypes, pluginSwiftValidation, pluginSwiftClient, pluginSwiftQuery, pluginSwiftNativeUI,
                          pluginSwiftNativeI18n
    plugins/kotlin/       pluginKotlinTypes, pluginKotlinValidation, pluginKotlinClient, pluginKotlinQuery, pluginKotlinNativeUI,
                          pluginKotlinNativeI18n
    generate.ts           build model → run plugins → format → write files (clean, deterministic), timed per phase
    cli.ts                `native-molda generate [--config <file>]`, a summary line and the phase timings
  runtime/
    swift/                Swift package, libraries `MoldaRuntime`, `MoldaQuery` and `MoldaRealtime` (iOS 17+, macOS 14+ for tests)
    kotlin/               Gradle build, artifacts `molda-runtime`, `molda-query` and `molda-realtime` (subprojects query/ and
                          realtime/; Kotlin/JVM 2.1, usable on Android)
    android/              Gradle build of the one Android-only artifact, `molda-upload-android` (upload/: the WorkManager
                          side of "Background upload"); it includes kotlin/ as a build, so kotlin/ never needs the
                          Android plugin
  fixtures/               cats.yaml, petstore.yaml, edge-cases.yaml, parity.yaml, a Turystack contract document
                          (turystack-console.json: a generated project's apps/api/openapi/console.json)
  conformance/            the cases both runtimes read (README.md there), logging.json and
                          query-persistence.json included
  e2e/                    fixtures.mjs (the list every gate reads); swift/ and kotlin/ generate the fixtures into a
                          Swift package and a Gradle project, then build and test them; parity/ compares the two surfaces;
                          cli/ runs the built CLI (dist) on a real config, the README's included; native-i18n/ builds
                          edge-cases.yaml with `nativeI18n: true` against ../native-i18n (iOS simulator, Android JVM tests)
  README.md               the user's guide; its Swift and Kotlin snippets are regions of the e2e tests (src/readme.test.ts)
```

Generated code depends only on its platform's runtime plus, on Kotlin,
kotlinx.serialization, kotlinx.datetime and Ktor client core; the query
helpers also on `MoldaQuery` / `molda-query`; the words of `nativeI18n: true`
also on native-i18n (`NativeI18n` / `nativei18n`), and nothing else does.

## Config

```ts
// native-molda.config.ts
import { defineConfig } from '@turystack/native-molda'
import { pluginKotlin } from '@turystack/native-molda/kotlin'
import { pluginSwift } from '@turystack/native-molda/swift'

export default defineConfig({
  input: { path: '../../apps/api/openapi/customer.json' },
  output: { path: './generated', clean: true },
  filter: { include: { tags: ['Profile'] }, exclude: { operationIds: [] } },
  plugins: [
    pluginSwift({ module: 'CustomerApi', output: 'ios/Sources' }),   // files land in ios/Sources/CustomerApi/
    pluginKotlin({ packageName: 'com.acme.customer.api', output: 'android/src/main/kotlin' }),
  ],
})
```

### Formatters (decided 2026-11-23)

`format` (absent by default: nothing formats) runs commands over the generated sources
after every plugin returned and before anything is written:

```ts
import { defineConfig, ktlint, swiftFormat } from '@turystack/native-molda'

export default defineConfig({
  …,
  format: [swiftFormat(), ktlint()],   // or { name, extensions: ['.swift'], command: ['my-formatter', '--fix'] }
})
```

- A `Formatter` is `{ name, extensions, command, accepts? }`: `command` is the program and its
  first arguments, and the runner appends the absolute paths of the generated files whose extension
  is listed (in sorted order, at most 200 per run of the command). `swiftFormat()` is
  `['xcrun', 'swift-format', 'format', '--in-place']` (Xcode's toolchain), `ktlint()` is
  `['ktlint', '--format']`; both take `command` to replace it.
- `accepts({ code, output })` says whether a run that exited with a code other than 0 still
  formatted its files. Absent (`swiftFormat()`, any formatter of the config's own), only exit 0
  passes. A formatter's job is formatting, not linting: `ktlint --format` exits 1 whenever a
  violation it cannot fix is left (a line over 140 columns, a name its rules dislike), after
  rewriting every file. `ktlint()`'s `accepts` passes that exit 1 when every violation line of its
  plain reporter carries ktlint's `(cannot be auto-corrected)` mark (status
  `LINT_CAN_NOT_BE_AUTOCORRECTED`). A file it cannot parse (`Not a valid Kotlin file`), a rule that
  crashed (`Internal Error`), a bad option, no violation line or any other code still fails, as
  swift-format fails on Swift it cannot parse. `--ignore-autocorrect-failures` is not used: in
  ktlint 1.8.0 it exits 0 on a file it cannot parse too.
- The files are written, header included, into `<output>/.molda-format/` (removed before and after
  each run, never in the manifest), so a formatter reads the configuration it would find above the
  output (`.swift-format`, `.editorconfig`). The command runs in the config's directory. Their
  formatted bytes then go through the normal write: an unchanged file keeps its modification time,
  and the manifest lists the same paths as without a formatter.
- Formatters run in the order listed; each sees the previous one's output.
- A formatter that cannot start, exits with a code its `accepts` does not pass (any code but 0
  without one), ends by a signal, or deletes a file fails the run with
  `The formatter <name> failed: …` (its exit code and the first lines it printed), and nothing is
  written: the previous output stays as it was.
- Determinism: native-molda's own output is byte-stable without `format`; with it, the bytes are the
  formatter's, as stable as the formatter and its version are. `src/format/formatter.test.ts`
  generates twice and compares, with a scripted formatter, with Xcode's swift-format and with
  ktlint (each when installed).
- What the writer refuses (a bad or repeated path, a folder native-molda does not own) is refused
  before a formatter runs or anything is staged; a failed first run removes the folders it made.
- Proven with ktlint 1.8.0 (2026-11-23): over every Kotlin e2e fixture, `ktlint --format` leaves
  only `standard:max-line-length` (two options' KDoc lines and one `pattern` of
  turystack-console.json past 140 columns, text that comes from the document) and exits 1, which `ktlint()` passes; `node e2e/kotlin/run.mjs
  --format` builds the formatted output with warnings as errors and passes every behaviour test,
  and generating twice gives the same bytes. native-molda's own Kotlin is not reshaped to ktlint's style
  (one parameter per line, wrapped supertypes): that is the formatter's job, and the Swift output
  is not reshaped to swift-format's either.

### Generation time (decided 2026-11-23)

`generate` returns `timings`, one `{ phase, name, milliseconds }` per phase in the order it ran:
`config` (only when it loads the config file), `parse` (reading the document and bundling its
references), `model` (the neutral model), one `plugin` per plugin listed (named by the plugin; a
preset, `pluginSwift()`, is one), one `format` per formatter (named by it) and `write`, plus
`milliseconds` for the whole run, each to a tenth of a millisecond. `native-molda generate` prints them
on a second line after its summary:
`  config 210.4 ms · parse 9.1 ms · model 14.0 ms · native-molda/swift 22.7 ms · native-molda/kotlin 18.3 ms · write 6.2 ms · total 271.9 ms`.
The Swift and the Kotlin e2e gates write every fixture's timings to
`e2e/<platform>/.work/generation-times.json` and fail before building when one fixture's total
passes the budget, `GENERATION_BUDGET_MILLISECONDS` in `e2e/fixtures.mjs` (10 000 ms, about fifty
times what the biggest fixture, `turystack-console.json`, takes on the author's machine, so only a
real slowdown trips it; `MOLDA_GENERATION_BUDGET_MILLISECONDS` replaces it for one run).

### Presets

`pluginSwift` / `pluginKotlin` are presets of the four per-platform plugins
(types, validation, client and, unless `query: false`, the query helpers of
"State (phase 2)"), plus the native-ui options when `nativeUI: true` ("Enum
labels and native-ui options") and the words through native-i18n when
`nativeI18n: true` ("Words through native-i18n"); each plugin can also be
listed alone. The Swift
plugin adds `<module>/` to its `output`. Both take `facade` (the client's type
name); without it both use the model's `facadeName`, so iOS and Android
construct the same `CustomerApi`.

## Neutral model (`src/model`)

```ts
type MoldaDocument = {
  title: string
  version: string
  servers: string[]
  schemas: NamedSchema[]          // every schema with a name: components + named inline ones, sorted by name
  operations: Operation[]         // sorted by tag, then id
  tags: Tag[]                     // { name, identifier (camelCase), typeName (`PetApi`), description }
  facadeName: string              // the client facade's default name: PascalCase(title) + `Api` (`Acme · console` → `AcmeConsoleApi`)
}

type NamedSchema = {
  name: string; schema: Schema; description?: string; deprecated?: boolean
  requestName?: string            // `<Name>Request` when the client sends a shape of its own (below)
  reachedByRequest?: boolean      // true when a request body reaches it (below); absent means no request sends it
  labelNamespace?: string         // an enum's i18n namespace: the identifier of its owning tag ("Enum labels")
}

type Schema = (
  | { kind: 'string'; format?: StringFormat; minLength?: number; maxLength?: number; pattern?: string }
  | { kind: 'integer'; format: 'int32' | 'int64'; minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number; multipleOf?: number }
  | { kind: 'number'; format: 'float' | 'double' | 'decimal'; minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number; multipleOf?: number }
  | { kind: 'boolean' }
  | { kind: 'enum'; valueType: 'string' | 'integer'; values: (string | number)[]; cases: EnumCase[]; fallback?: string | number }
  | { kind: 'array'; items: Schema; minItems?: number; maxItems?: number; uniqueItems?: boolean }
  | { kind: 'map'; values: Schema }
  | { kind: 'object'; properties: Property[] }
  | { kind: 'union'; variants: UnionVariant[]; discriminator?: { property: string; mapping: { value: string; schema: string }[] } }
  | { kind: 'ref'; name: string }
  | { kind: 'unknown' }
) & { nullable?: boolean; default?: unknown; description?: string; deprecated?: boolean }

type StringFormat = 'date' | 'date-time' | 'uuid' | 'uri' | 'email' | 'byte' | 'binary' | 'decimal' | 'duration' | 'ipv4' | 'ipv6'

type EnumCase = { value: string | number; name: string }      // name: the camelCase base (rules below)
type UnionVariant = { name: string; schema: Schema }          // name: the camelCase base (rules below)

type Property = {
  wireName: string                // as on the wire: `birth_date`
  name: string                    // identifier: `birthDate` (camelCase, never abbreviated)
  required: boolean
  readOnly: boolean
  writeOnly: boolean
  schema: Schema
}

type Operation = {
  id: string                      // unique; from operationId, else `<method>_<path>`; collision → build error
  name: string                    // camelCase function name inside its tag: `getConsoleRoles` → `getConsoleRoles`
  tag: string                     // first tag, else 'default'
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
  path: string                    // `/api/v1/console/roles/{roleId}`
  summary?: string; description?: string; deprecated?: boolean
  parameters: Parameter[]         // path, query, header (cookie ignored)
  body?: { contentType: 'json' | 'multipart' | 'form' | 'binary'; mediaType: string; required: boolean; schema: Schema }   // precedence json > multipart > form > binary
  responses: Response[]           // every documented status, `default` as status 'default'
  success: Response | undefined   // the lowest 2xx: the body the call returns
  successStatuses: number[]       // every documented 2xx, ascending; never a 3xx
  errorCodes: string[]            // catalogue codes the document declares for this operation (allOf code enum / x-error-codes)
  errorCodeType?: { name: string; cases: EnumCase[]; labelNamespace: string }   // `<Operation>ErrorCode`, when errorCodes is not empty; namespace = its tag's identifier
  pagination?: Pagination         // x-pagination, resolved (below)
  extensions: Record<string, unknown>   // every other x-* of the operation (x-impact, x-can)
}

type Parameter = { location: 'path' | 'query' | 'header'; wireName: string; name: string; required: boolean; schema: Schema }
type Pagination = {
  mode: 'cursor'; items: string; cursor: string   // as the extension writes them (wire names)
  cursorParameter: string         // Parameter.name of the optional query parameter named `cursor`
  itemsPath: PaginationStep[]     // success body → its items (one property)
  nextCursorPath: PaginationStep[]   // success body → the next cursor
}
type PaginationStep =
  | { kind: 'property'; schema: string; wireName: string }   // a property of the named object `schema`
  | { kind: 'variant'; schema: string; variant: string }     // the case `variant` of the named union `schema`
type Response = { status: number | 'default'; contentType?: string; schema?: Schema }
```

Rules the builder owns, so both platforms agree:

- **Names.** A component keeps its name (PascalCase). An inline object or enum
  gets a deterministic name from where it sits: `<Parent><Property>`
  (`Dog.breed` → `DogBreed`), `<Operation>Body`, `<Operation>Response`,
  `<Operation><Parameter>`. Two different schemas claiming one name is a
  build error naming both places. Identifiers are camelCase from the wire
  name, never abbreviated; platform reserved words are escaped by the plugin.
- **`allOf`** of objects is flattened into one object. An `allOf` that only
  narrows a property (`Exception` + `code` enum) yields the referenced schema
  and records the codes in `errorCodes`.
- **Nullability.** 3.0 `nullable: true`, 3.1 `type: [x, 'null']` and a
  `oneOf/anyOf` with a `null` branch all become `nullable: true`.
- **`const`** becomes a one-value enum.
- **Unknown values.** Every enum and every discriminated union is open:
  platforms generate an `unknown` case carrying the raw value. `x-fallback`
  fills `fallback`.
- **Filter** (`include`/`exclude` by tag, operationId, path, method; any
  listed value matches) applies before naming; schemas no remaining operation
  reaches are always dropped.
- **More names**: an array or map hands its slot to its item or value
  (`<Name>Item`, `<Name>Value` for components); inline union variants are
  `<Union>Variant<N>`; non-success responses `<Operation>Response<Status>` /
  `<Operation>ResponseDefault`. `Operation.name` is `camelCase(id)`; the
  fallback id is `<method>_<path words>`. Two names collapsing to one
  identifier are a build error.
- **Defaults**: `integer` without format is `int64`, `number` without format
  is `double`; unknown string formats are dropped (`type: string, format:
  decimal` is kept: Swift `Decimal` through `DecimalStringFormat`, Kotlin
  `BigDecimal` through `BigDecimalStringSerializer`, a JSON string on the
  wire); an object with no properties is a map. `nullable` and `default` of an
  inline schema sit on the `ref` that uses it. `head`, `options`, `trace` are
  ignored. `errorCodes` come only from error responses (4xx, 5xx, `default`)
  and `x-error-codes`.
- **Discriminator mapping**: the explicit mapping, then each referenced
  variant it leaves out by its component name, then each inline variant by the
  `const`/`enum` values of its own discriminator property.
- **Pagination** (decided 2026-11-22): `x-pagination` is resolved once every
  schema is built, so both platforms walk one path. The cursor is sent in the
  optional query parameter whose wire name is `cursor` (a string with no
  format); the items are the success body's list property `items`; the next
  cursor is the body's own property `cursor`, else that property inside one of
  the body's properties, the first in order: an object, or the one variant of
  a union that carries it. The nestjs contract (`contractDocument`) writes it
  as `meta.next_cursor` in the cursor variant of its page-or-cursor union, the
  component `PaginationMeta` discriminated by `mode` (`fixtures/turystack-console.json`,
  refreshed 2026-11-23): `meta` → `cursor` → `next_cursor`. Anything else is a
  build error at `<operation>/x-pagination`.

### Derived names (decided 2026-11-22)

The model owns every name a platform would otherwise invent; a platform only
applies its casing (Swift keeps the camelCase base for cases, Kotlin puts the
first letter in capitals: `available` → `Available`) and escapes its keywords
(Swift backticks, Kotlin backticks). `e2e/parity` proves it.

- **Enum cases** (`EnumSchema.cases`, `Operation.errorCodeType.cases`): a
  string value is camelCase (`console:member.invite` → `consoleMemberInvite`);
  a name that would open with a digit gets `value` in front (the integer `1`
  and the string `"1"` → `value1`, `-1` → `valueMinus1`, `2fa` → `value2fa`);
  a value with no letter or digit is `value<position>`; a name an open enum
  already uses on either platform (`unknown`, `fallback`, `rawValue`, `raw`,
  `isKnown`, `resolved`, `knownCases`, `knownRawValues`, `serializer`,
  `companion`, and the labels' `labelKey`, `label`, `option`, `options`) gets
  `Value` after it until it is free (`unknownValue`, `raw` →
  `rawValueValue`); a name an earlier value took gets its 1-based position
  after it (`a-b`, `a_b` → `aB`, `aB2`).
- **Union cases** (`UnionVariant.name`): a reference is its schema's name in
  camelCase without the union's name in front when the rest opens a word
  (`PetCat` in `Pet` → `cat`, `PaymentVariant1` in `Payment` → `variant1`,
  `Cat` → `cat`); any other variant (an inline scalar or list) is
  `variant<position>`, the words of `<Union>Variant<N>`; `unknown`,
  `serializer`, `companion` get `Value`; a repeat gets its position.
- **Request shapes** (`NamedSchema.requestName`): a schema a request body
  reaches (through references, items, map values, variants and properties that
  are not readOnly) gets `<Name>Request` when it is an object with a readOnly
  property or a required writeOnly one, or when its request side refers to a
  schema that has one (to a fixed point; an alias `Pets = [Pet]` gets
  `PetsRequest = [PetRequest]`). `<Name>` is the server's shape (writeOnly
  properties optional, a response leaves them out); `<Name>Request` the
  client's (no readOnly property, writeOnly ones as declared).
- **Type names**: `Tag.typeName` is `PascalCase(identifier) + Api`;
  `errorCodeType.name` is `PascalCase(operation.name) + ErrorCode`;
  `facadeName` is `PascalCase(title) + Api`. Schemas, request shapes, tag APIs
  and error-code enums share one namespace: a collision is a build error
  naming both. The facade joins it in `declaredTypeNames(document, facade)`
  (`src/model/derived-names.ts`), which both platforms call with their
  `facade` option: a facade named like another type fails the same way on
  both (`the schema Pet and the client facade Pet would both be the type Pet`).
  A platform adds only its own keyword check.
- **Reached by a request** (`NamedSchema.reachedByRequest`, decided
  2026-11-22): the same walk as request shapes (references, items, map
  values, variants, properties that are not readOnly). A platform reads it to
  make an optional nullable property of a sent shape a `Field`; no plugin
  walks the schemas itself.
- **Build warnings** go to `generate`'s logger (`BuildDocumentOptions.warn`),
  once each: an inline union variant whose discriminator property has no
  `const`/`enum` is built, but no value selects it, so an answer of that shape
  decodes as the union's `unknown`.

## Runtime contract

The same names on both platforms (Swift / Kotlin):

| Piece | Swift (`MoldaRuntime`) | Kotlin (`molda-runtime`) |
|---|---|---|
| Validation issue | `struct ValidationIssue { path: [String]; code: String; params: [String: String] }`, plus `dottedPath` and `messageKey` (computed, not part of equality) | `data class ValidationIssue(path: List<String>, code: String, params: Map<String, String>)`, the same two in its body |
| Issues by field | `issues.issues(for: "total.currency")`, `issues.byField`, `issues.only(["total"])`; `ValidationResult.issues(for:)` | `issues.issuesFor("total.currency")` (`for` is a Kotlin keyword), `issues.byField`, `issues.only(listOf("total"))`; `ValidationResult.issuesFor` |
| Issue codes | Zod's: `too_small`, `too_big`, `invalid_format`, `invalid_value`, `invalid_type`, `not_multiple_of`, `unrecognized_keys`, `custom` | same |
| Validating a value | `protocol Validatable { func validate(into: inout ValidationContext) }` | `interface Validatable { fun validate(context: ValidationContext) }` |
| Rule helpers | `ValidationContext.string(_:at:minLength:maxLength:pattern:format:)`, `.number`, `.integer`, `.array`, `.nested` | same names |
| Result | `Validation.safeParse(value) -> ValidationResult` (`.success(value)` / `.failure([ValidationIssue])`), `parse` throws `ValidationError`; `safeParse(value, only: [paths])` / `parse(value, only:)` judge one step of a form | `Validation.safeParse(value): ValidationResult`, `parse` throws `ValidationException`; `safeParse(value, only = listOf(…))`, `parse(value, only = …)` |
| Open enum | `protocol OpenEnum: RawRepresentable, Codable` with `case unknown(String)` pattern, `resolved`, `isKnown`, `labelKey` (generated), `label(words)`, `option`, `init?(optionId:)` | `interface OpenEnum` + `KSerializer` keeping `Unknown(raw)`; `labelKey` (generated; `OpenEnumUnknown` gives the neutral one), `label(words)`, `option`; `Serializer.fromOptionId(id)` (the native-ui plugin adds `<Enum>.fromOptionId`) |
| Enum labels | `OpenEnumLabel.unknownKey` (`molda.enums.unknown`) | `OpenEnumLabel.UNKNOWN_KEY` |
| Picker option | `struct EnumOption<Value: OpenEnum> { id, labelKey, value; label(words) }`, `protocol EnumOptions { static var options }` + `options(including:)` | `data class EnumOption<T>(id, labelKey, value)`, `List<EnumOption<T>>.including(value)` |
| Transfer progress | `struct TransferProgress { direction: .upload/.download, completedBytes, totalBytes?, fractionCompleted? }`, `typealias TransferProgressHandler = @Sendable (TransferProgress) -> Void`, `HTTPRequest.progress` | `data class TransferProgress(direction: Upload/Download, completedBytes, totalBytes?)` + `fractionCompleted`, `typealias TransferProgressHandler = (TransferProgress) -> Unit`, `HttpRequest.progress` |
| PATCH field | `enum Field<T> { case absent, null, value(T) }`, Codable that omits `absent` | `sealed interface Field<out T> { Absent; Null; Value(value) }` + serializer |
| Calendar date | `struct CalendarDate` (`yyyy-MM-dd`) | `kotlinx.datetime.LocalDate` |
| Bytes (`byte`, `binary`) | `Data`, through `Base64Format` in JSON | `ByteArray`, through `Base64ByteArraySerializer` in JSON |
| Date-time | `Date` (ISO 8601 with and without fractional seconds) | `kotlinx.datetime.Instant` |
| Error | `ApiError: Error` with `status`, `code` (catalogue, optional), `message`, `fieldErrors: [FieldError]`, `metadata: [String: JSONValue]`, `retryAfter: Duration?`; `MoldaError` = `.api(ApiError)`, `.network(underlying)`, `.decoding(underlying)`, `.validation([ValidationIssue])`, `.cancelled` | `ApiException` (same fields), sealed `MoldaException` with the same cases |
| Expected vs not | `error.isUnexpected` — not a 4xx | same |
| Background upload | `BackgroundUploader(identifier:policy:sign:)` over a background `URLSession`; `SignedUpload`, `UploadPolicy`, `UploadAttemptOutcome`, `UploadDecision`, `UploadFailure`, `UploadState` | `BackgroundUploader(context, policy, sign)` over WorkManager (`molda-upload-android`); the same types and `UploadRunner` in `molda-runtime` |
| Transport | `protocol HTTPTransport { func send(_ request: HTTPRequest) async throws -> HTTPResponse }`, default `URLSessionTransport` | `fun interface HttpTransport { suspend fun send(request: HttpRequest): HttpResponse }`, default Ktor-based |
| Middleware | `protocol Middleware { func intercept(_ request: HTTPRequest, next: …) async throws -> HTTPResponse }`; built in: `BearerAuthMiddleware` (token provider + single-flight refresh on 401), `LocaleMiddleware` (`accept-language`), `RetryMiddleware` (idempotent methods, network failure or 5xx or 408/429 with `Retry-After` ≤ 5 s, one retry), `RequestIdMiddleware` | same |
| Token provider | `protocol BearerTokenProvider { token() async -> String?; refreshToken() async throws -> String? }`, read by `BearerAuthMiddleware(provider:)` and `RealtimeAuthorization.token(_:)` | `interface BearerTokenProvider { suspend token(); suspend refreshToken() }` (added 2026-12-20), `BearerAuthMiddleware(provider)` beside the two-lambda constructor, `RealtimeAuthorization.token(provider)` |
| Idempotency key | `HTTPRequest.newIdempotencyKey()` (a lowercase UUID), `HTTPRequest.idempotencyKeyHeader` (`Idempotency-Key`) | `HttpRequest.newIdempotencyKey()`, `HttpRequest.IDEMPOTENCY_KEY_HEADER` (`idempotency-key`, the lowercase every Kotlin header is kept in) |
| Logging | `LoggingMiddleware(includeHeaders: false, includeBodies: false, redactedKeys: [], log: (HTTPLogRecord) -> Void)`; `HTTPLogRecord` (`method`, `path`, `status`, `outcome`, `duration`, `requestId`, `requestHeaders`, `responseHeaders`, `requestBody`, `responseBody`, `line`); `LogRedaction.isSensitive(key:in:extra:)`, `.redact(json:in:extra:)`, `.redact(text:)`, `.mask`, `LogRedaction.Side` (`request`, `response`) | `LoggingMiddleware(includeHeaders = false, includeBodies = false, redactedKeys = emptySet(), timeSource, log)`; `HttpLogRecord`, same fields; `LogRedaction.isSensitive(key, side, extra)`, `.redact(element, side, extra)`, `.redactText(text)`, `.MASK`, `LogRedaction.Side` (`Request`, `Response`) |
| Path template | `HTTPRequest.pathTemplate: String?` (`/pets/{petId}`), set by every generated call whose path has parameters | `HttpRequest.pathTemplate: String?` |
| Client configuration | `ClientConfiguration(baseURL:, transport:, middlewares:, timeout: 10 s, validateRequests: false)`; a call's own `HTTPRequest.timeout` replaces `timeout` | same (`HttpRequest.timeout`) |
| Form bodies | `MultipartFormData` (RFC 7578: text, file and JSON parts), `FormURLEncodedBody` | `MultipartFormData`, `FormUrlEncodedBody` (same rules, proved by `conformance/form.json`) |
| Query string | list repeats its key (`ids=a&ids=b`), `null` → `null`, absent left out | same |
| Empty answer | 204/205/304 or empty body → `Void` / `Unit` | same |
| JSON | snake_case on the wire through explicit keys (no global strategy); unknown keys ignored on decode; absent optional fields omitted on encode; a required nullable property is written as `null`; a missing nullable key reads as `null`; `/` never escaped (`MoldaJSON.encoder()`, `.withoutEscapingSlashes`; `MoldaJSON.decoder()` for an app's own payloads) | same (`MoldaJson` writes nulls, `explicitNulls = true`; an absent optional carries `@EncodeDefault(NEVER)`; `HttpClient` reads through `lenientDecoding`, and an app decodes its own payloads with `MoldaDecodingJson`, the same; `MoldaJson` itself is strict on a missing required nullable key) |

### Behaviour both runtimes share (decided 2026-11-22)

These are proved by `native-molda/conformance/*.json`, cases both runtimes' tests
read; a runtime that disagrees fails its own build.

- **Issue params** are strings: numbers spelled like JavaScript (`3`, `2.5`),
  booleans `"true"`/`"false"`, lists joined by `|`. Integers report
  `origin: number`, as Zod does. String length counts UTF-16 units.
- **Format names** in `invalid_format` are Zod 4's: `email`, `uuid`, `url`,
  `date`, `datetime`; a pattern is `format: "regex"` plus `pattern`. `uuid`
  is Zod's strict RFC 9562 check. `ipv4`, `ipv6`, `duration`, `byte` and
  `binary` have no check yet.
- **Unique items**: a repeat is `custom` with `origin: array`,
  `check: unique_items`, at the repeated item's index.
- **Unknown enum value** under validation: `invalid_value` with `values`.
- **Date-time** is written in UTC with milliseconds (`2026-01-01T10:00:00.000Z`)
  and read with or without fractions, `Z` or an offset.
- **Query**: a list repeats its key, `nil`/`null` is `name=null`, an absent
  parameter is not written, everything but RFC 3986 unreserved characters is
  percent-encoded (a space is `%20`); numbers are plain digits (`1.0` → `1`).
- **Success**: any 2xx. The generated call passes `Operation.successStatuses`
  (every documented 2xx, never a 3xx), so a documented 303 is an API error
  on both platforms. The body is read as the lowest 2xx's schema. An empty
  body is `Void`/`Unit` (or `nil` for a nullable type); for any other type it
  is a decoding error.
- **Defaults are sent**: a property whose schema has a `default` takes it when
  the app sets nothing, and the request writes it spelled out (Swift's
  memberwise `init` default, Kotlin's constructor default with
  `encodeDefaults = true`); a decoded answer missing the key reads the
  default too. The exception is an optional nullable property in a shape the
  client sends: it is a `Field`, starts `absent`, and absent is never written,
  default or not.
- **Construction**: a required property has no default in the Swift `init` or
  the Kotlin constructor, nullable or not (the caller says `nil`/`null`); an
  optional one defaults to its schema default, else `nil`/`null`/`absent`.
- **Error-code enums** (`<Operation>ErrorCode`) are top-level types on both
  platforms, beside the tag APIs.
- **Decimals** are written in their shortest plain digits, as Swift's
  `Decimal` keeps them: `12.30` → `12.3`, `1E+3` → `1000`, `0.000` → `0`, in
  JSON (a number for `type: number`, a string for `type: string`), a query and
  a form alike.
- **Forms**: a url-encoded body follows the query's rules (a list repeats its
  name, everything but RFC 3986 unreserved characters percent-encoded) except
  that `null` and absent add nothing. A multipart body is RFC 7578 with CRLF
  line ends: a text part per scalar (written as a query writes it), one part
  per element of a list, a file part (`filename` = the wire name,
  `application/octet-stream`) for bytes, a JSON part (`application/json`) for
  anything else; a quote, CR or LF in a name is percent-encoded.
- **Retry**: one retry, only for idempotent requests (GET, PUT, DELETE, or
  marked), on a network failure, a 5xx, a 408 or a 429, after `Retry-After`
  or 1000 ms; a `Retry-After` over 5 s means no retry. Never on
  cancellation. (The web's `shouldRetry` / `retryDelay`.)
- **Idempotency key** (decided 2026-12-20): an operation that declares an `Idempotency-Key`
  header parameter (the name in any case) is idempotent: the generated call sets `isIdempotent`
  (`isIdempotentOperation` in `src/model/types.ts`, so `RetryMiddleware` may send a POST or PATCH
  again). When the header is a plain, non-nullable string (`Operation.idempotencyKey.generated`)
  the builder makes the parameter optional whatever `required` says, and the call writes the
  caller's key or `newIdempotencyKey()`, made once per call before the middlewares run: every
  retry of the call (`RetryMiddleware`, a 401's resend) carries the same key. A header of
  another shape (a format, nullable, a `$ref`) stays the caller's to fill, still idempotent. A
  later send of the same write (an `Outbox`) passes its own key every time. The mutation helper
  takes the key as a parameter like any header (`createOrderMutation(idempotencyKey:)`): given
  one, every `perform` of that mutation sends it, so an app leaves it `nil`/`null` (a new key per
  send) unless it makes the helper per send. Proved by the e2e
  `aWriteWithAnIdempotencyKeyIsRetriedWithTheSameKey` on both platforms (`createOrder` of
  `fixtures/edge-cases.yaml`).
- **Bearer**: a request with its own `authorization` passes through; a 401
  refreshes once for every concurrent 401 (single flight); a late 401 reuses a
  token already refreshed; the retry's own 401, or a failed refresh, returns
  the original 401.
- **Timeout** per attempt, 10 s, reported as a network failure; a call that
  moves a file may set its own ("A call's own timeout" below).
- **`isUnexpected`**: an API error that is not a 4xx, a network failure, a
  decoding failure. A client-side validation failure and a cancellation are
  not unexpected. Kotlin rethrows `CancellationException` (no `cancelled`
  case); Swift has `MoldaError.cancelled`.
- **`FieldError.path`** is the dotted string the server writes (an array path
  reads as dotted text; an entry without code is `custom`; entries that are not
  objects are skipped). An error body without a message reads `HTTP <status>`.
- **Issue origin**: `invalid_format` carries `origin: string`,
  `not_multiple_of` carries `origin: number`.
- **Date-time**: digits below the millisecond are cut, not rounded; seconds
  are required. UUID *decoding* accepts any 8-4-4-4-12 hex; only validation
  is strict.
- **`validateRequests`** defaults to `false` on both platforms (opt-in).
- Kotlin date-time properties use `InstantSerializer`, never kotlinx's default.
- **Bytes** (decided 2026-11-22): `format: byte` and `format: binary` are
  bytes on both platforms (Swift `Data`, Kotlin `ByteArray`). In JSON they are
  standard base64 (RFC 4648 section 4) with `=` padding, read as strictly as
  Swift's `Data(base64Encoded:)`: no URL-safe alphabet, no missing padding, no
  line break. In a query, a header, a path or a url-encoded form they are the
  same base64 text, percent-encoded; in multipart a file part; a whole binary
  body is the raw bytes. Neither has a validation rule (`conformance/bytes.json`,
  and `bytes` values in `query.json` and `form.json`).
- **JSON text** never escapes `/` on either platform (`"a/b"`), as the web's
  `JSON.stringify`.
- **Message keys** (decided 2026-11-22, `conformance/messages.json`): an
  issue's `messageKey` is the key react-i18n's `transfer.rowError(code)`
  reads (`react-i18n/src/component-messages/component-messages.en.ts`, `ROW_ERRORS_EN`), so
  one set of words serves the web and the app. It is the code for
  `too_small`, `too_big`, `invalid_type`, `invalid_value` and
  `not_multiple_of`. For `invalid_format` it is the format's own key:
  `invalid_email`, `invalid_url`, `invalid_uuid`, `invalid_date`,
  `invalid_datetime`, else `invalid_format` (a `regex`, a format with no
  words of its own). Any other code (`custom`, `unrecognized_keys`) is
  `invalid`. react-i18n has no Zod-issue map of its own, and its row words
  take no params; the params stay on the issue for an app whose words use
  them.
- **Field paths** (`conformance/fields.json`): a field is its dotted wire path
  (`total.currency`, `lines.0.sku`; `""` is the value itself).
  `issues(for:)` keeps that path exactly; `only` keeps every issue at or under
  one of its paths (`total` keeps `total.currency`, never `totalCount`; `""`
  keeps everything); `byField` groups by path. `safeParse(value, only:)` runs
  every rule and keeps those issues, Zod's `pick(…).safeParse` for a step of
  a form. A required property cannot be missing from a value of its type, so
  judging a subset needs no `Partial` type.
- **Progress** (decided 2026-11-22): `HTTPRequest.progress` travels through
  the middlewares to the transport unchanged. With a handler set,
  `URLSessionTransport` passes a task delegate to `URLSession.data(for:delegate:)`:
  `didSendBodyData` reports the upload, the task's `countOfBytesReceived`
  (observed from `didCreateTask`) the download, and one last report comes when
  the answer is whole; nothing is told after the call returns or throws (a
  late KVO callback is dropped). (Reading `bytes(for:)` byte by byte was
  measured 18 times slower on a 32 MiB answer.) `KtorHttpTransport` hands the
  handler to Ktor's `onUpload` / `onDownload` (its default `BodyProgress`
  plugin). On both, `totalBytes` is the `Content-Length`, `nil`/`null`
  without one (tested on both without one), the last download report carries
  every byte read, and `fractionCompleted` never passes 1 (a compressed answer
  can read more than its length). A handler runs on the transport's thread. A
  custom transport reads `request.progress` itself. `ClientConfiguration.timeout`
  bounds each attempt, the whole transfer included; a call that moves a file
  takes its own (`timeout:`, "Files and progress"). A retry sends the body
  again, so its progress starts again from 0.
- **A call's own timeout** (decided 2026-11-22): `HTTPRequest.timeout` / `HttpRequest.timeout`
  is the call's own; `nil`/`null` takes `ClientConfiguration.timeout`. The
  client fills it before the middlewares run, so every attempt (a retry is
  another) and the transport see the one that applies (`URLSessionTransport`
  also sets `timeoutInterval` from it); an attempt longer than it is a network
  failure (`URLError(.timedOut)`, `RequestTimeoutException`).
- **Logging** (decided 2026-11-23, `conformance/logging.json`): `LoggingMiddleware` hands
  `log` one record per call that passes it (placed before `RetryMiddleware`, one per call; after
  it, one per attempt), after the answer or the failure, and passes both on unchanged.
  - The record holds the method, the path (`pathTemplate`, else `path` through the text rule
    below; the query string never), the status (`nil`/`null` without an
    answer), the outcome (`response`, `networkFailure`, `cancelled`), the duration (monotonic,
    whole milliseconds in `line`) and the request id (`x-request-id` of the request, else of the
    answer).
  - `line` is `GET /pets/{petId} 200 12 ms`, then ` request-id=<id>` when there is one; without
    an answer the status is `network-failure` or `cancelled`.
  - Headers are in the record only with `includeHeaders`, bodies only with `includeBodies`:
    names in lowercase, the value of a sensitive name replaced by `[REDACTED]`, any other value
    written through the text rule below; Kotlin adds the body's content type when no header sets
    one, as Swift's request carries it. A JSON body (a content type containing `json`, read as
    JSON) is written back as JSON with every sensitive key's value replaced by `[REDACTED]` and
    every other string value written through the text rule, at any depth; any other body
    (a form included: it is never decoded) is `[<n> bytes]`; an empty one is absent.
  - A key is sensitive when, lowercased and without `-` and `_`, it is one of
    `authorization`, `proxyauthorization`, `cookie`, `setcookie`, `apikey`, `xapikey`, `otp`,
    `pin`, `cvv`, `cvc`, or contains `token` (`id_token` included), `secret` (`client_secret`),
    `password`, `passwd`, `passcode`, `credential`, `verifier` or `assertion`, or is one of the
    app's `redactedKeys` (read the same way). In what the request carries
    (its headers and body) `code` and `state` are sensitive too: OAuth's single-use
    authorization code (`POST auth/token`) and the state that travels with it. In the answer
    they are not: there `code` is the catalogue code an error is matched by, and it stays
    readable. `LogRedaction.isSensitive` takes the side (`request`, `response`).
  - The text rule (`LogRedaction.redact(text:)` / `redactText`), for every header value, JSON
    string and path that reaches the record: every query value is masked (after each `?`, up to
    a space, `#`, `"`, `'`, `<` or `>`, each `name=value` separated by `&` becomes
    `name=[REDACTED]`; a name without a value stays), so a `Location` with `?code=…&state=…`, a
    presigned URL's `X-Amz-Signature` or a `?token=` link never reaches a log. Contact data is
    not masked: an email or a phone outside a query is written as it stands (the email-value
    rule left both platforms on 2026-12-06). Both platforms use the same pattern, with Unicode
    whitespace.
  - Nothing else of the request is read: a query value and a body without `includeBodies`
    never reach the record, nor a path parameter's value in a generated call (it has its
    template). A hand-built request without `pathTemplate` logs its path through the text
    rule (its query values masked; an email segment or any other id as it is).
  - The masking is a list of secrets: with `includeBodies`, any other field is logged as it is
    unless its key is in `redactedKeys`. Bodies are off by default for that reason. Both platforms write the same JSON, not the same bytes (key order).

## Generated surface

```swift
let api = CustomerApi(configuration: .init(baseURL: url, middlewares: [LocaleMiddleware { "pt-BR" }]))   // facadeName
let profile = try await api.profile.getCustomerProfile()          // tag namespace → operation
do { try await api.pet.createPet(body: cat) }
catch let MoldaError.api(error) where error.code == "pet.sold" { … }
switch pet.status { case .available, .pending, .sold: …; case .unknown(let raw): … }
let result = Validation.safeParse(cat)                              // issues with path + Zod code
```

```kotlin
val api = CustomerApi(ClientConfiguration(baseUrl = url, middlewares = listOf(LocaleMiddleware { "pt-BR" })))
val profile = api.profile.getCustomerProfile()
when (pet.status) { PetStatus.Available, PetStatus.Pending, PetStatus.Sold -> …; is PetStatus.Unknown -> … }
```

## Gates (every phase)

- TypeScript: `tsc --noEmit`, Biome, Vitest by explicit path.
- Each fixture is generated, then `swift build && swift test` and
  `./gradlew test` run against it, with behaviour tests: validation issues,
  an unknown enum and an unknown discriminator decode without throwing, a 422
  reaches the app as `ApiError` with its catalogue code, the query string,
  PATCH `absent`/`null`, retry and refresh. `fixtures/parity.yaml` runs the
  same scenarios on both platforms.
- `node e2e/parity/run.mjs` generates every fixture of `e2e/fixtures.mjs`
  (each platform's own included) for both platforms, reads the public surface
  back out of the generated code (types; per object its properties and wire
  names; per enum its cases and raw values; per union its cases; the facade
  and its tags; per union the discriminator values of each case; per tag API
  its methods, their parameters with their types, return types and success
  statuses; per tag API its query helpers, each with its kind, parameters,
  return type, key path and key parameter wire names and a write's default
  `invalidates`; per object property its type; per union case its payload type;
  per alias its target; per enum each case's label key and, with `nativeUI`
  on, its options as [id, label key, case]; with `nativeI18n` on, the enums
  that get words and `ValidationIssue.message`; per method its timeout and
  progress arguments; every deprecated type, property,
  method and helper by name), holds the Swift surface against the model, and
  asserts Swift == Kotlin after removing only casing, escaping and type
  spelling (`[Pet]` ≡ `List<Pet>`, `Int64` ≡ `Long`, `Decimal` ≡ `BigDecimal`,
  `CalendarDate` ≡ `LocalDate`, `Date` ≡ `Instant`, `Data` ≡ `ByteArray`,
  `JSONValue` ≡ `JsonElement`, optional ≡ nullable, `Field<T>` ≡ `Field<T>`,
  serializer annotations and defaults dropped, aliases read through).
- `node e2e/native-i18n/run.mjs` builds the `nativeI18n: true` output against
  native-i18n on both platforms ("Words through native-i18n").
- `pnpm build && node e2e/cli/run.mjs` runs `dist/cli.js` from a project that
  imports `@turystack/native-molda`: a config generating `fixtures/cats.yaml` for both
  platforms, the README's `native-molda.config.ts` (typechecked, then run), and two
  broken configs that must exit 1 with one line each.
- `src/readme.test.ts` holds every Swift and Kotlin snippet of `README.md` to
  a `README:begin`/`README:end` region of the e2e behaviour tests.
- Generation time: the Swift and the Kotlin gates record every fixture's timings
  in `.work/generation-times.json` and fail before building when one passes
  `GENERATION_BUDGET_MILLISECONDS` ("Generation time").
- Formatters: `src/format/formatter.test.ts` runs a scripted formatter (any
  command, ktlint's exit 1 included), Xcode's swift-format when `xcrun --find
  swift-format` answers and ktlint when `ktlint --version` answers;
  `node e2e/swift/run.mjs --format` and `node e2e/kotlin/run.mjs --format` build
  and test every fixture after swift-format and ktlint.
- A negative control per gate: a deliberately broken fixture must fail it.

## Enum labels and native-ui options (decided 2026-11-22)

**Label keys.** Every generated enum, named or `<Operation>ErrorCode`, has
`labelKey` on each value: `<namespace>.enums.<TypeName>.<case>`, built by
`src/model/labels.ts` (`enumLabelKey`, `enumLabels`), so both platforms write
the same text and `e2e/parity` compares it.

- `namespace` is `NamedSchema.labelNamespace`: the identifier of the tag of
  the first operation, in the model's order (tag, then id, by code point),
  whose parameters, body or responses reach the enum through references,
  items, map values, variants and every property. An error-code enum's is its
  operation's tag. It moves only if an operation of a tag sorted earlier
  starts to reach the enum, when the owning tag's operations stop reaching it,
  or when that tag is renamed or removed; the app's words then move with it.
  An untagged operation's tag is `default`, so its enums are
  `default.enums.…`; `default` is also the fallback of an enum no operation
  reaches, which cannot be generated (unreached schemas are dropped).
- `case` is the model's case name (`EnumCase.name`), never the raw value: a
  wire value may hold `.` or `:` (`console:member.invite`), which nested
  message files (use-intl on the web) read as more levels.
- A value the build does not know has the one neutral key
  `molda.enums.unknown`, whatever its enum. `resolved` (the `x-fallback`)
  is a known value with its own key.
- `value.label(words)` takes the app's `(String) -> String?` (a string
  catalogue, a dictionary, a remote catalogue, native-i18n's `TuryWords`) and
  reads `words(labelKey)`, else the raw value as text; an unknown value reads
  the neutral words, else its raw value. Proved by `conformance/labels.json`,
  which both end-to-end gates read against the generated EdgeCases and Parity
  clients. With `nativeI18n: true` the module also gets `label` with no
  argument, read through native-i18n ("Words through native-i18n").

**native-ui options** (`pluginSwiftNativeUI`, `pluginKotlinNativeUI`; off by
default; `nativeUI: true` on the presets). native-ui's pickers take concrete
option types with an `id: String` and a `label: String`, and no protocol:
`TurySelectOption(id:label:…)` / `SelectOption(id, label, …)` (Select),
`TurySegmentOption` / `SegmentOption` (SegmentedControl, two to five),
`TuryChipGroupOption` / `ChipGroupOption` (ChipGroup); the selection is the
option's `id`. Badge takes a `label` string and a tone. So the generated code
never imports native-ui: it writes the data, and the app maps it with its
words.

- Swift `<module>/Options/<Enum>+Options.swift`: `extension <Enum>: EnumOptions`
  with `static let options: [EnumOption<<Enum>>]`, one literal per known value
  in the document's order (`id` the raw value as text, `labelKey`, the case).
  The runtime adds `options(including:)`, `value.option` and
  `<Enum>(optionId:)`.
- Kotlin `<package>/options/<Enum>Options.kt`: extensions of the enum's
  companion (every generated enum now declares one), so the call reads as on
  Swift: `<Enum>.options`, `<Enum>.options(including = value)`,
  `<Enum>.fromOptionId(id)` (an integer enum parses the digits; text that is
  not one is `null`). Without the plugin, Kotlin reads an id through the
  runtime, `<Enum>.Serializer.fromOptionId(id)`, where Swift's
  `<Enum>(optionId:)` and `value.option` are always there.
- Only named enums get options; an error-code enum is not something a person
  picks.
- An unknown current value: `options(including:)` appends its option, last,
  with the neutral key, so a Select still draws a value from a newer server.
- A deprecated enum still gets its options (Swift marks the extension
  deprecated; Kotlin's file suppresses the warning for itself).

## Deprecation and descriptions

Both platforms already carried the document's `deprecated` and
`description` (phase 1): a deprecated schema, property or operation is
`@available(*, deprecated)` / `@Deprecated("…")`, and so is a deprecated
operation's query helper; descriptions become `///` and KDoc. `e2e/parity`
now compares what is deprecated, by name, against the model on both
platforms; `fixtures/parity.yaml` holds a deprecated enum, `edge-cases.yaml`
a deprecated property and operation.

A generated file that names a deprecated schema does not warn about its own
uses: every Kotlin file that names one carries `@file:Suppress("DEPRECATION")`
(the app's uses still warn), and a Swift extension of a deprecated type
(`Validatable`, the options) is itself deprecated. Swift cannot silence a use
inside a declaration that is not deprecated, so a property whose type is a
deprecated schema warns once per use in the generated module (in the Swift
gate, the uses of `Invoice.channel`; `e2e/swift/run.mjs` prints the count).

## Files and progress (decided 2026-11-22)

`transfersFile(document, operation)` (`src/model/transfer.ts`) picks the
operations that move a file: a multipart or binary body, or a success answer
that is not JSON and whose schema is a `binary` or `byte` string. Each takes
a last optional argument `progress: TransferProgressHandler?`, which the
generated call puts on the request. Its name is `progressParameterName`'s,
the same on both platforms: `progress`, else `transferProgress`, else
`transferProgress2`, … until no parameter takes it (`fixtures/parity.yaml`'s
`uploadReceipt` has a `progress` query parameter). A binary answer is the raw body on both
platforms (Swift used to read it as JSON base64; fixed with this change).

Just before the handler (decided 2026-11-22) each takes `timeout` (Swift
`Duration? = nil`, Kotlin `kotlin.time.Duration? = null`), which the call puts
on the request and which replaces `ClientConfiguration.timeout` for that call
only, per attempt ("A call's own timeout" above). The handler stays last so a trailing
closure (Swift) or lambda (Kotlin) still reaches it: Kotlin can only take a
trailing lambda as the last parameter, and both platforms keep one order. Its
name is `timeoutParameterName`'s: `timeout`, else `transferTimeout`, else
`transferTimeout2`, … (`uploadReceipt` has a `timeout` query parameter too).
A schema named `Duration` makes Swift write `Swift.Duration` and Kotlin
`kotlin.time.Duration`.

The parity gate compares both arguments as any other parameter (`Duration` ≡
`kotlin.time.Duration`), and holds their presence and names against
`transfersFile`, `progressParameterName` and `timeoutParameterName`.

## Background upload (decided 2026-11-23)

A phone backgrounds the app whenever a call comes in, and the system may end
it there. A file going to storage through a signed URL (the frontend skill's
`UPL-8`) must keep going while the app is suspended or gone, report progress
when it comes back, and ask the backend for a fresh signature when the one it
has expired, instead of failing a file that was nearly there. The transport
above is a foreground call (`URLSession.data(for:)`, Ktor) and cannot. So
the bytes to the signed URL take their own path, in the runtime; nothing of it
is generated. The generated client still makes the `sign-upload` call; the
app hands its answer to the uploader, and hands the uploader the same call as
its `sign` closure.

| Piece | Swift (`MoldaRuntime`) | Kotlin |
|---|---|---|
| Where to send | `struct SignedUpload: Codable { url; method = "PUT"; headers: [String: String]; expiresAt: Date? }` | `@Serializable data class SignedUpload(url, method = "PUT", headers, expiresAt: Instant?)` (`molda-runtime`) |
| Re-sign | `typealias UploadSigner = @Sendable (_ id: String) async throws -> SignedUpload` | `fun interface UploadSigner { suspend fun sign(id: String): SignedUpload }` |
| The rules | `struct UploadPolicy { maxAttempts = 5, maxResigns = 3, baseDelay = 1 s, maxDelay = 60 s, expiryMargin = 30 s }`, `decide(_:attempt:resigns:freshSignature:) -> UploadDecision`, `needsResign(_:now:)` | same (`molda-runtime`) |
| An attempt's end | `enum UploadAttemptOutcome { response(status:body:retryAfter:), noAnswer, cancelled }` | sealed `UploadAttemptOutcome` (`Response`, `NoAnswer`, `Cancelled`) |
| What follows | `enum UploadDecision { succeeded, resign, retry(after:), failed(UploadFailure), cancelled }` | sealed `UploadDecision` |
| Why it stopped | `enum UploadFailure: Error { network, server(status:), rejected(status:), forbidden(status:), signing(String), fileMissing }` | sealed `UploadFailure` |
| A file's state | `enum UploadState { queued, uploading(TransferProgress), resigning, waitingToRetry(attempt:at:), succeeded, failed(UploadFailure), cancelled }` | sealed `UploadState`, the same cases |
| The uploader | `BackgroundUploader(identifier:policy:sign:)`: `upload(_:id:signed:)` (`signed: nil` signs first), `cancel(id:)`, `retry(id:)`, `state(of:)`, `updates(for:) -> AsyncStream<UploadState>`, `handleEvents(completionHandler:)` | `BackgroundUploader(context, policy, sign)` (`molda-upload-android`): `upload(id, file, signed)`, `cancel(id)`, `retry(id, file)`, `updates(id): Flow<UploadState?>`; `UploadRunner` (`molda-runtime`) runs one upload's attempts for it |

### Rules (proved by `conformance/upload.json` on both platforms)

`UploadPolicy.decide` turns the end of one attempt into what follows. It is a
pure function of the outcome, the attempt's number (1 is the first), the
re-signs so far and whether the attempt used a signature fetched right after
a refusal (`freshSignature`):

1. Cancelled → `cancelled`.
2. A 2xx → `succeeded`.
3. A refusal of the signature → `resign`: a 401 or a 403 (S3's `AccessDenied` / `Request has expired`, Azure's
   `AuthenticationFailed`), or a 400 whose body says `expired` in any case (GCS's `ExpiredToken`). A refusal of a
   fresh signature, or one after `maxResigns` re-signs, → `failed(forbidden(status))`: signing again would not help.
4. No answer, a 408, a 429 or a 5xx → `retry(after:)`, until the attempt is the `maxAttempts`th, then
   `failed(network)` (no answer) or `failed(server(status))`. The wait is `Retry-After` (seconds) when a 429 or 503
   carries one, else `baseDelay · 2^(attempt − 1)`; both capped at `maxDelay`.
5. Any other status → `failed(rejected(status))` (a 413 too large, a 404): no retry changes the answer.

`needsResign(signed, now)` is true when `expiresAt` is known and less than
`expiryMargin` away (or past): the uploader signs before it starts rather
than spending an attempt on a refusal. A re-sign is followed by an attempt
at once. A signed PUT cannot carry on from a byte offset, so "resumes" means
the body goes again from its first byte with the new signature; the progress
starts again from 0 (as a retry's does) and the state stays `uploading` /
`resigning` / `waitingToRetry`, never `failed`. The `sign` closure throwing
is `failed(signing(message))`. A file that is not there is
`failed(fileMissing)`.

### Platform notes

- **iOS.** `BackgroundUploader` owns one `URLSession` with
  `URLSessionConfiguration.background(withIdentifier:)` (`sessionSendsLaunchEvents`): each attempt is an
  `uploadTask(with:fromFile:)`, the only kind a background session runs, so the bytes come from a file, never from
  memory. The system carries the transfer while the app is suspended and after it is killed. Each task's
  `taskDescription` holds the upload (id, file, signature, counters) as JSON, so a process that did not start it can
  still decide what follows. The app creates the uploader at launch with the same identifier and the same `sign`,
  and passes `application(_:handleEventsForBackgroundURLSession:completionHandler:)`'s handler to
  `handleEvents(completionHandler:)`, which calls it once the session's events are delivered. A retry is a new task
  with `earliestBeginDate`, so its wait is the system's too, never a sleep in a suspended app. A re-sign runs the
  app's `sign` in the time the system gives the woken app. Progress is `didSendBodyData`; the answer's body (up to
  16 KiB) is read for rule 3. Tests drive the uploader through `BackgroundUploadSession`, a seam over the session,
  with a stub session, and once through a real `URLSession` with an ephemeral configuration and a `URLProtocol`
  stub (a background configuration needs an app).
- **Android.** `BackgroundUploader` enqueues one unique `OneTimeWorkRequest` per file (`molda-upload-<id>`,
  network required) for `MoldaUploadWorker`, a `CoroutineWorker`: `upload` with `ExistingWorkPolicy.KEEP` (an upload
  still under way is left, as on iOS), `retry` with `REPLACE`. The work's input is gone once it ends, so `retry(id,
  file)` signs first; iOS's `retry(id:)` keeps the signature it had unless it was refused. WorkManager keeps it
  across process death and reboot. The worker runs `UploadRunner` with `retryInline = false`: a re-sign happens in
  the run, while a retry ends it with `Result.retry()`, so the wait is WorkManager's exponential backoff from
  `max(baseDelay, 10 s)` (its minimum), and the attempt's number is `runAttemptCount + 1`. A failure ends it with
  `Result.failure`, its `UploadFailure` in the output data. Progress is `setProgressAsync` (at most every 250 ms,
  and the last byte), read back through `WorkInfo` by `updates(id)`. The app creates the uploader in
  `Application.onCreate`, so a worker WorkManager starts in a new process finds the `sign` it needs.
  `UploadRunner` and `HttpUrlConnectionUploadAttempt` (a fixed-length streamed body, its progress per 64 KiB) are
  JVM code in `molda-runtime`, tested against the JDK's own HTTP server; the worker is compiled, never run, on the
  host (`runtime/android`: `../kotlin/gradlew -p . :molda-upload-android:testDebugUnitTest` tests its data and
  state mapping; build tools pinned to native-ui's 35.0.1).

## Words through native-i18n (decided 2026-11-22)

`pluginSwiftNativeI18n` / `pluginKotlinNativeI18n` (off by default;
`nativeI18n: true` on the presets) write the words of the module through
native-i18n's `TuryWords`, the app-key lookup native-i18n gained for it
(native-i18n's README): the app's registered words for a key, else
native-i18n's own (every `TuryLabels` key, every library error key), else
nothing. These files are the only ones that import native-i18n.

- Per generated enum, named or `<Operation>ErrorCode`: Swift
  `<module>/Words/<Enum>+Words.swift` with `extension <Enum> { public var label: String }`
  and `extension EnumOption where Value == <Enum> { public var label: String }`;
  Kotlin `<package>/words/<Enum>Words.kt` with `public val <Enum>.label: String`
  and `public val EnumOption<<Enum>>.label: String`. Each reads
  `label(TuryWords.current.text)`: the key's words, else the raw value; an
  unknown value's key is `molda.enums.unknown`, whose words native-i18n ships
  ("Other", "Outro", "Otro"). A deprecated enum's extension is deprecated
  (Swift) or its file suppresses the warning (Kotlin).
- Once per module: Swift `<module>/Words/ValidationIssue+Words.swift`
  (`extension ValidationIssue { public var message: String }`), Kotlin
  `<package>/words/ValidationIssueWords.kt` (`public val ValidationIssue.message`).
  It reads `VALIDATION_MESSAGE_PREFIX + messageKey` (`src/model/labels.ts`:
  `transfer.rowError.`), else `messageKey` itself. native-i18n ships those
  keys from react-i18n's `transfer.rowError(code)` for every `messageKey`
  ("Message keys" above), in every locale react-i18n has.
- The locale is `TuryWords.current`'s: on Swift `TuryWords.locale` (`nil`, the
  system's), on Kotlin the one `TuryWords.install(context, locale)` read.
- Two Swift modules generated with `nativeI18n: true` and imported into one
  file make `issue.message` ambiguous (both extend the runtime's
  `ValidationIssue`); an enum's `label` is per type and never clashes.
- `e2e/parity` generates with `nativeI18n` on and compares the enums that get
  words (`OrderStatus`, `option:OrderStatus`) and `ValidationIssue.message`
  against the model; `e2e/native-i18n/run.mjs` builds edge-cases.yaml against
  native-i18n itself (an iOS simulator, since only Xcode compiles its String
  Catalog; Android JVM tests over its string files) and reads a label and a
  validation message in English and Portuguese, every `messageKey` of
  `conformance/messages.json` in three languages, and the app's words winning.

## Changes waiting for review

### native-ui changes waiting for review

None. native-ui's options (`TurySelectOption`, `TurySegmentOption`,
`TuryChipGroupOption` and their Kotlin twins) take an `id` and a `label`
string, which `EnumOption` gives as they are, and the selection is the `id`,
which `<Enum>(optionId:)` / `fromOptionId` read back. native-ui should not
depend on `MoldaRuntime` to save the app its one `map` line: the dependency
would run from the design kit to an API client.

### native-i18n changes waiting for review

None. Both landed on 2026-11-22 (owner-approved, additive): `keys.json` brings
react-i18n's `transfer.rowError` words (`TuryLabels.transfer.rowError(code)`,
and each code's own key `transfer.rowError.<code>`) and `molda.enums.unknown`,
and `TuryWords` is the app-key lookup ("Words through native-i18n").

## State (phase 2)

Server state, the native TanStack Query: a cache of answers keyed by request,
shared by every screen, refetched when it is stale. It is a runtime module on
each platform, built on the platform's own observation (decision 6 of
`roadmap/23`): Swift product `MoldaQuery` of the runtime package (`@Observable`,
`@MainActor`, iOS 17+) and Kotlin package `com.turystack.molda.query` in its own
artifact `molda-query` (`runtime/kotlin/query`, `include("molda-query")` in the
runtime build; `api` dependency on `molda-runtime`; `StateFlow`, no Android
dependency, tested on the JVM), decided 2026-11-22 so an app that only calls the
API never brings it in. Neither depends on the generator; `pluginSwiftQuery` /
`pluginKotlinQuery` generate one-line helpers on top of it ("The generated
helpers").

Studied first: Store5 (a `Store` per data type, `stream(request)` as the
observation, a fetcher and a source of truth) and Apollo (a normalised cache,
`watch` returning a cancellable). native-molda keeps TanStack's shape, which the web
already uses: one client, a cache keyed by request, an observer per screen.
Normalisation (Apollo) is out: a REST answer has no global ids to merge on.

### Pieces (same names on both platforms)

| Piece | Swift (`MoldaQuery`) | Kotlin (`com.turystack.molda.query`) |
|---|---|---|
| Key | `struct QueryKey: Hashable` — `path: [String]` (tag identifier, operation name) + `parameters: [String: [String]]` | `data class QueryKey(path: List<String>, parameters: Map<String, List<String>>)` |
| Read | `struct QueryRequest<Value>(key:, fetch: @MainActor () async throws -> Value)`, `.select { }` | `class QueryRequest<Value>(key, fetch: suspend () -> Value)`, `.select { }` |
| Page read | `struct InfiniteQueryRequest<Page, Item>(key:, fetch: (cursor) async throws -> Page, nextCursor:, items:)` | same, `suspend (cursor: String?) -> Page` |
| Write | `struct MutationRequest<Input, Output>(invalidates: [QueryKey] = [], perform: (Input) async throws -> Output)` | `class MutationRequest<Input, Output>(invalidates: List<QueryKey> = emptyList(), perform: suspend (Input) -> Output)` |
| Client | `@MainActor final class QueryClient` | `class QueryClient(scope: CoroutineScope, …)` |
| Observer | `@MainActor @Observable final class Query<Value>`; `state: QueryState<Value>` | `class Query<Value>`; `state: StateFlow<QueryState<Value>>` |
| State | `QueryState`: `status` (`pending`/`success`/`failure`), `data`, `error: MoldaError?`, `isFetching`, `isPlaceholder`, `dataUpdatedAt: Date?` | `QueryState`: same fields, `error: MoldaException?`, `dataUpdatedAt: Instant?` |
| Options | `QueryOptions<Value>(enabled: true, staleTime: nil, refetchInterval: nil, keepPrevious: false, placeholder: nil, retry: nil, refetchOnForeground: true)` (`nil` = the client's) | same |
| Pages | `InfiniteQuery<Page, Item>`: `state.pages`, `state.items`, `hasNextPage`, `isFetchingNextPage`, `fetchNextPage()` | same |
| Mutation | `Mutation<Input, Output>`: `state: MutationState` (`idle`/`pending`/`success`/`failure`, `data`, `error`, `input`), `mutate(_:)`, `perform(_:) async throws`, `reset()` | same; `perform` is `suspend` |
| Retry | `QueryRetry.runtime` (default), `.never`, `QueryRetry { error, failures in … }` | `QueryRetry.Runtime`, `QueryRetry.Never`, `QueryRetry { error, failures -> … }` |
| Lifecycle | `protocol AppLifecycle { var foregrounds: AsyncStream<Void>; var backgrounds: AsyncStream<Void> }` (`backgrounds` defaults to a stream that ends at once), `protocol Connectivity { var reconnections: AsyncStream<Void> }`; `SystemAppLifecycle` (UIKit: will-enter-foreground, did-enter-background), `SystemConnectivity` (`NWPathMonitor`), `ManualAppLifecycle` (`enteredForeground()`, `enteredBackground()`), `ManualConnectivity` | `interface AppLifecycle { val foregrounds: Flow<Unit>; val backgrounds: Flow<Unit> }` (`backgrounds` defaults to `emptyFlow()`), `interface Connectivity { val reconnections: Flow<Unit> }`; `ManualAppLifecycle`, `ManualConnectivity` (Android adapters below) |
| Outbox | `@MainActor @Observable Outbox<Input: Codable, Output>(store:, maximumAttempts: 5, appLifecycle:, connectivity:, now:, send: (Input, idempotencyKey) async throws -> Output, onSent:, onFailed:)`: `items: [OutboxItem]`, `enqueue(_:idempotencyKey:)`, `flush()`, `retry(_:)`, `discard(_:)`, `restore()`, `clear()`; `OutboxItem` (`idempotencyKey`, `input`, `enqueuedAt`, `state`, `attempts`, `error`), `OutboxItemState` (`pending`, `sending`, `failed`) | `Outbox<Input, Output>(scope, inputSerializer, store, maximumAttempts = 5, appLifecycle, connectivity, clock, send, onSent, onFailed)`: `items: StateFlow<List<OutboxItem>>`, the same methods (`flush`, `restore` suspend); `OutboxItemState` (`Pending`, `Sending`, `Failed`) |
| Optimistic items | `@MainActor @Observable OptimisticItems<Page, Item>(client:, key:, items:, replacingItems:, id:, clientId:)`: `statuses: [String: OptimisticStatus]`, `status(of:)`, `insert`, `confirm(clientId:with:)`, `fail(clientId:)`, `markSending(clientId:)`, `remove(clientId:)`, `upsert`, `close()`; `OptimisticStatus` (`sending`, `failed`) | `OptimisticItems<Page, Item>(client, key, items, replacingItems, id, clientId)`: `statuses: StateFlow<Map<String, OptimisticStatus>>`, `statusOf`, `insert`, `confirm(clientId, serverItem)`, `fail`, `markSending`, `remove`, `upsert`, `close()`; `OptimisticStatus` (`Sending`, `Failed`) |
| Snapshot | `client.snapshot(prefix) -> QuerySnapshot`, `client.restore(snapshot)` | same |
| Persistence | `QueryPersistence(store:, buster:, maxAge: 24 h, throttle: 1 s, shouldPersist:)` (`shouldPersist` required); `protocol QueryCacheStore { read, write, remove }` (async), `FileQueryCacheStore(url:)` / `.applicationSupport()`, `MemoryQueryCacheStore`; `QueryClient(persistence:)`, `restorePersisted() async -> Int`, `persistNow() async` | `QueryPersistence(store, buster, maxAge = 24.hours, throttle = 1.seconds, shouldPersist)` (`shouldPersist` required); `interface QueryCacheStore` (suspend), `FileQueryCacheStore(file)`, `MemoryQueryCacheStore`; `QueryClient(…, persistence = …)`, `suspend restorePersisted(): Int`, `suspend persistNow()`, `close()` |
| Codec | `QueryRequest` / `InfiniteQueryRequest` of a `Codable` value carry it themselves | `QueryRequest(key, serializer) { … }`, `InfiniteQueryRequest(…, pageSerializer = …)`; the generated helpers pass it |
| Inspector | `client.inspect() -> QueryCacheInspection` (`entries: [QueryEntryInspection]`, `restored: [RestoredQueryInspection]`, `lines`) | `client.inspect(): QueryCacheInspection`, same |

`QueryClient` (one per app, and the app's: generated code never makes one, as the web's
`createQueryClient` is the app's): `query(request, options:)`, `infiniteQuery(request, options:)`,
`mutation(request, invalidates:, onMutate:, onSuccess:, onError:)` (`invalidates` `nil` takes the
request's own), `getQueryData(key)`,
`getQueryState(key)`, `setQueryData(key, value)`, `updateQueryData(key) { old in new }`
(its own name: on Swift a closure is itself a `Sendable` value, so a `setQueryData` overload
would be ambiguous), `prefetch(request)`, `invalidate(prefix)`, `cancel(prefix)`,
`snapshot`/`restore`, `clear()`. The session-end code is `QueryClient.sessionEndedCode` /
`QueryClient.SESSION_ENDED_CODE`.
It takes `staleTime` (30 s, the web's), `gcTime` (5 min), `retry`, `refetchOnForeground`,
`refetchOnReconnect` (both `true`), `appLifecycle`, `connectivity`, `sessionExpired`, and a
clock: Swift `now` + `sleep` (as `RetryMiddleware` takes them), Kotlin a `Clock` plus the
scope's own `delay`, which `kotlinx-coroutines-test` runs on virtual time.

### Rules (proved by `conformance/query-scenarios.json` on both platforms)

- **Key.** `path` is a prefix list: the generator writes `[<tag identifier>, <operation
  name>]`, so `["role"]` names every read of the tag. `parameters` are the request's
  path and query parameters written as the request writes them (the runtime's query
  spelling: plain digits, UTC milliseconds, raw enum values; a list keeps its order);
  an absent parameter is left out and `Field.null` is `"null"`. Two keys are equal when
  their path and their written parameters are: two reads that put the same text on the
  wire are one read. A key *matches* a prefix when the prefix's path opens its path and
  each prefix parameter is equal in it. `description` is `role/listRoles?limit=20`
  (names sorted, each list value repeated), the spelling the scenarios use. A header
  parameter is sent but is not part of the key; a read sent with a body (a GET with a
  body, a search sent as a POST) has no key yet, so it gets no query helper.
- **Fresh and stale.** An entry is stale with no data, after `invalidate`, or when
  `now - dataUpdatedAt >= staleTime` (the observer's, else the client's). A fresh
  entry is never fetched by an observer; `refetch()` and `refetchInterval` fetch
  whatever the freshness.
- **One fetch per key.** A fetch while one is in flight for the key joins it: five
  observers starting together are one call. A retry is part of the same fetch.
- **Observing.** A `Query` observes while something watches it: Swift while
  `await query.observe()` runs (SwiftUI's `.task { await query.observe() }`, cancelled
  when the view goes), Kotlin while `state` has a collector (`stateIn` with
  `SharingStarted.WhileSubscribed()`; `observe()` is `state.collect {}`). Starting to
  observe fetches when the entry is stale and `enabled`. A `Query` is one observer
  however many watch it. `current` reads the cache any time: on Swift it is `state`,
  on Kotlin `state.value` is kept up to date only while collected.
- **Last observer.** When an entry's last observer goes, its in-flight fetch is
  cancelled (state goes back to what it was, `isFetching` false, no error) and the
  entry is dropped `gcTime` later unless an observer comes back. An entry made with no
  observer (`prefetch`, `setQueryData`) is dropped `gcTime` after it is made.
- **Data stays.** A refetch keeps `data` until the new answer replaces it; a failure
  keeps it too (`status` `failure`, `data` the last good answer). With `keepPrevious`,
  a `Query` whose request changes (`update(request:)`) shows the previous request's
  data with `isPlaceholder` until the new key has data. `placeholder` shows a value
  (`status` `success`, `isPlaceholder` true) while the key has none, never cached.
  `select` maps the cached value per observer; the cache keeps the answer as fetched.
- **Retry.** `QueryRetry.runtime` is the web's `shouldRetry` with the runtime's rule
  (`RetryMiddleware`, `conformance/retry.json`): one retry, on a network failure, a
  5xx, a 408 or a 429, after `Retry-After` or 1000 ms; a `Retry-After` over 5 s, a
  decoding failure, a validation, any other 4xx and a cancellation are not retried.
  Mutations are never retried. Retry lives in this one layer (decided 2026-11-22): the
  default `ClientConfiguration` has no middleware, so no `RetryMiddleware`, and an app that
  reads through a `QueryClient` does not add one (with both, a read is tried four times;
  one that must keep it gives the `QueryClient` `retry: .never`).
- **Invalidate.** `invalidate(prefix)` marks every matching entry stale and refetches
  the ones with an `enabled` observer at once; the others are fetched when next
  observed. `cancel(prefix)` cancels in-flight fetches without marking anything.
- **Lifecycle.** When the app comes back to the foreground (`refetchOnForeground`) or
  the connection comes back (`refetchOnReconnect`), every observed, `enabled`, stale
  entry is fetched; a fresh one is not. On a return to the foreground only an observer
  whose own `refetchOnForeground` is on (the default) counts: an entry is fetched when
  one of its observers wants it, and a reconnection still fetches the others (decided
  2026-11-22). `refetchInterval` fetches every interval while the observer observes.
- **Session end.** A read or a write failing with `access.unauthorized`
  (`ApiError.code`) calls `sessionExpired` once, never retries, and stays a failure. A
  second one, from any query, calls nothing until `clear()`, which an app calls on
  sign-out and sign-in. The hook runs after the failure is recorded, so a `clear()` in it
  stands. The native `SessionExpiry`.
- **Clear.** `clear()` cancels every fetch, drops unobserved entries and empties
  observed ones in place (`pending`, stale). It fetches nothing: called from
  `sessionExpired` while screens still observe, a fetch would end the session again,
  and again. An emptied entry is fetched on its next trigger; a sign-in flow that stays
  on screen calls `invalidate(QueryKey())`, the empty prefix that matches every key.
- **Mutation.** `perform(input)` runs `onMutate(input)` first (it returns a context,
  typically a `QuerySnapshot` taken before an optimistic `setQueryData`), then the
  request; on success `onSuccess`, then `invalidate` of each `invalidates` prefix; on
  failure `onError(error, input, context)` (where `client.restore(context)` rolls the
  optimistic value back). A cancelled `perform` calls neither hook and goes back to
  `idle`: the write may or may not have landed, so each `invalidates` prefix is
  invalidated and the server's answer replaces the optimistic one. `mutate(input)` is
  `perform` without waiting or throwing.
- **Pages.** An `InfiniteQuery` caches every loaded page under its key (the generator
  adds `"infinite"` to the path, so `["role", "listRoles"]` matches both shapes). The
  first fetch asks a `nil` cursor; `fetchNextPage()` asks `nextCursor(lastPage)` and
  appends; `hasNextPage` is that cursor not being `nil`; `fetchNextPage` does nothing
  while a fetch is in flight or without a next page. A refetch (stale, invalidated)
  fetches the loaded pages again from the first, in order, stopping early when a page
  has no next cursor. Its key is fixed (no `update(request:)`), so `keepPrevious` does
  not apply; `refetchInterval` refetches the loaded pages.

### Offline persistence (decided 2026-11-23, proved by `conformance/query-persistence.json`)

TanStack's `persistQueryClient`, typed: the cache's answers outlive the process, so an app
opened offline shows what it last read. Off unless the app gives `QueryClient` a
`QueryPersistence`.

- **Which keys (decided 2026-11-23).** `shouldPersist` has no default: the app names, key by
  key or by prefix, which reads go to disk (`{ key in key.path.first == "order" }`). An answer on
  disk outlives the session in memory, and a profile, a session list or a document number is
  personal data, so writing one is a choice made in the app's code, never a default it did not
  read. A key `shouldPersist` refuses is never written, and a restored record it now refuses is
  dropped.
- **Store.** A `QueryCacheStore` reads, writes and removes one blob. `FileQueryCacheStore` is
  the default kind: one file, written whole and atomically (Swift `.atomic` plus, on iOS, file
  protection until the first unlock; Kotlin a sibling temporary file moved over it), on an I/O
  thread; Swift's is kept out of backups after every write, Kotlin's belongs in
  `noBackupFilesDir`. Each Kotlin write has a temporary file of its own, deleted when the write
  or the move fails, so a failed write leaves the directory as it was (Swift's `.atomic` write
  is Foundation's, which cleans its own). `MemoryQueryCacheStore`
  holds it in memory, for tests and previews. A store that fails is ignored: the cache keeps
  working without it. Store calls (read, write, remove) run one after another in the order they
  were asked, on both platforms.
- **What is written.** The file is JSON: `{"format":"molda-query-cache","version":1,"buster":
  "…","entries":[{"path":[…],"parameters":{…},"dataUpdatedAt":"…Z","data":…}]}`, the entries
  sorted by `QueryKey.description`, `dataUpdatedAt` written as the wire's date-time. Each entry
  is a read whose request knew how to encode its answer (a codec, below), whose key
  `shouldPersist` accepts, and which holds the answer of a successful fetch or `setQueryData`:
  its `data` as JSON (a paged read: `{"pages":[…],"cursors":[…]}`) and when it came. A read
  that never succeeded, a placeholder, an error and a mutation are never written. A read whose
  refetch then failed keeps its last good answer in the file, with its own `dataUpdatedAt`, as it
  keeps it in memory (TanStack drops it; an app offline at the next start needs it). With no
  entry to write the store is removed, never left empty.
- **When.** A change (a fetch that succeeds, `setQueryData`, `restore`, an entry collected, a
  restored record dropped) writes the whole cache `throttle` later, once for every change in
  that time. `persistNow()` writes at once (an app going to the background). `clear()`, on
  sign-out, removes the store at once and drops what was restored: no answer of one session
  is read in the next, even when `clear()` lands while `restorePersisted()` is reading the store
  (what that read brings is dropped). A write the client built before a `clear()` is never
  written after it. A cache that could not be encoded leaves the store as it was. Kotlin's
  `close()` stops a client that is being replaced from writing again (Swift's stops when it is
  released).
- **Restore.** `restorePersisted()` reads the store once, at start, and returns how many
  records it kept. A store that is not this format, version or `buster` (the app's build, its
  schema) is removed and nothing is kept, unless the client queued a write after the read began
  or a `clear()` came in between: that write (or removal) already replaces the file, and removing
  after it would delete an answer of this run. A record older than `maxAge` (`now - dataUpdatedAt
  >= maxAge`) is dropped, and so is one `shouldPersist` now refuses. A kept record waits until a request with a codec meets its key (a
  `Query` or an `InfiniteQuery` made, a `prefetch`): its answer is decoded then (the client has
  no type for it before) and becomes the entry's data with its `dataUpdatedAt`, `status`
  `success`, stale, so the first observer shows it at once and fetches (`isFetching` true). One
  that does not decode is dropped. A key that already holds an answer in memory keeps it. A
  record no request meets within `gcTime` of the restore is dropped, as an entry nobody
  observes is.
- **Codec.** Swift: a `QueryRequest` / `InfiniteQueryRequest` whose value is `Codable` carries
  its own (the initialiser for `Codable` values), through `MoldaJSON`; every generated read's
  answer is. Kotlin has no such inference: `QueryRequest(key, serializer, fetch)` and
  `InfiniteQueryRequest(…, pageSerializer = …)` take it, through `MoldaJson`, and every
  generated helper passes its answer's serializer (`Base64ByteArraySerializer` for bytes,
  `String.serializer()` for text). A read of nothing (`Void`/`Unit`) has none on either. `select`
  keeps its request's codec, since the cache keeps the answer as fetched. The codec is the
  client's from the moment a `Query` is made, on both platforms, so a `setQueryData` on its key
  is written too. The files of both platforms are equal as JSON, not byte for byte.

### Inspector (decided 2026-11-23)

`client.inspect()` is a read-only picture of the cache for debug tooling (a debug screen, a
log line, a test): `entries`, one `QueryEntryInspection` per entry sorted by key description
(`key`, `status`, `observers` (count), `isFetching`, `hasData`, `dataUpdatedAt`, `isStale`
(by each observer's `staleTime`, else the client's), `isInvalidated`, `isPersisted` (the next
write keeps it), `error`), `restored`, one `RestoredQueryInspection` (`key`, `dataUpdatedAt`) per
record waiting for its request, and `lines`: per entry
`<key> <status> observers=<n> <fresh|stale>`, then ` fetching` and ` persisted` when they hold,
then per waiting record `<key> restored`, the text both platforms write alike
(`conformance/query-persistence.json` reads it). It changes nothing: no fetch, no collection.

### Platform notes

- **Swift.** Everything is `@MainActor`: SwiftUI reads `query.state` and Observation
  tracks it; a fetch closure is `@MainActor`, and the generated call it makes runs off
  the main actor as any `async` call does. A value is `Sendable`. A `Query` lives as
  long as the view's `@State` holds it.

  ```swift
  @State private var roles = queryClient.query(api.role.listRolesQuery(limit: 20))
  var body: some View {
      List(roles.state.data?.items ?? []) { … }
          .task { await roles.observe() }
          .refreshable { await roles.refetch() }
  }
  ```

- **Kotlin.** A `QueryClient` takes the scope its fetches, timers and sharing run in:
  an application scope on Android (`ProcessLifecycleOwner.get().lifecycleScope`), a
  test's `backgroundScope` on the JVM. Its bookkeeping is under one lock, so its
  methods are safe from any thread. A screen collects `state`:

  ```kotlin
  class RolesViewModel(queryClient: QueryClient, api: ConsoleApi) : ViewModel() {
      val roles = queryClient.query(api.role.listRolesQuery(limit = 20))
      val createRole = queryClient.mutation(api.role.createRoleMutation())   // invalidates QueryKey("role")
      fun create(body: CreateRoleBody) = viewModelScope.launch { runCatching { createRole.perform(body) } }
  }
  @Composable fun RolesScreen(model: RolesViewModel) {
      val roles by model.roles.state.collectAsStateWithLifecycle()   // or collectAsState()
  }
  ```

  Android sources (the JVM module only defines the interfaces):

  ```kotlin
  class ProcessAppLifecycle : AppLifecycle {
      override val foregrounds: Flow<Unit> = callbackFlow {
          val observer = object : DefaultLifecycleObserver { override fun onStart(owner: LifecycleOwner) { trySend(Unit) } }
          val lifecycle = ProcessLifecycleOwner.get().lifecycle
          withContext(Dispatchers.Main) { lifecycle.addObserver(observer) }
          awaitClose { lifecycle.removeObserver(observer) }   // onStart fires once on registration: drop(1) it
      }.drop(1)
      override val backgrounds: Flow<Unit> = callbackFlow {
          val observer = object : DefaultLifecycleObserver { override fun onStop(owner: LifecycleOwner) { trySend(Unit) } }
          val lifecycle = ProcessLifecycleOwner.get().lifecycle
          withContext(Dispatchers.Main) { lifecycle.addObserver(observer) }
          awaitClose { lifecycle.removeObserver(observer) }
      }
  }
  class NetworkConnectivity(private val manager: ConnectivityManager) : Connectivity {
      override val reconnections: Flow<Unit> = callbackFlow {
          var lost = false
          val callback = object : ConnectivityManager.NetworkCallback() {
              override fun onLost(network: Network) { lost = true }
              override fun onAvailable(network: Network) { if (lost) { lost = false; trySend(Unit) } }
          }
          manager.registerDefaultNetworkCallback(callback)
          awaitClose { manager.unregisterNetworkCallback(callback) }
      }
  }
  ```

### The generated helpers (decided 2026-11-22)

`pluginSwiftQuery` (`<module>/Query/<Tag>Api+Query.swift`, an `extension <Tag>Api`) and
`pluginKotlinQuery` (`<Tag>ApiQueries.kt`, extension functions of `<Tag>Api`, imported like any
top-level function) write one helper per operation, on top of this API; `pluginSwift` and
`pluginKotlin` include them unless `query: false`. A helper needs no client: a request is a value,
and the app's `QueryClient` observes or sends it. Which helpers, their names, their key paths and a
write's default invalidation come from `queryHelpers(document, tag)` (`src/model/query-helpers.ts`),
so both platforms write the same set; `e2e/parity` compares them (name, kind, parameters, return
type, key path and parameter wire names, default `invalidates`).

- **Reads.** Every GET without a body gets `<operation>Query(…)` with the operation's own
  parameters, returning `QueryRequest<Answer>` keyed `QueryKey([<tag identifier>, <operation
  name>], <path and query parameters by wire name>)` (a repeated wire name keeps its first; a
  required nullable parameter left `nil`/`null` is `Field.null`, as the request writes `null`).
  Kotlin passes the answer's serializer (`RoleList.serializer()`), and a paged read its page's
  as `pageSerializer`, so a persisting client can keep them ("Offline persistence"); Swift's
  answers are `Codable`, which the request picks up itself.
- **Pages.** An operation with `pagination` also gets `<operation>InfiniteQuery(…)`: its parameters
  but the cursor, an `InfiniteQueryRequest<Page, Item>` keyed under `[…, "infinite"]` whose fetch
  sends the cursor (a `Field` cursor parameter gets `.value(cursor)`, or `absent` for the first
  page), whose `nextCursor` walks `nextCursorPath` (a union step is `guard case` on Swift, `as?` on
  Kotlin) and whose `items` reads `itemsPath`.
- **Writes.** Every other method gets `<operation>Mutation(…)`: the path, query and header
  parameters are the helper's, the body (if any) is the `Input` (`Void` / `Unit` without one), and
  `invalidates: [QueryKey] = [QueryKey("<tag identifier>")]` (`invalidatesKeys` when an operation
  parameter takes the name) is the request's default, which `QueryClient.mutation(…, invalidates:)`
  may override. An operation whose body cannot be sent (its method is a stub) gets no helper, and
  the plugin says so.
- **Names.** A helper named like an operation or another helper of its tag is a build error naming
  both. A deprecated operation's helper is deprecated too (Kotlin suppresses the one deprecated call
  inside it, as the e2e build treats warnings as errors).

`runtime/swift/Tests/MoldaQueryTests/GeneratedHelperTests.swift` and
`runtime/kotlin/query/src/test/kotlin/com/turystack/molda/query/GeneratedHelperTest.kt` compile
these examples as written:

```swift
public func listRolesQuery(cursor: String? = nil, limit: Int? = nil) -> QueryRequest<RoleList> {
    QueryRequest(key: QueryKey(["role", "listRoles"], ["cursor": cursor, "limit": limit])) { try await self.listRoles(cursor: cursor, limit: limit) }
}

public func listRolesInfiniteQuery(limit: Int? = nil) -> InfiniteQueryRequest<RoleList, String> {
    InfiniteQueryRequest(
        key: QueryKey(["role", "listRoles", "infinite"], ["limit": limit]),
        fetch: { cursor in try await self.listRoles(cursor: cursor, limit: limit) },
        nextCursor: { response in response.nextCursor },
        items: { response in response.data }
    )
}

public func createRoleMutation(invalidates: [QueryKey] = [QueryKey("role")]) -> MutationRequest<String, String> {
    MutationRequest(invalidates: invalidates) { body in try await self.createRole(body: body) }
}
```

```kotlin
public fun RoleApi.listRolesQuery(cursor: String? = null, limit: Int? = null): QueryRequest<RoleList> =
    QueryRequest(QueryKey(listOf("role", "listRoles"), mapOf("cursor" to cursor, "limit" to limit)), RoleList.serializer()) { listRoles(cursor = cursor, limit = limit) }

public fun RoleApi.listRolesInfiniteQuery(limit: Int? = null): InfiniteQueryRequest<RoleList, String> =
    InfiniteQueryRequest(
        QueryKey(listOf("role", "listRoles", "infinite"), mapOf("limit" to limit)),
        { cursor -> listRoles(cursor = cursor, limit = limit) },
        { response -> response.nextCursor },
        { response -> response.data },
        pageSerializer = RoleList.serializer(),
    )

public fun RoleApi.createRoleMutation(invalidates: List<QueryKey> = listOf(QueryKey("role"))): MutationRequest<String, String> =
    MutationRequest(invalidates) { body -> createRole(body = body) }
```

`e2e/swift/Tests/BehaviourTests/QueryHelperTests.swift` and
`e2e/kotlin/src/test/kotlin/com/turystack/molda/e2e/QueryHelperTest.kt` run the helpers generated
from `fixtures/turystack-console.json` against a scripted transport and the client's injectable
clock: a query dedups and caches, a mutation invalidates its tag's reads (and only another prefix
when told), an infinite query pages through `meta.next_cursor`, and `access.unauthorized` from two
queries reaches `sessionExpired` once. The README tests (`ReadmeTests.swift`, `ReadmeTest.kt`)
persist a generated read of `fixtures/edge-cases.yaml` to a file, restore it in a second client as
the generated type, and log a generated call by its path template.

## Realtime chat (decided 2026-12-20)

What a chat with an optimistic UX needs on the data side, on both platforms with the same names:
realtime events over AWS AppSync Events (`MoldaRealtime` / `molda-realtime`), idempotent sends
("Idempotency key" under "Behaviour both runtimes share"), an opt-in offline outbox and per-item
optimistic status (both in `MoldaQuery` / `molda-query`). The events carry ids only: the app
fetches the item through the API and puts it in the cache (`OptimisticItems.upsert`, or
`updateQueryData`).

### Realtime (`RealtimeClient`)

The Swift product `MoldaRealtime` (target `MoldaRealtime`, on `MoldaQuery`) and the Kotlin
artifact `molda-realtime` (`runtime/kotlin/realtime`, package `com.turystack.molda.realtime`,
`api` on `molda-query`); an app that does not listen to events never brings them in.

| Piece | Swift | Kotlin |
|---|---|---|
| Client | `@MainActor @Observable RealtimeClient(configuration:, authorization:, transport: URLSessionWebSocketTransport(), queryClient: nil, invalidatesOnReconnect: [QueryKey([])], appLifecycle:, connectivity:, sleep:, random:)`, a `Connectivity` | `RealtimeClient(scope, configuration, authorization, transport, queryClient = null, invalidatesOnReconnect = listOf(QueryKey(emptyList())), appLifecycle = null, connectivity = null, random)`, a `Connectivity` |
| Connection | `state: RealtimeConnectionState` (`disconnected`, `connecting`, `connected`, `reconnecting`), `states()` (an `AsyncStream`, the current one first), `connect()`, `disconnect()`, `reset()` | `state: StateFlow<RealtimeConnectionState>` (`Disconnected`, …), the same three methods |
| Channels | `subscribe(_ channel) -> RealtimeSubscription` (`channel`, `state: RealtimeSubscriptionState` — `pending`, `active`, `failed(RealtimeSubscriptionError)`, `closed` — and `unsubscribe()`), `subscribedChannels` | the same; `state: StateFlow<RealtimeSubscriptionState>` (`Pending`, `Active`, `Failed(error)`, `Closed`) |
| Refusal | `RealtimeSubscriptionError(errorType:, message:)`, `isUnauthorized` | `data class RealtimeSubscriptionError(errorType, message)`, `isUnauthorized` |
| Events | `on(_ type, handler) -> RealtimeHandler` (`cancel()`), `RealtimeClient.everyType` (`*`); `RealtimeEvent` (`channel`, `type`, `payload: JSONValue`, `decode(as:)`) | `on(type, handler): RealtimeHandler`, `RealtimeClient.EVERY_TYPE`; `RealtimeEvent` (`payload: JsonElement`, `decode(deserializer)`) |
| Where | `RealtimeConfiguration(url:, host:, connectTimeout: 10 s, initialBackoff: 1 s, maximumBackoff: 30 s)`, `RealtimeConfiguration(httpEndpoint:)` | `RealtimeConfiguration(url, host, …)`, `RealtimeConfiguration.fromHttpEndpoint(url)` |
| Authorization | `RealtimeAuthorization(headers:, refresh:)`, `.token(provider, scheme: nil)` (`Authorization: <token>` from the `BearerTokenProvider`), `.apiKey(key)` | `RealtimeAuthorization(headers, refresh)`, `RealtimeAuthorization.token(provider, scheme)`, `.apiKey(key)` |
| Transport | `protocol RealtimeTransport { connect(url:, protocols:) async throws -> any RealtimeConnection }`, `RealtimeConnection` (`send`, `receive`, `close`); `URLSessionWebSocketTransport`, `ManualRealtimeTransport` / `ManualRealtimeConnection` (tests: `sent`, `deliver`, `acknowledge`, `drop`, `failNextConnect`); `RealtimeTransportError` (`closed`, `handshakeRejected(status:)`) | `fun interface RealtimeTransport`, `RealtimeConnection`; `KtorWebSocketTransport(httpClient)` (the client installs `WebSockets`, on OkHttp, CIO or Java), `ManualRealtimeTransport` / `ManualRealtimeConnection`; `RealtimeTransportException` (`Closed`, `HandshakeRejected(status)`) |

The protocol, as the AppSync Events developer guide writes it
(https://docs.aws.amazon.com/appsync/latest/eventapi/event-api-websocket-protocol.html, read
2026-12-20); `conformance/realtime.json` holds the frames, the subprotocol encoding, the event
parsing and the backoff, which both runtimes' tests read:

- **Handshake.** The URL is `wss://<id>.appsync-realtime-api.<region>.amazonaws.com/event/realtime`
  (a custom domain: `wss://<domain>/event/realtime`). The subprotocols are `aws-appsync-event-ws`
  and `header-<base64url>`: the authorization headers plus `host` (the HTTP endpoint's host) as
  JSON with sorted keys, base64url without padding. Then `{"type":"connection_init"}`; the server
  answers `{"type":"connection_ack","connectionTimeoutMs":300000}` (the guide calls the init
  optional; the client always sends it). No ack within `connectTimeout` (10 s) is a failure.
- **Keep-alive.** `{"type":"ka"}` comes every 60 s. Every message restarts the watch; nothing within
  `connectionTimeoutMs` closes the connection, which is then opened again.
- **Subscribe.** `{"type":"subscribe","id":<uuid>,"channel":"/chat/conversation/42",
  "authorization":{…headers, "host"}}`, a fresh id per connection; answers `subscribe_success`
  (`active`) or `subscribe_error` with `errors: [{errorType, message}]`. A refusal whose
  `errorType` contains `Unauthorized` (the authorizer said no) refreshes the authorization
  (`refresh`, the provider's `refreshToken()`) and subscribes once more; a second refusal, or any
  other, is `failed` and is not tried again on its own: a new `subscribe` to the channel (the
  screen opened again) tries once more. `unsubscribe` is `{"type":"unsubscribe","id":…}`, sent when
  the last holder lets go. Two `subscribe` calls on one channel share one server subscription.
- **Data.** `{"type":"data","id":…,"event":[<JSON text>, …]}`: each entry is parsed as JSON (a
  single text, or a value that is not a text, is read too) and is one `RealtimeEvent` on the
  subscription's channel, its `type` the payload's `type`. Handlers of that type and of `*` run,
  on the main actor (Swift) or in the client's scope (Kotlin).
- **Reconnect.** A lost connection, a failed handshake or no ack is tried again after
  `min(maximumBackoff, initialBackoff × 2^(failures − 1)) × (0.5 + 0.5 × random)`: 1 s doubling to
  30 s, a random half to all of it (the jitter the guide recommends). The connectivity coming back
  skips the wait. A refused upgrade (401 or 403, when the transport can tell) or an error message
  naming `Unauthorized` before the ack refreshes the authorization before the next try. Every
  channel not `failed` is subscribed again on the new connection.
- **The gap.** Each acknowledged connection after the first since `connect()` is a reconnection,
  a background-and-back included: events in between were missed, so each prefix of
  `invalidatesOnReconnect` (the empty key, every read, by default) is invalidated in `queryClient`
  (observed reads refetch at once, whatever their freshness) and `reconnections` yields, which a
  `QueryClient` or an `Outbox` takes as a `Connectivity`.
- **Lifecycle.** `AppLifecycle.backgrounds` closes the connection (`disconnected`, channels
  `pending`); `foregrounds` opens it again (`reconnecting`). `disconnect()` stops and keeps the
  channels; `reset()` (sign-out) also lets every channel go (`closed`).
- **Quota.** AppSync allows 200 subscriptions per WebSocket connection by default, an adjustable
  quota (https://docs.aws.amazon.com/general/latest/gr/appsync.html); the client neither counts
  them nor checks channel names (decided 2026-12-20: the server's refusal is a `failed`
  subscription like any other).
- **Not in the guide, so not relied on.** No `connection_error` or generic `error` shape is
  documented: an `error`/`connection_error` before the ack is a failed try, a `connection_error`
  after it drops the connection, and `broadcast_error`, `unsubscribe_success` and
  `unsubscribe_error` are ignored. The exact `errorType` an authorizer's refusal carries is not
  documented: `Unauthorized` anywhere in it is read as one. Publishing over the socket is not
  offered (the API publishes; the app sends through the HTTP API).

### Offline outbox (`Outbox`)

TanStack's paused mutations, opt-in and typed: writes kept until they are sent, in order.

- One at a time, in the order enqueued; each send passes the item's `idempotencyKey` to `send`,
  which hands it to the generated call (`idempotencyKey:`), so a send that landed but whose answer
  was lost is applied once. Enqueuing a key already there returns that item, unchanged.
- No answer, a 5xx, a 408 or a 429 leaves the item `pending` and stops the flush (the order
  holds); after `maximumAttempts` (5) such ends it is `failed`. Any other failure (a 4xx, a
  validation, an answer that does not decode) is `failed` at once, `onFailed` runs and the flush
  goes on with the next item. A sent item leaves the outbox and `onSent` gets the answer.
- A flush starts on `enqueue`, on `connectivity.reconnections` (a `RealtimeClient`, a
  `SystemConnectivity`), on `appLifecycle.foregrounds` and on `flush()`; one runs at a time.
  `retry(key)` puts a failed item back to `pending` (attempts from 0) and flushes; `discard(key)`
  removes an item that is not `sending`.
- With a `store` (any `QueryCacheStore`), the outbox reads it as soon as it is made and writes
  nothing before that read, so what an earlier run left is never overwritten; `restore()` waits for
  it and returns how many items came back, placed before any enqueued since. From then on every
  change writes `{"format":"molda-outbox","version":1,"items":[{"idempotency_key","input",
  "enqueued_at","state","attempts"}]}` (the input through `MoldaJSON` / `MoldaJson`); a `sending`
  item is written `pending`, the error is not written, and with no item the store is removed.
  `clear()` (sign-out) empties it and removes the store; a send in flight finishes and its item is
  not put back.
- Outside an outbox a mutation is still never retried ("Mutation" above).

### Optimistic items (`OptimisticItems`)

`Mutation.state` follows only the latest send; a chat needs each message's own. `OptimisticItems`
works on an `InfinitePages` cache entry (a newest-first list) through the app's `items` and
`replacingItems` (the generated page type is the app's), and identifies items by `id` (and, when
the server echoes it, `clientId`):

- `insert(item)` puts the item first in the first loaded page, `sending`; with no page loaded it
  is only tracked and appears when the first page arrives.
- `confirm(clientId, serverItem)` replaces the optimistic item and forgets its status; when the
  server's item is already listed (a realtime event came first), the optimistic one is removed.
  `upsert(serverItem)` (an event's fetched item) replaces the item with its id, or the optimistic
  one carrying its `clientId`, else goes first. Neither ever shows an item twice.
- `fail(clientId)` → `failed`, `markSending(clientId)` (a retry) → `sending`, `remove(clientId)`
  (a discard) drops it.
- A refetch replaces the pages with the server's; `QueryClient` then applies the helper's overlay
  (an internal hook on every fetched answer of the key), so each item still `sending` or `failed`
  and absent from the server's pages is put back first. `close()` removes the overlay.
- A chat send that goes through `QueryClient.mutation` instead of an outbox passes
  `invalidates: []`: the default (the tag's reads) would refetch the whole list on every message,
  when `confirm` already put the server's item in place.
