<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/native-molda</h1>
  <p>A typed client for SwiftUI and Compose, generated from your OpenAPI document.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/native-molda"><img src="https://img.shields.io/npm/v/@turystack/native-molda" alt="npm version" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/native-molda/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/tests.yml"><img src="https://github.com/turystack/native-molda/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/ios.yml"><img src="https://github.com/turystack/native-molda/actions/workflows/ios.yml/badge.svg?branch=main" alt="iOS" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/android.yml"><img src="https://github.com/turystack/native-molda/actions/workflows/android.yml/badge.svg?branch=main" alt="Android" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/build.yml"><img src="https://github.com/turystack/native-molda/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/native-molda/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/typescript%20coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.swift.org"><img src="https://img.shields.io/badge/Swift-F05138?logo=swift&amp;logoColor=white" alt="Swift" /></a>
    <a href="https://kotlinlang.org"><img src="https://img.shields.io/badge/Kotlin-7F52FF?logo=kotlin&amp;logoColor=white" alt="Kotlin" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/native-molda/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/native-molda">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/native-molda">npm</a> ·
    <a href="https://github.com/turystack/native-molda/issues">Issues</a>
  </p>
</div>

## What it solves

- **One model, two platforms:** iOS and Android get the same types, names, validation rules and behaviour on the wire.
- **Errors with their codes:** each operation lists the codes it can answer, as an open enum.
- **Server state included:** queries, pages and mutations with a cache, as TanStack Query on the web.
- **An API that grows:** a value this build does not know decodes as `unknown`, and the app keeps running.
- **Runtime tested once:** the same cases run in Swift and in Kotlin.

## Installation

```bash
pnpm add -D @turystack/native-molda
```

## Configuration

`native-molda.config.ts` sits in the app's folder and names the document, the output and the platforms:

```ts
// native-molda.config.ts
import { defineConfig } from '@turystack/native-molda'
import { pluginKotlin } from '@turystack/native-molda/kotlin'
import { pluginSwift } from '@turystack/native-molda/swift'

export default defineConfig({
  input: { path: '../../apps/api/openapi/customer.json' },
  output: { path: './generated', clean: true },
  plugins: [
    pluginSwift({ module: 'CustomerApi', facade: 'CustomerClient', output: 'ios/Sources' }),
    pluginKotlin({ packageName: 'com.acme.customer.api', facade: 'CustomerClient', output: 'android/src/main/kotlin' }),
  ],
})
```

Here the config is `apps/mobile/native-molda.config.ts` and reads `apps/api/openapi/customer.json`, the document the API
publishes for one audience (`apps/api/openapi/<audience>.json`). An app that talks to several exports a list,
`defineConfig([{ … }, { … }])`, one config and one output per document. Then:

```bash
pnpm native-molda generate                     # reads ./native-molda.config.ts
pnpm native-molda generate --config other.ts   # or the file given
pnpm native-molda check                        # exits 1 when a generated file is out of date; writes nothing
```

The Swift files land in `generated/ios/Sources/CustomerApi/`, the Kotlin ones in
`generated/android/src/main/kotlin/com/acme/customer/api/`. A run writes every file again and removes the ones it
wrote before and no longer writes; nothing outside the output is touched. In code they are `generateAll()` and
`staleFiles()`.

- `input` is `{ path }` (YAML or JSON, OpenAPI 3.0 or 3.1), `{ url }` or `{ document }`; external `$ref`s are
  bundled.
- `filter: { include, exclude }` keeps operations by `tags`, `operationIds`, `paths` or `methods`; schemas no kept
  operation reaches are dropped.
- `pluginSwift` and `pluginKotlin` take `facade`, the client's type name. Without it both use the document title in
  PascalCase plus `Api`, so iOS and Android construct the same type.
- An app with two clients (`auth` and `customer`) lists one config per document. Give each Swift client a `facade`
  that is not its `module` (`module: 'AuthApi', facade: 'AuthClient'`): a type both declare is written
  `AuthApi.OrganizationKind`, which does not compile when the client is called `AuthApi` too (the generation warns).
  Both clients take the same `BearerAuthMiddleware` instance: one instance each would refresh the session twice.
- Both also take `query` (default `true`): the server-state helpers. `query: false` leaves them out, and the app
  needs only the runtime itself.
- And `nativeUI` (default `false`): `nativeUI: true` adds each enum's values as native-ui options
  (`OrderStatus.options`). The generated code still never imports native-ui. `pluginSwiftNativeUI` and
  `pluginKotlinNativeUI` are the same plugins, listed alone.
- And `nativeI18n` (default `false`): `nativeI18n: true` adds `label` on every enum value and option and `message` on
  every validation issue, read through native-i18n's `TuryWords` ("Words through native-i18n"). Only those files
  import native-i18n; without the option nothing does. `pluginSwiftNativeI18n` and `pluginKotlinNativeI18n` are the
  same plugins, listed alone.
