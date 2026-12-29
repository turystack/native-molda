# Conformance cases

These cases prove the rules in `ARCHITECTURE.md` under "Behaviour both runtimes share" and, for
`query-scenarios.json` and `query-persistence.json`, under "State (phase 2)". The Swift runtime
(`runtime/swift`: `ConformanceTests.swift`, `LoggingTests.swift`, `QueryScenarioTests.swift`) and the
Kotlin runtime (`runtime/kotlin`: `ConformanceTest.kt`, `LoggingTest.kt`; `runtime/kotlin/query`:
`QueryScenarioTest.kt`) both read them. Each case is one test named after its `name`.

To change a behaviour, change `ARCHITECTURE.md` first, then the cases, then both runtimes.
Never edit a case to make a runtime pass.

Every file is JSON. Lists sit under `cases`, except in `datetime.json`.

## validation.json

```json
{ "name": "…", "path": ["owner", "email"], "rules": { "type": "string", "format": "email" },
  "value": "nope", "issues": [{ "path": ["owner", "email"], "code": "invalid_format",
  "params": { "format": "email", "origin": "string" } }] }
```

- `path` is where the rule sits. Every segment before the last is a nested object, read through
  `nested`. The last segment is the helper's `at`.
- `rules.type` is `string`, `number`, `integer`, `array` or `enum`. The other keys are the
  OpenAPI keywords:
  - strings: `minLength`, `maxLength`, `pattern`, `format`;
  - numbers and integers: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`,
    `multipleOf`;
  - arrays: `minItems`, `maxItems`, `uniqueItems`, and `items` (rules for each element).
- `format` uses the OpenAPI name (`uri`, `date-time`). The issue reports Zod's name (`url`,
  `datetime`).
- An `integer` value is a whole JSON number. As in JavaScript, `1.0` is the integer 1.
- An `enum` lists its `values`. A string enum is `available|pending|sold` (`PetStatus` in both
  test suites). An integer enum is `1|2|3` (`ConformancePriority`).
- `issues` is the exact list, in order. Every param is a string.

## query.json

```json
{ "name": "…", "parameters": [{ "name": "ids", "value": ["a", "b"] },
  { "name": "cursor", "value": null }, { "name": "limit", "absent": true }],
  "query": "ids=a&ids=b&cursor=null" }
```

- A parameter is a value, `null`, or `"absent": true`.
- `type` says which platform type the value is handed over as: `integer`, `number` (a double),
  `boolean`, `date-time` (the text is parsed first) or `decimal` (the text is read as Swift's
  `Decimal` / Kotlin's `BigDecimal`). Without a `type`, the value is a string. An array is one
  item per element.
- `query` is the query string without the `?`.
- `type: bytes` hands the value over as bytes (Swift `Data`, Kotlin `ByteArray`); the case writes
  them in hex (`fbff`), so the expected base64 is never the input. The same holds in `form.json`.

## form.json

```json
{ "contentType": { "form": "application/x-www-form-urlencoded", "multipart": "multipart/form-data; boundary=molda-conformance" },
  "form": [{ "name": "…", "fields": [{ "name": "scopes", "value": ["a", "b"] }], "body": "scopes=a&scopes=b" }],
  "multipart": [{ "name": "…", "boundary": "molda-conformance", "parts": [{ "name": "caption", "value": "receipt" }],
    "body": "--molda-conformance\r\nContent-Disposition: form-data; name=\"caption\"\r\n\r\nreceipt\r\n--molda-conformance--\r\n" }] }
```

- `form` builds a `FormURLEncodedBody` (Swift) / `FormUrlEncodedBody` (Kotlin); `multipart` builds
  a `MultipartFormData` with the case's `boundary` injected, text parts only.
- A field is a value, `null` or `"absent": true`, and `type` reads as in `query.json`. `null` and
  absent add nothing; a list adds one entry or part per element under the same name.
- `body` is the exact text on the wire and `contentType` the header the body is sent with.

## bytes.json

```json
{ "json": [{ "name": "…", "hex": "fbff", "json": "\"+/8=\"" }],
  "invalid": [{ "name": "…", "json": "\"-_8=\"" }] }
