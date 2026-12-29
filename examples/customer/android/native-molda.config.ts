// The Android client of the customer audience: Kotlin files in generated/kotlin/com/acme/customer/api/, which the
// app module compiles against molda-runtime and molda-query.
import { defineConfig } from '@turystack/native-molda'
import { pluginKotlin } from '@turystack/native-molda/kotlin'

export default defineConfig({
  input: { path: '../openapi/customer.json' },
  output: { path: './generated', clean: true },
  plugins: [pluginKotlin({ packageName: 'com.acme.customer.api', output: 'kotlin', nativeUI: true })],
})