- `format` (none by default) runs formatters over the generated sources before they are written:
  `format: [swiftFormat(), ktlint()]`, both imported from `@turystack/native-molda` (Xcode's `xcrun swift-format format --in-place` and
  `ktlint --format`; `swiftFormat({ command: ['swift-format', '-i'] })` replaces the command), or any
  `{ name, extensions: ['.swift'], command: ['program', '--flag'] }`, whose command gets the files' paths appended. A
  formatter that fails (does not start, exits with another code than 0) fails the run with its exit code and first
  lines, and nothing is written. `ktlint()` formats and does not lint: its exit 1 for violations ktlint cannot fix (a
  line over 140 columns) passes, the files formatted; a file it cannot parse or a rule that crashed still fails. Run
  `ktlint` on its own to lint. An optional `accepts({ code, output })` gives any formatter the same say.
- `native-molda generate` prints, after its summary, how long each phase took (`config`, `parse`, `model`, each plugin, each
  formatter, `write`); `generate()` returns them as `timings`.
- A build warning goes to the console: an inline union variant with no `const` or `enum` for the discriminator
  property is generated, but no value selects it, so an answer of that shape decodes as the union's unknown case.
  Give the variant a `const`, or make it a component the mapping names.

## Generated files

For every document it writes:

- **types**: a struct (Swift) or a `@Serializable` data class (Kotlin) per schema, open enums, discriminated
  unions, PATCH fields that tell absent from `null`;
- **validation**: the Zod equivalent, with Zod's issue codes (`too_small`, `invalid_format`, …);
- **a client**: `api.<tag>.<operation>()`, with the operation's error codes as an open enum;
- **server state**: `api.<tag>.<operation>Query(…)`, `…InfiniteQuery(…)` and `…Mutation(…)`, the requests a
  `QueryClient` (the native TanStack Query) caches, pages and invalidates;
- **labels**: an i18n key for every enum value (`order.enums.OrderStatus.shipped`) and, with `nativeUI: true`, each
  enum's values as native-ui picker options; with `nativeI18n: true`, each value's words and each validation issue's
  message read through native-i18n.

Generated code depends only on its platform's runtime: `MoldaRuntime` (a Swift package with no third-party
dependency) and `molda-runtime` (Kotlin/JVM, on kotlinx.serialization, kotlinx.datetime and Ktor client core); the
server-state helpers also need `MoldaQuery` (a product of the same package) and `molda-query` (an artifact of the
same build).

## Adding the runtime

**Xcode / SwiftPM.** The runtimes come in the npm package. Add `node_modules/@turystack/native-molda/runtime/swift` as a local package (Xcode: File → Add Package Dependencies → Add
Local…), or in `Package.swift`:

```swift
dependencies: [
    .package(path: "node_modules/@turystack/native-molda/runtime/swift"),
],
targets: [
    .target(
        name: "CustomerApi",
        dependencies: [
            .product(name: "MoldaRuntime", package: "swift"),
            .product(name: "MoldaQuery", package: "swift"),
        ],
        path: "generated/ios/Sources/CustomerApi"
    ),
]
```

The package needs Swift 6 (tools 6.0) and targets iOS 17 and macOS 14. `MoldaQuery` is needed only with the
server-state helpers (`query: false` drops them). `MoldaRealtime` (realtime events, "Realtime chat") is a product of
the same package an app adds only when it listens to events.

**Gradle / Android.** Include the runtime build in `settings.gradle.kts` and depend on it from the module that
compiles the generated sources, which needs the Kotlin serialization plugin and a Ktor engine:

```kotlin
// settings.gradle.kts
includeBuild("node_modules/@turystack/native-molda/runtime/kotlin")

// build.gradle.kts of the module
plugins {
    id("org.jetbrains.kotlin.plugin.serialization") version "2.1.21"
}

kotlin.sourceSets.named("main") { kotlin.srcDir("generated/android/src/main/kotlin") }

dependencies {
    implementation("com.turystack.molda:molda-runtime:0.1.0")
    implementation("com.turystack.molda:molda-query:0.1.0")
    implementation("io.ktor:ktor-client-okhttp:3.1.3")
}
```

The runtime is Kotlin 2.1, compiled to Java 17 bytecode against the Java 17 API (what Android's desugared library
covers). Realtime events ("Realtime chat") are `com.turystack.molda:molda-realtime:0.1.0`, of the same build, with a
Ktor engine that has WebSockets (`ktor-client-okhttp`).

## The generated surface

The snippets below use the client of `fixtures/edge-cases.yaml` (`EdgeCasesApi`); each one is compiled and run by
the end-to-end gates, word for word.

### Calling

A tag is a property of the facade, an operation a method of it. Middlewares sign, localise and retry requests.

```swift
let api = EdgeCasesApi(configuration: ClientConfiguration(
    baseURL: URL(string: EdgeCasesApi.servers[0])!,
    middlewares: [BearerAuthMiddleware(provider: session), LocaleMiddleware { "pt-BR" }]
))
```