```

- `json`: the bytes in `hex` are written as the JSON text `json` (padded standard base64, `/`
  never escaped), and that text reads back as the same bytes. Swift goes through `Base64Format`
  and `MoldaJSON`, Kotlin through `Base64ByteArraySerializer` and `MoldaJson`.
- `invalid`: the JSON text must fail to decode as bytes.

## datetime.json

- `parse`: `text`, then `epochMilliseconds` or `"error": true`. Digits finer than a millisecond
  are cut.
- `write`: `epochMilliseconds`, then the `text` written.
- `normalize`: `text` that is parsed, then `written` back.

## error-body.json

- Each case has a `status`, `headers` and `body` text. `error` holds the `ApiError` /
  `ApiException` fields: `status`, `code`, `message`, `fieldErrors`, `metadata`,
  `retryAfterSeconds` and `isUnexpected`.
- A `null` field means none.
- `now` is the clock that HTTP-date `Retry-After` values are read against.

## retry.json

```json
{ "name": "…", "method": "GET", "idempotent": true,
  "outcome": { "kind": "response", "status": 429, "retryAfter": "3" },
  "attempt": 1, "retry": true, "waitMilliseconds": 3000 }
```

- `outcome.kind` is `networkFailure`, `cancelled` or `response`.
- `idempotent`, when present, overrides the method's own answer.
- `attempt` is the attempt that just ended. The first attempt is 1.
- Each runtime's `RetryMiddleware.retryWait` answers the case, at the file's `now`.

## query-scenarios.json

```json
{ "start": "2026-11-22T12:00:00.000Z", "client": { "staleTimeMilliseconds": 30000, "gcTimeMilliseconds": 300000 },
  "scenarios": [{ "name": "…", "fetches": { "role/listRoles": [{ "milliseconds": 100, "failure": "api", "status": 503 }] },
    "events": [{ "at": 0, "do": "observe", "observer": "a", "key": "role/listRoles", "options": { "refetchOnForeground": false } },
      { "at": 30100, "do": "foreground" }, { "at": 30100, "do": "expect", "calls": { "role/listRoles": 1 } }] }] }
```

- Timelines on a virtual clock: Swift's `TestClock` (the client's `now` and `sleep`), Kotlin's test scheduler
  (`runTest`, the client's `Clock` reads its time). The client is made with `client`; time starts at `start`.
- Each event runs at `at` milliseconds, in order. The clock moves to it first, and every timer due on the way fires.
- A key is spelled as `QueryKey.description` writes it: `role/getRole?roleId=1`, names sorted. The empty text is the
  empty prefix, which matches every key.
- Fetch `n` of a key (retries count) follows `fetches[key][n-1]`, else succeeds after 100 ms. An outcome is
  `{ milliseconds, failure?: "network" | "api", status?, code?, retryAfterSeconds? }`.
- A read answers `<key>#<n>`. A paged read (`observeInfinite` with `pageCount`) answers page `p` as `<key>@<p>#<n>`.
  The first page has cursor `null`, page `p` has cursor `p`, and the next cursor is `p+1` while `p+1 < pageCount`.
- Events:
  - `observe`, `stop`, `refetch`, `update` (an observer by name);
  - `setData`, `invalidate` and `cancel` (`key` is a prefix), `clear`;
  - `foreground`, `reconnect`;
  - `observeInfinite`, `fetchNextPage`;
  - `mutate` / `perform` (a `mutation` by name, its `milliseconds`, `failure`/`status`/`code`, `optimistic`
    `{ key, data }`, `invalidates`), `cancelPerform`;
  - `expect`.
- `options`: `staleTimeMilliseconds`, `enabled`, `refetchIntervalMilliseconds`, `keepPrevious`, `placeholder`,
  `refetchOnForeground` (default `true`) and `retry`. `retry` is `never`, or `everyFailure`: 1000 ms after each of
  the first three failures, whatever the error.
