// The iOS client of the customer audience: Swift files in CustomerApi/Sources/CustomerApi/, the target
// CustomerApi/Package.swift compiles against MoldaRuntime and MoldaQuery.
import { defineConfig } from '@turystack/native-molda'
import { pluginSwift } from '@turystack/native-molda/swift'

export default defineConfig({
  input: { path: '../openapi/customer.json' },
  output: { path: './CustomerApi', clean: true },
  plugins: [pluginSwift({ module: 'CustomerApi', output: 'Sources', nativeUI: true })],
})