```swift
let page = try await api.order.listOrders(status: .open)
let orders: [Order] = page.data
```

```kotlin
val api = EdgeCasesApi(
    ClientConfiguration(
        baseUrl = EdgeCasesApi.servers.first(),
        middlewares = listOf(
            BearerAuthMiddleware(token = { session.accessToken() }, refresh = { session.refresh() }),
            LocaleMiddleware { "pt-BR" },
        ),
    ),
)
```

```kotlin
val page = api.order.listOrders(status = ListOrdersStatus.Open)
val orders: List<Order> = page.data
```

A POST or PATCH that declares an `Idempotency-Key` header is idempotent too: its call takes an optional
`idempotencyKey` (`createOrder(body:idempotencyKey:)`), sends the caller's or a new UUID made once for the call, and
every retry of the call repeats it. `BearerAuthMiddleware` refreshes once for every concurrent 401; `RetryMiddleware` retries an idempotent request once
on a network failure, a 5xx, a 408 or a 429 (after `Retry-After`, up to 5 s); `RequestIdMiddleware` stamps a request
id. Each attempt has a 10 s timeout. No middleware is there by default. Leave `RetryMiddleware` out when the app
reads through a `QueryClient`: its `QueryRetry.runtime` already retries by the same rule, and both together try a
read four times.

### Server state

The app makes one `QueryClient` (Swift `QueryClient()`, Kotlin `QueryClient(applicationScope)`); generated code
never makes one. Each GET is `<operation>Query(…)`, a paginated one also `<operation>InfiniteQuery(…)`, each write
`<operation>Mutation(…)`, whose body is its input. A write refetches its tag's reads unless `invalidates` names other
prefixes.

```swift
let orders = queryClient.infiniteQuery(api.order.listOrdersInfiniteQuery(status: .open))   // pages through next_cursor
let createOrder = queryClient.mutation(api.order.createOrderMutation())                   // refetches the order reads
```

```kotlin
val orders = queryClient.infiniteQuery(api.order.listOrdersInfiniteQuery(status = ListOrdersStatus.Open))   // pages through next_cursor
val createOrder = queryClient.mutation(api.order.createOrderMutation())                                    // refetches the order reads
```

A read is cached under `[<tag>, <operation>]` and its path and query parameters as the request writes them
(`order/listOrders/infinite?status=open`), so two screens asking the same thing share one request. A read sent with a
body (a search as a POST) has no key yet, and gets a mutation helper.

### Errors and their codes

An error answer is `MoldaError.api(ApiError)` in Swift and `ApiException` in Kotlin, with `status`, the catalogue
`code`, `message`, `fieldErrors`, `metadata` and `retryAfter`. An operation that declares codes (an `allOf` that
narrows `code`, or `x-error-codes`) gets `<Operation>ErrorCode`, an open enum of them:

```swift
let input = OrderInput(total: Money(amount: Decimal(string: "19.90")!, currency: "BRL"), lines: [OrderInputLines(sku: "A-1")])
do {
    let order = try await api.order.createOrder(body: input)
    return "placed \(order.orderId)"
} catch let MoldaError.api(error) where error.code == "order.limit_reached" {
    return "limit reached: \(error.message)"
} catch {
    switch CreateOrderErrorCode(error) {
    case .orderInvalidTotal: return "check the total"
    case .unknown(let code): return "a code this build does not know: \(code)"
    default: throw error
    }
}
```

```kotlin
val input = OrderInput(total = Money(BigDecimal("19.90"), "BRL"), lines = listOf(OrderInputLines(sku = "A-1")))
return try {
    val order = api.order.createOrder(input)
    "placed ${order.orderId}"
} catch (exception: ApiException) {
    when (CreateOrderErrorCode.of(exception)) {
        CreateOrderErrorCode.OrderLimitReached -> "limit reached: ${exception.message}"
        CreateOrderErrorCode.OrderInvalidTotal -> "check the total"
        is CreateOrderErrorCode.Unknown -> "a code this build does not know: ${exception.code}"
        else -> throw exception
    }
}
```

`error.isUnexpected` is true for anything that is not a 4xx: a 5xx, a network failure, an answer that does not
decode.

### Open enums

Every enum and every discriminated union is open: a value this build does not know decodes as `unknown` with the
raw value, and is written back unchanged. `x-fallback` gives `resolved`, the value to show instead:

```swift
switch order.status {
case .draft, .placed: return "in progress"
case .shipped: return "on its way"
case .unknown(let raw): return "\(raw), shown as \(order.status.resolved)"
}
```

```kotlin
return when (val status = order.status) {
    OrderStatus.Draft, OrderStatus.Placed -> "in progress"
    OrderStatus.Shipped -> "on its way"
    is OrderStatus.Unknown -> "${status.raw}, shown as ${status.resolved().raw}"
}
```

### PATCH: absent, null or a value

An optional nullable property of a body the client sends is a `Field`: `absent` (never written), `null`, or a
value.