- `onSessionExpired: "clear"` makes the `sessionExpired` hook call `clear()` after it counts.
- `expect` checks only what it lists:
  - `calls` (fetches per key), `mutationCalls`, `sessionExpired` (times the hook ran);
  - `observers`: `status`, `isFetching`, `isPlaceholder`, `data`, `error`; for a paged read also `pages`,
    `hasNextPage`, `isFetchingNextPage`;
  - `cache`: `getQueryState` of a key (`status`, `isFetching`, `data`); `null` means not cached;
  - `mutations`: `status`, `data`, `error`.
- `error` is `network`, `decoding`, or the status followed by the code when the answer has one (`401
  access.unauthorized`); `null` means none. A stopped observer is read through `current`, the cache.
- The `about` list at the top of the file says the same, for a reader of the file alone.

## query-persistence.json

Offline persistence and the inspector, replayed by the same players as `query-scenarios.json`, with all of
its events and expectations, on clients that persist into one `MemoryQueryCacheStore` per scenario.

```json
{ "persistence": { "buster": "build-1", "maxAgeMilliseconds": 86400000, "throttleMilliseconds": 1000, "skip": [] },
  "scenarios": [{ "name": "…", "events": [{ "at": 0, "do": "observe", "observer": "a", "key": "role/listRoles" },
    { "at": 1100, "do": "expect", "store": { "format": "molda-query-cache", "version": 1, "buster": "build-1",
      "entries": [{ "path": ["role", "listRoles"], "parameters": {}, "dataUpdatedAt": "2026-11-22T12:00:00.100Z",
        "data": "role/listRoles#1" }] } },
    { "at": 5000, "do": "restart" }, { "at": 5000, "do": "expect", "restoredCount": 1, "inspect": ["role/listRoles restored"] }] }] }
```

- `persistence` is the file's; a scenario's own `persistence` replaces what it names. `skip` lists key prefixes
  `shouldPersist` refuses; the players pass `shouldPersist` always, as an app must (it has no default).
- Events: `writeStore` (`store`, a JSON value written as the store's bytes, or `storeText`), `restart` (every observer
  and write stops, the client goes with everything it had pending, a new one starts over the same store and, unless
  `restore` is `false`, awaits `restorePersisted()`), `restore`, `persistNow`.
- `expect.store` is the store read back as JSON (`null`: no store). It pins the file format on both platforms.
  `expect.restoredCount` is what the last `restorePersisted()` returned; `expect.inspect` the inspection's `lines`.
- A read answers the text `<key>#<n>`, written as a JSON string; a paged read's pages as `{ "pages", "cursors" }`.

## logging.json

```json
{ "keys": [{ "key": "code", "request": true, "response": false }],
  "texts": [{ "text": "/cb?code=abc&state=xyz", "redacted": "/cb?code=[REDACTED]&state=[REDACTED]" }],
  "cases": [{ "name": "…", "options": { "includeBodies": true }, "request": { "method": "POST", "path": "/x",
    "pathTemplate": "/x", "headers": {}, "body": { "password": "p" } }, "answer": { "status": 200, "headers": {} },
    "durationMilliseconds": 12, "record": { "method": "POST", "path": "/x", "status": 200, "outcome": "response",
    "durationMilliseconds": 12, "requestId": null, "requestHeaders": {}, "responseHeaders": {},
    "requestBodyJson": { "password": "[REDACTED]" }, "responseBodyText": null, "line": "POST /x 200 12 ms" } }] }
```

- `keys`: `LogRedaction.isSensitive(key, side, extra)`, on the request side (`request`) and the answer's
  (`response`). `texts`: `LogRedaction.redact(text:)` (Swift) / `LogRedaction.redactText(text)` (Kotlin), the text
  rule every header value, JSON string and template-less path goes through.
- `cases`: the request goes through a `LoggingMiddleware` made with `options` (`includeHeaders`, `includeBodies`,
  `redactedKeys`) to a scripted `answer` (`status`, `headers`, a JSON `body` or a `bodyText`) or a `failure`
  (`network`, `cancelled`). The answer takes `durationMilliseconds` on the middleware's own clock. A request's JSON
  `body` is sent as `application/json`; a `bodyText` with its `bodyContentType`.
