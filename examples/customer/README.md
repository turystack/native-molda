# Customer app: native-molda on a real API

An iOS app (SwiftUI) and an Android app (Jetpack Compose) with the same three screens, both built on the client native-molda
generates from the `customer` audience of a generated Turystack project, and both tested against that project's live
Design mock.

| Tab | Reads and writes | What it shows of native-molda |
| --- | --- | --- |
| Profile | `getCustomerProfileQuery`, `patchCustomerProfileMutation` | `Validation.safeParse` before sending, each issue under its field (`issues(for:)` / `issuesFor`, `messageKey` in the app's words); the server's `fieldErrors` under the same fields; the language as native-ui `Select` options (`options(including:)`); `Field` for the phone (`null` clears it) |
| Sessions | `getCustomerSessionsQuery`, `deleteCustomerSessionsSessionIdMutation`, `postCustomerSessionsRevokeOthersMutation` | a revoke refetches the list through the mutation's default `invalidates` (`session`); method and client through `label(words)`, an unknown value as "Other" |
| Security | `postCustomerProfileChangePasswordMutation`, `postCustomerProfileSendVerificationCodeMutation`, `postCustomerProfileVerifyContactMutation` | a 4xx read as `PostCustomerProfileChangePasswordErrorCode` and shown in the app's words; the OTP code checked before sending; verify overrides `invalidates` with `profile` |

Sign-in is out of scope: the mock answers as a signed-in person. A read or a write that fails with
`access.unauthorized` reaches the app's `QueryClient(sessionExpired:)`, and the app shows a signed-out screen; "Sign in
again" calls `clear()` and refetches.

## Layout

```text
openapi/customer.json          the document, copied (below); both configs read it
words/en.json                  the app's words by key, read by both apps: enum labels, error codes, validation keys
ios/
  native-molda.config.ts              pluginSwift({ module: 'CustomerApi', nativeUI: true }) → CustomerApi/Sources/CustomerApi
  CustomerApi/Package.swift    the only hand-written file of the client package (MoldaRuntime + MoldaQuery)
  CustomerApp.xcodeproj        app + XCUITest targets; local packages: CustomerApi, native-ui/ios, native-molda/runtime/swift
  CustomerApp/                 the app (one file per screen)
  CustomerAppUITests/          the flows against the mock
android/
  native-molda.config.ts              pluginKotlin({ packageName: 'com.acme.customer.api', nativeUI: true }) → generated/kotlin
  settings.gradle.kts          :app; native-ui's :nativeui and native-i18n's :nativei18n from their folders; native-molda/runtime/kotlin included
  app/src/main/…               the app (one file per screen)
  app/src/androidTest/…        the same flows, Compose UI tests on an emulator
run.mjs                        regenerate, build, test
```

`generated/` and `CustomerApi/Sources/` are native-molda's output: never edit them, run `native-molda generate` again.

## Where the document came from

`openapi/customer.json` is a copy of `apps/api/openapi/customer.json` of the Turystack project generated for roadmap
item 25 (`gen-item-25/acme`, in that session's scratchpad), copied on 2026-11-22, md5
`7588505d7758a2f0c70b0a6eb25bde61`. The example reads only the copy; the generated project is needed only to run the
mock for the UI tests.

## Run it

```bash
cd native-molda && pnpm build                  # the CLI the configs run (dist/cli.js)
cd examples/customer
node run.mjs                            # generate both clients, build both apps
node run.mjs --api <acme>/apps/api      # ... and run the UI tests against the live mock
node run.mjs --platform ios --api <acme>/apps/api --out /tmp/proof
```

With `--api`, the script builds the API's workspace dependencies as `pnpm design` does (`pnpm --filter '@acme/api^...'
run build`), starts `src/design.ts` with `tsx` on a free port of 127.0.0.1 (no portless proxy, no Nest, no database),
and stops it at the end. Every UI test resets the mock (`POST /__design/reset`) and picks the scenario it needs
(`POST /__design/scenario`, e.g. `post_customer_profile_change_password` → `denied`).

- **iOS**: `xcodebuild build` for the simulator, then `xcodebuild test` on the simulator `Molda-Customer-Example`
  (created on the newest iOS runtime the first time, shut down at the end if the script booted it). The app reads the
  mock's address from `MOLDA_EXAMPLE_API_URL` (`TEST_RUNNER_…` for the test runner). Each still is
  `xcrun simctl io <device> screenshot`, asked for by the test with a `<name>.request` file.
- **Android**: `./gradlew :app:assembleDebug`, then `:app:connectedDebugAndroidTest` on an emulator the script starts read-only
  (`Medium_Phone_API_35`, `emulator-5610`, killed at the end; `ANDROID_SERIAL` keeps Gradle off any other device). The
  emulator reaches the mock at `10.0.2.2`; the debug manifest allows cleartext. Each still is a `screencap` the test
  runs as the shell user into `/data/local/tmp/molda-example`, pulled at the end.

Everything lands in `--out` (default `.work/`): `screenshots/`, `logs/` (one per step) and `run.json` (each step's
exit code). Build products go to `--work` (default `.work/build/`; Gradle's to `android/build/`). Requirements: Xcode
26 with an iOS 18+ simulator runtime; Android Studio's JDK (`JAVA_HOME`, defaulted) and SDK at
`~/Library/Android/sdk` with an API 35 image.

To open the apps by hand: run the mock (`PORT=4517 node_modules/.bin/tsx src/design.ts` in the API folder), then
`CustomerApp.xcodeproj` (the app defaults to `http://127.0.0.1:4517`) or `android/` in Android Studio (the app defaults
to `http://10.0.2.2:4517`).

## Words

The app supplies every word, by key, from `words/en.json`: native-i18n has no lookup for app keys and does not carry
react-i18n's validation words yet (`ARCHITECTURE.md`, "Changes waiting for review"). The validation keys are react-i18n's
`ROW_ERRORS_EN`, word for word.

## native-ui

Both apps use native-ui as a read-only dependency (iOS: the SwiftPM package; Android: the library module compiled into
this build's `build/`): `TuryProvider`, `TuryLayout` (tabs), `TuryPage`, `TuryCard` with its header, `TuryListRow`,
`TuryBadge`, `TuryInput`, `TuryPasswordInput`, `TuryOtpInput`, `TurySelect`, `TurySegmentedControl`, `TuryButton`,
`TuryAlert`, `TuryErrorState`, `TuryEmptyState`, `TuryLoader` and the spacing tokens. Nothing was drawn in plain
SwiftUI or Compose beyond the stacks (`VStack` / `Column`) that lay those components out.