```swift
// `note` becomes null, `priority` 3, `total` is left as it is (absent is never written).
let body = UpdateOrderBody(note: .null, priority: .value(.value3))
let order = try await api.order.updateOrder(orderId: orderId, body: body)
```

```kotlin
// `note` becomes null, `priority` 3, `total` is left as it is (absent is never written).
val body = UpdateOrderBody(note = Field.Null, priority = Field.Value(Priority.Value3))
val order = api.order.updateOrder(orderId, body)
```

### Validation

`Validation.safeParse` checks a value against its schema's rules and reports Zod's issues, each with its path. With
`validateRequests: true` in the configuration, the client checks every body before sending it and fails with
`.validation` / `ValidationException` instead.

```swift
let input = OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])
switch Validation.safeParse(input) {
case .success:
    return []
case .failure(let issues):
    // [ValidationIssue(path: ["total", "currency"], code: "too_small", params: ["minimum": "3", …])]
    return issues
}
```

```kotlin
val input = OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())
return when (val result = Validation.safeParse(input)) {
    is ValidationResult.Success -> emptyList()
    // [ValidationIssue(path=[total, currency], code=too_small, params={minimum=3, …})]
    is ValidationResult.Failure -> result.issues
}
```

### Decoding a payload yourself

A cached answer or a push payload decodes as the client decodes answers: a missing nullable key is `nil`/`null`, an
unknown key is ignored. In Kotlin use `MoldaDecodingJson` (`MoldaJson` writes, and is strict on a missing required
nullable key):

```swift
let page = try MoldaJSON.decoder().decode(ListOrdersResponse.self, from: data)
```

```kotlin
val page = MoldaDecodingJson.decodeFromString(ListOrdersResponse.serializer(), text)
```

### Labels and native-ui options

Every enum value has an i18n key, `<namespace>.enums.<Type>.<case>`. The namespace is the tag that owns the enum
(here `order`). A value this build does not know has one neutral key, `molda.enums.unknown`. Here the app passes its
own words, by key, from a string catalogue, a dictionary or a remote catalogue; with `nativeI18n: true` they come from
native-i18n instead ("Words through native-i18n"). With `nativeUI: true`, each enum lists its values as options.
native-ui's `TurySelectOption`, `TurySegmentOption` and `TuryChipGroupOption` need only an `id` and a `label`:

```swift
let words: (String) -> String? = { catalogue[$0] }        // the app's own words, by key
let badge = order.status.label(words)                      // "order.enums.OrderStatus.shipped" → "Enviado"
let options = OrderStatus.options(including: order.status).map { TurySelectOption(id: $0.id, label: $0.label(words)) }
let picked = OrderStatus(optionId: selectedId)             // the Select's value back as the enum
```

```kotlin
val words: (String) -> String? = { catalogue[it] }       // the app's own words, by key
val badge = order.status.label(words)                     // "order.enums.OrderStatus.shipped" → "Enviado"
val options = OrderStatus.options(including = order.status).map { SelectOption(id = it.id, label = it.label(words)) }
val picked = OrderStatus.fromOptionId(selectedId)         // the Select's value back as the enum
```

`label` reads the value's own words, else its raw value. An unknown value reads the neutral words.
`options(including:)` adds an unknown current value last, so the picker still draws it. `resolved` (the `x-fallback`)
has its own key: `order.status.resolved.labelKey`.

### Form fields

Each issue has a `messageKey`. It is the key react-i18n's `transfer.rowError(code)` reads, so the web's words serve
the app too: the code itself, or the format's own key for `invalid_format` (`invalid_email`, `invalid_url`, …).
`only` judges one step of a form. `issues(for:)` (Kotlin `issuesFor`) gives one field's issues, by its dotted path:

```swift
let input = OrderInput(total: Money(amount: 10, currency: "R$"), lines: [])
let step = Validation.safeParse(input, only: ["lines"])                       // this step's fields only: passes
let currency = Validation.safeParse(input).issues(for: "total.currency")      // what the field shows
let messages = currency.map { words($0.messageKey) }                          // "too_small" → react-i18n's words
```

```kotlin
val input = OrderInput(total = Money(BigDecimal("10"), "R$"), lines = emptyList())
val step = Validation.safeParse(input, only = listOf("lines"))                // this step's fields only: passes
val currency = Validation.safeParse(input).issuesFor("total.currency")        // what the field shows
val messages = currency.map { words(it.messageKey) }                          // "too_small" → react-i18n's words
```

`only: ["total"]` keeps `total` and everything under it. `byField` groups every issue under its dotted path.

### Files and progress

An operation with a multipart or binary body, or with a binary answer, takes an optional `progress` handler as its last
argument, and an optional `timeout` just before it. The default transports call the handler as the body goes up and the
answer comes down. A download is the raw bytes:

```swift
let attachment = try await api.upload.uploadAttachment(body: UploadAttachmentBody(file: photo, caption: "receipt")) { progress in
    bar.update(progress.fractionCompleted)                 // any thread: hop to the main actor to draw
}
let file = try await api.upload.downloadAttachment(attachmentId: attachment.attachmentId.uuidString) { bar.update($0.fractionCompleted) }
```