- `record` is the one record logged. `requestBodyJson` / `responseBodyJson` compare the body as JSON, whatever the key
  order; `requestBodyText` / `responseBodyText` as text; `null` is none. Headers compare as maps of lowercase names.

## messages.json

```json
{ "name": "…", "issue": { "code": "invalid_format", "params": { "format": "email", "origin": "string" } },
  "messageKey": "invalid_email" }
```

- Each case builds a `ValidationIssue` with the `code` and `params` and checks its `messageKey`.
- The keys are the ones react-i18n's `transfer.rowError(code)` reads (`ROW_ERRORS_EN` in
  `react-i18n/src/component-messages/component-messages.en.ts`).

## fields.json

- `issues` is one list of issues; only their paths matter.
- `only`: `[ValidationIssue].only(paths)` (Swift) / `List<ValidationIssue>.only(paths)` (Kotlin), what
  `Validation.safeParse(value, only:)` keeps. `kept` is the paths left, in order.
- `for`: `issues(for:)` (Swift) / `issuesFor` (Kotlin), one dotted path exactly. `issues` is the paths found.
- `byField`: each dotted path `byField` groups under, with its count. `""` is the value itself.

## labels.json

- Read by the end-to-end gates, not the runtimes: a label key is generated code. `e2e/swift`
  (`LabelTests.swift`) and `e2e/kotlin` (`LabelTest.kt`) decode `value` as the generated enum `type` of
  `fixture` (`EdgeCases` is `fixtures/edge-cases.yaml`, `Parity` is `fixtures/parity.yaml`).
- `labelKey` is the value's key; `optionId`, when given, its option's `id`, which reads back as the same
  value; `resolvedLabelKey`, when given, the key of its `resolved` value (the `x-fallback`).
- `unknownKey` is the runtimes' neutral key.

## upload.json

```json
{ "name": "…", "outcome": { "status": 403, "body": "…", "retryAfterSeconds": 7 }, "attempt": 1, "resigns": 0,
  "freshSignature": false, "decision": { "kind": "failed", "failure": "forbidden", "status": 403 } }
```

- `UploadPolicy.decide` ("Background upload" in `ARCHITECTURE.md`), read by `UploadPolicyTests.swift` and
  `UploadPolicyTest.kt`. `policy` at the top is the policy of every case; a case's own `policy` replaces some of
  its fields. Every duration is in milliseconds.
- `outcome` is `{ "status", "body"?, "retryAfterSeconds"? }` (an answer), `{ "noAnswer": true }` or
  `{ "cancelled": true }`. `freshSignature` is `false` when absent.
- `decision.kind` is `succeeded`, `resign`, `retry` (with `afterMs`), `failed` (with `failure`: `network`,
  `server`, `rejected` or `forbidden`, and `status` for the last three) or `cancelled`.
- `expiry` holds `needsResign` cases: a signature expiring `expiresInMs` from now (`null`: no expiry known).

## realtime.json

The AppSync Events WebSocket protocol as `RealtimeClient` speaks it (ARCHITECTURE.md, "Realtime chat"), read by
`RealtimeClientTests.swift` (`runtime/swift/Tests/MoldaRealtimeTests`) and `RealtimeClientTest.kt`
(`runtime/kotlin/realtime`).

- `subprotocols`: the `headers` (the authorization plus `host`) and the exact `protocols` offered:
  `aws-appsync-event-ws`, then `header-` and the headers as JSON with sorted keys, base64url without padding.
- `frames`: what the client writes for `connection_init`, `subscribe` (`id`, `channel`, `authorization`) and
  `unsubscribe`, compared as JSON.
- `events`: a server `message` (the raw text) and the events it carries, each its `type` (or `null`) and `payload`.
- `backoff`: with `initialMilliseconds` and `maximumMilliseconds`, the wait after `failures` failed tries in a row for
  a `random` in 0…1.