```kotlin
val attachment = api.upload.uploadAttachment(UploadAttachmentBody(file = photo, caption = "receipt")) { progress ->
    bar.update(progress.fractionCompleted)                // any thread: post to the main one to draw
}
val file = api.upload.downloadAttachment(attachment.attachmentId.toString()) { bar.update(it.fractionCompleted) }
```

`TransferProgress` has `direction` (upload or download), `completedBytes`, `totalBytes` (`nil`/`null` without a
`Content-Length`) and `fractionCompleted` (0 to 1). The last download report carries every byte read. A custom
transport reads the handler from `request.progress`.

The configuration's `timeout` (10 s by default) bounds each attempt, the whole transfer included. A large file gets a
longer one for that call alone:

```swift
let file = try await api.upload.downloadAttachment(attachmentId: attachmentId, timeout: .seconds(30)) { bar.update($0.fractionCompleted) }
```

```kotlin
val file = api.upload.downloadAttachment(attachmentId, timeout = 30.seconds) { bar.update(it.fractionCompleted) }
```

- `timeout` is a `Duration` on Swift and a `kotlin.time.Duration` on Kotlin; `nil`/`null` keeps the configuration's.
  It bounds each attempt, as the configuration's does, and a custom transport reads it from `request.timeout`.
- When a parameter of the operation is already named `timeout` (or `progress`), the argument is `transferTimeout`
  (`transferProgress`) on both platforms.
- A retry sends the file again, and its progress starts again from 0.

### Logging

`LoggingMiddleware` hands the app one record per call: the method, the path as the document writes it
(`/uploads/{attachment_id}/content`, never the id), the status, the duration and the request id. Headers and bodies
stay out unless `includeHeaders` / `includeBodies` asks for them; then authorization, cookies, tokens, passwords and
the app's `redactedKeys` read `[REDACTED]`, and so do OAuth's `code` and `state` in what the app sends (an error's
`code` in the answer stays: it is the catalogue code). In every other text each value of a query string is masked where
it stands (`Location: …/callback?code=[REDACTED]&state=[REDACTED]`, a presigned URL's signature). The request's own
query string is never read. The masking is a list of secrets: any other field in a body is logged as it is unless its
key is in `redactedKeys`, which is why bodies are off by default.

```swift
let logged = EdgeCasesApi(configuration: ClientConfiguration(
    baseURL: URL(string: EdgeCasesApi.servers[0])!,
    middlewares: [RequestIdMiddleware(), LoggingMiddleware { record in report(record.line) }]   // GET /uploads/{attachment_id}/content 200 12 ms request-id=…
))
```

```kotlin
val logged = EdgeCasesApi(
    ClientConfiguration(
        baseUrl = EdgeCasesApi.servers.first(),
        middlewares = listOf(RequestIdMiddleware(), LoggingMiddleware { record -> report(record.line) }),   // GET /uploads/{attachment_id}/content 200 12 ms request-id=…
    ),
)
```

Placed before `RetryMiddleware` it logs a call once; after it, each attempt. `record` also has `status`, `outcome`
(`response`, `networkFailure`, `cancelled`), `duration`, `requestId`, and the masked headers and bodies when asked.

### Offline cache and the inspector

Given a `QueryPersistence`, the `QueryClient` writes its answers to a file a second after they change and reads them
back at start, so an app opened offline shows what it last read; each comes back stale, shown at once while it is
fetched again. `inspect()` is a read-only picture of the cache for a debug screen or a log.

```swift
let queryClient = QueryClient(persistence: QueryPersistence(
    store: FileQueryCacheStore(url: cacheFile),
    buster: "build-42",
    shouldPersist: { key in key.path.first == "order" }   // the reads that may go to disk, named by the app
))
await queryClient.restorePersisted()                       // at start: the last answers, stale until fetched again
for line in queryClient.inspect().lines { report(line) }   // order/listOrders?status=open success observers=1 fresh persisted
```

```kotlin
val queryClient = QueryClient(
    applicationScope,
    persistence = QueryPersistence(FileQueryCacheStore(cacheFile), buster = "build-42") { key ->
        key.path.firstOrNull() == "order"   // the reads that may go to disk, named by the app
    },
)
queryClient.restorePersisted()                           // at start: the last answers, stale until fetched again
for (line in queryClient.inspect().lines) report(line)   // order/listOrders?status=open success observers=1 fresh persisted
```

- `shouldPersist` has no default: an answer on disk outlives the session, so the app names the reads it writes (by
  key or prefix) and a profile or a session list stays off the disk unless it is named.
- `buster` names the app's build or schema: a file written under another one is dropped whole (unless this run already
  wrote its own). `maxAge` (24 h) drops an older answer, `throttle` (1 s) groups the writes.
- Only answers are written: never an error, a placeholder or a mutation. A read whose refetch failed keeps its last
  good answer in the file, as in memory. `clear()`, on sign-out, removes the file at once, even mid-restore. On
  Android, replacing a client instead of clearing it: `close()` the old one, so it never writes again.
- `persistNow()` writes at once (the app going to the background). `MemoryQueryCacheStore` holds it in memory for
  tests and previews; any `QueryCacheStore` (read, write, remove) can replace the file.
- Every generated read can be persisted: Swift's answers are `Codable`, and the Kotlin helpers pass their answer's
  serializer (`QueryRequest(key, serializer) { … }`).

### Types on each platform

| OpenAPI | Swift | Kotlin |
|---|---|---|
| `integer` (`int64`, the default) / `int32` | `Int64` / `Int32` | `Long` / `Int` |
| `number` (`double`, the default) / `float` / `decimal` | `Double` / `Float` / `Decimal` | `Double` / `Float` / `BigDecimal` |
| `string` `date` / `date-time` / `uuid` | `CalendarDate` / `Date` / `UUID` | `LocalDate` / `Instant` / `UUID` |
| `string` `byte` / `binary` | `Data` | `ByteArray` (base64 in JSON) |
| `string` `decimal` | `Decimal` (a JSON string) | `BigDecimal` (a JSON string) |
| no type | `JSONValue` | `JsonElement` |
| optional nullable in a sent body | `Field<T>` | `Field<T>` |

On the wire both write snake_case through explicit keys, a date-time in UTC with milliseconds, a UUID in lowercase,
bytes in padded standard base64, a decimal in its shortest plain digits, and never escape `/`.

## Words through native-i18n

With `nativeI18n: true`, the generated code reads its words from native-i18n's `TuryWords` (`../native-i18n`), so the
app registers its own words once and passes no words map. `value.label` reads the app's words for the value's key, else
native-i18n's, else the raw value; an unknown value reads `molda.enums.unknown`, which native-i18n ships ("Other",
"Outro", "Otro", "Autre", "Sonstiges"). `issue.message` reads `transfer.rowError.<messageKey>`: native-i18n ships react-i18n's
`transfer.rowError(code)` words for every `messageKey`, in the five languages of native-i18n. An option has `label` too.

```swift
TuryWords.register(["order.enums.OrderStatus.shipped": "Enviado"], localization: "pt-BR")   // the app's words, once
let badge = order.status.label                                                              // "Enviado"; an unknown value: "Outro"
let messages = Validation.safeParse(input).issues(for: "total.currency").map(\.message)    // ["Curto ou pequeno demais"]
```

```kotlin
TuryWords.register("pt-BR", mapOf("order.enums.OrderStatus.shipped" to "Enviado"))         // the app's words, once
val badge = order.status.label                                                             // "Enviado"; an unknown value: "Outro"
val messages = Validation.safeParse(input).issuesFor("total.currency").map { it.message }  // ["Curto ou pequeno demais"]
```

- The app's words win over native-i18n's for any key (`transfer.rowError.too_small`, `molda.enums.unknown`), and a
  later registration wins over an earlier one. On iOS they come from a dictionary or the app's String Catalog
  (`TuryWords.register(bundle: .main)`); on Android from a map per language (a resource name cannot hold a dot).
- The locale: on iOS `TuryWords.locale` (`nil`, the default, is the system's); on Android `TuryWords.install(context,
  locale)` in `Application.onCreate` reads native-i18n's words for the locale. Set it where `TuryFormat.locale` is set.
- The generated module depends on native-i18n: the `NativeI18n` product of `.package(path: "../native-i18n")` beside
  `MoldaRuntime` (iOS 18, the package's floor), and native-i18n's `nativei18n` module in the Android build, as
  native-ui includes it.

## Realtime chat

A chat with an optimistic UX takes four pieces, the same on both platforms: realtime events from an AWS AppSync Events
API (`RealtimeClient`, in `MoldaRealtime` / `molda-realtime`), the idempotency key of the send (above), an outbox that
keeps sends made offline (`Outbox`) and each message's own status in the list (`OptimisticItems`), both in
`MoldaQuery` / `molda-query`. An event carries ids only: the app fetches the message through the API and puts it in
the list. `ARCHITECTURE.md` ("Realtime chat") has every rule. The API names below (`listMessagesInfiniteQuery`,
`sendMessage`, `Message`) stand for the app's own generated ones; `ChatExampleTests.swift` and `ChatExampleTest.kt`
(in the runtimes' realtime tests) run the same flow against a scripted server.

```swift
// Once, beside the QueryClient: one WebSocket for every channel.
let realtime = RealtimeClient(
    configuration: RealtimeConfiguration(httpEndpoint: URL(string: "https://abc.appsync-api.us-east-1.amazonaws.com/event")!)!,
    authorization: .token(session),            // the BearerTokenProvider BearerAuthMiddleware reads
    queryClient: queryClient                   // a reconnection refetches what the gap may have changed
)
realtime.connect()
let personal = realtime.subscribe("/chat/user/\(userId)")

// The conversation screen.
let request = api.message.listMessagesInfiniteQuery(conversationId: conversationId)
let list = queryClient.infiniteQuery(request)
let messages = OptimisticItems<ListMessagesResponse, Message>(
    client: queryClient,
    key: request.key,
    items: { $0.data },
    replacingItems: { page, items in var page = page; page.data = items; return page },
    id: { $0.messageId },
    clientId: { $0.clientMessageId }
)
let outbox = Outbox<SendMessageBody, Message>(   // usually one per app; here one screen's
    store: FileQueryCacheStore(url: outboxFile),
    connectivity: realtime,                      // flushed when the connection comes back
    send: { body, key in try await api.message.sendMessage(conversationId: body.conversationId, body: body, idempotencyKey: key) },
    onSent: { item, sent in messages.confirm(clientId: item.idempotencyKey, with: sent) },
    onFailed: { item, _ in messages.fail(clientId: item.idempotencyKey) }
)
let room = realtime.subscribe("/chat/conversation/\(conversationId)")
let created = realtime.on("message.created") { event in
    guard event.channel == room.channel, let id = event.payload.objectValue?["message_id"]?.stringValue else { return }
    Task { if let message = try? await api.message.getMessage(messageId: id) { messages.upsert(message) } }
}

// Sending: shown at once, `sending`, then replaced by the server's message.
let key = HTTPRequest.newIdempotencyKey()
messages.insert(Message(messageId: key, clientMessageId: key, text: text))
outbox.enqueue(SendMessageBody(conversationId: conversationId, clientMessageId: key, text: text), idempotencyKey: key)

// A failed message's buttons, and leaving the screen.
messages.markSending(clientId: key); outbox.retry(key)
messages.remove(clientId: key); outbox.discard(key)
room.unsubscribe(); created.cancel(); messages.close()
```

```kotlin
val realtime = RealtimeClient(
    applicationScope,
    RealtimeConfiguration.fromHttpEndpoint("https://abc.appsync-api.us-east-1.amazonaws.com/event")!!,
    RealtimeAuthorization.token(session),                              // a BearerTokenProvider
    KtorWebSocketTransport(HttpClient(OkHttp) { install(WebSockets) }),
    queryClient = queryClient,
    appLifecycle = ProcessAppLifecycle(),                              // closes on background, opens on foreground
    connectivity = NetworkConnectivity(connectivityManager),
)
realtime.connect()

val request = api.message.listMessagesInfiniteQuery(conversationId = conversationId)
val messages = OptimisticItems<ListMessagesResponse, Message>(
    queryClient,
    request.key,
    items = { it.data },
    replacingItems = { page, items -> page.copy(data = items) },
    id = { it.messageId },
    clientId = { it.clientMessageId },
)
val outbox = Outbox(
    applicationScope,
    SendMessageBody.serializer(),
    store = FileQueryCacheStore(File(context.noBackupFilesDir, "outbox.json")),
    connectivity = realtime,
    send = { body, key -> api.message.sendMessage(body.conversationId, body, idempotencyKey = key) },
    onSent = { item, sent -> messages.confirm(item.idempotencyKey, sent) },
    onFailed = { item, _ -> messages.fail(item.idempotencyKey) },
)
val room = realtime.subscribe("/chat/conversation/$conversationId")
val created = realtime.on("message.created") { event ->
    val id = event.decode(MessageCreated.serializer()).messageId
    applicationScope.launch { runCatching { api.message.getMessage(id) }.onSuccess(messages::upsert) }
}

val key = HttpRequest.newIdempotencyKey()
messages.insert(Message(messageId = key, clientMessageId = key, text = text))
outbox.enqueue(SendMessageBody(conversationId, key, text), key)
```

- **Realtime.** The connection follows the guide's protocol: subprotocols `aws-appsync-event-ws` and
  `header-<base64url authorization>`, `connection_init` and its ack, a `ka` every minute (none within
  `connectionTimeoutMs` opens a new connection). A lost one is opened again after 1 s, doubling to 30 s, with jitter;
  the network coming back skips the wait. Every channel is subscribed again, and each reconnection invalidates
  `invalidatesOnReconnect` (every read by default) in the `QueryClient`. `state` is `disconnected`, `connecting`,
  `connected` or `reconnecting`; each subscription is `pending`, `active`, `failed` (the server's `errorType` and
  `message`: an `Unauthorized` refusal refreshes the token and tries once more, any other is left to a new
  `subscribe`) or `closed`. The app in the background closes the connection; back in the foreground it opens it.
  `reset()` on sign-out lets every channel go. AppSync allows 200 subscriptions per connection by default, an
  adjustable quota (https://docs.aws.amazon.com/general/latest/gr/appsync.html).
- **Outbox.** Sends one item at a time, in order, each with its idempotency key; no answer, a 5xx, a 408 or a 429 keeps
  it `pending` for the next flush (an enqueue, a reconnection, the foreground, `flush()`), up to `maximumAttempts` (5);
  any other failure is `failed`, for `retry` or `discard`. With a `store`, what waits survives the process.
- **Optimistic items.** `insert`, `confirm`, `fail`, `markSending`, `remove`, `upsert`; `statuses` (by client id) is
  what the list draws as "sending" or "failed, tap to retry". A refetch keeps every unsent item first; a message is
  never shown twice.
- **Without an outbox.** A send through `queryClient.mutation(api.message.sendMessageMutation(conversationId: id,
  invalidates: []))` passes `invalidates: []`: the default (the tag's reads) would refetch the whole list on every
  message, when `confirm` already put the server's in place.
- **Tests and previews.** `ManualRealtimeTransport` plays the server (`acknowledge()`, `deliver(text)`, `drop()`,
  `sent`); `ManualAppLifecycle.enteredBackground()` and `ManualConnectivity.reconnected()` drive the rest.

## Current limits

- A read sent with a body (a GET with a body, a search as a POST) has no query helper: its body is not part of a key
  yet.
- The runtimes are not published: Swift reads them as a local package, Gradle as an included build.
- OpenAPI `head`, `options` and `trace` operations and `cookie` parameters are ignored.
- The `ipv4`, `ipv6`, `duration`, `byte` and `binary` formats have no validation rule.
- A Kotlin data class holding a `ByteArray` compares it by reference (Kotlin arrays have no value equality); Swift's
  `Data` compares by content.
- Server variables stay as `{name}` in `servers`; the app fills them.
- In Swift, a property whose type is a deprecated schema warns in the generated module. Swift cannot silence a use
  inside a declaration that is not itself deprecated. Kotlin's generated files suppress the warning for themselves.
- With `nativeI18n: true` on two Swift modules, a file that imports both reads `issue.message` as ambiguous (each
  module extends `ValidationIssue`); there, write `TuryWords.current.text("transfer.rowError.\(issue.messageKey)")`.
  An enum's `label` is the enum's own, so it never clashes.
- On Android, `TuryWords.current` holds only the app's registered words until `TuryWords.install(context, locale)`
  runs.
- The cache inspector is data (`inspect()`, its `lines`); there is no ready-made debug screen. A list of `lines` in a
  debug build is the whole of one.
- A persisted answer is decoded only when a request for its key is made: `getQueryData` and `getQueryState` do not see
  a restored answer before that (the client has no type for it), and `inspect()` lists it as `restored`.
- The realtime client relies only on what the AppSync Events guide documents: an undocumented `connection_error` or
  `error` message is read as a failed connection, and an authorizer's refusal is recognised by `Unauthorized` in its
  `errorType`. Publishing over the socket is not offered. The default transports (`URLSessionWebSocketTransport`,
  `KtorWebSocketTransport`) are not tested against a live endpoint; the tests use `ManualRealtimeTransport`.
- `swiftFormat()` reads the configuration above the output (`.swift-format`); one inside the output's own folders is
  not seen, since the formatter runs on a copy under `<output>/.molda-format/`.

## Documentation

Options, API reference and examples:

**https://tury.dev/libs/native-molda**

## Development

```bash
pnpm typecheck                                   # tsc --noEmit
pnpm check                                       # Biome
./node_modules/.bin/vitest run <file>.test.ts    # the TypeScript tests, by path (root: src)
pnpm build
(cd runtime/swift && swift test)                 # the Swift runtime, with conformance/*.json
(cd runtime/kotlin && ./gradlew test)            # the Kotlin runtime, with the same cases
node e2e/swift/run.mjs                           # every fixture generated, built and tested in Swift
node e2e/swift/run.mjs --format                  # the same, every module through swift-format first
node e2e/kotlin/run.mjs                          # the same in Kotlin
node e2e/kotlin/run.mjs --format                 # the same, every package through ktlint first
node e2e/parity/run.mjs                          # the two surfaces equal: names, wire names, types
node e2e/cli/run.mjs                             # the built CLI, from dist, on a real config (after pnpm build)
node e2e/native-i18n/run.mjs                     # nativeI18n: EdgeCases against native-i18n, on an iOS simulator and the JVM
```

`conformance/` holds the cases both runtimes read (validation issues, message keys, field paths, query strings, forms,
date-times, bytes, error bodies, retry, logging and redaction, the query cache's timelines and its persistence, the
realtime protocol's frames and backoff) and the
label keys both end-to-end gates read, so a behaviour cannot drift on one platform only. `ARCHITECTURE.md` is the
contract.

The Swift and the Kotlin gates write each fixture's generation time to `.work/generation-times.json` and fail before
building when one takes longer than 10 s (`GENERATION_BUDGET_MILLISECONDS` in `e2e/fixtures.mjs`; the biggest fixture
takes about 0.2 s). `MOLDA_GENERATION_BUDGET_MILLISECONDS=1` shows the check failing.

## License

[MIT](https://github.com/turystack/native-molda/blob/main/LICENSE) © Turystack
