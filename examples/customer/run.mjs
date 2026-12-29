#!/usr/bin/env node
// Regenerates both clients from openapi/customer.json, builds the iOS and the Android app and, given the generated
// Turystack project the document came from, runs their UI tests against its live Design mock.
//
//     node run.mjs                                            # generate + build both apps
//     node run.mjs --api <acme>/apps/api                      # ... and run the UI tests against the mock
//     node run.mjs --platform ios --api <acme>/apps/api --out <dir>
//
// Options:
//   --platform ios|android|all   which app (default all)
//   --api <dir>                  the generated project's apps/api: the mock is `src/design.ts` there, run without Nest
//   --out <dir>                  screenshots and run.json (default .work/ next to this file)
//   --work <dir>                 build products (DerivedData, Gradle is in android/build) (default .work/build/)
//   --port <n>                   the mock's port (default: a free one)
//   --simulator <name>           the iOS simulator (default Molda-Customer-Example, created on iOS's newest runtime)
//   --avd <name>                 the Android emulator image (default Medium_Phone_API_35), started read-only
//   --no-tests                   build only
//
// Everything this script starts (the mock, a simulator it booted, an emulator it started) it stops at the end,
// even on a failure. Exit 0 only when every step passed.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { symlink, unlink } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'

const HERE = import.meta.dirname
const MOLDA = path.resolve(HERE, '../..')
const IOS = path.join(HERE, 'ios')
const ANDROID = path.join(HERE, 'android')
const JAVA_HOME = process.env.JAVA_HOME ?? '/Applications/Android Studio.app/Contents/jbr/Contents/Home'
const ANDROID_HOME = process.env.ANDROID_HOME ?? path.join(process.env.HOME, 'Library/Android/sdk')
const ADB = path.join(ANDROID_HOME, 'platform-tools/adb')
const EMULATOR = path.join(ANDROID_HOME, 'emulator/emulator')
const EMULATOR_PORT = 5610
const EMULATOR_SERIAL = `emulator-${EMULATOR_PORT}`
const PACKAGE = 'com.acme.customer.example'

const options = parseArguments(process.argv.slice(2))
const OUT = path.resolve(options.out ?? path.join(HERE, '.work'))
const WORK = path.resolve(options.work ?? path.join(HERE, '.work/build'))
const results = []
const cleanups = []

function parseArguments(list) {
	const parsed = { platform: 'all', tests: true }
	for (let index = 0; index < list.length; index += 1) {
		const name = list[index]
		const value = () => list[++index]
		if (name === '--platform') parsed.platform = value()
		else if (name === '--api') parsed.api = path.resolve(value())
		else if (name === '--out') parsed.out = value()
		else if (name === '--work') parsed.work = value()
		else if (name === '--port') parsed.port = Number(value())
		else if (name === '--simulator') parsed.simulator = value()
		else if (name === '--avd') parsed.avd = value()
		else if (name === '--no-tests') parsed.tests = false
		else throw new Error(`Unknown option ${name}`)
	}
	return parsed
}

function log(message) {
	console.log(`[run] ${message}`)
}

/** Runs a command to its end, its output in `<out>/logs/<label>.log`; the step and its exit code go in run.json. */
function step(label, command, args, spawnOptions = {}) {
	const logFile = path.join(OUT, 'logs', `${label}.log`)
	log(`${label}: ${command} ${args.join(' ')}`)
	const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 30, ...spawnOptions })
	writeFileSync(logFile, `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? String(result.error) : ''}`)
	const status = result.status ?? 1
	results.push({ step: label, exit: status, log: logFile })
	log(`${label}: exit ${status} (log ${logFile})`)
	return status
}

function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address()
			server.close(() => resolve(port))
		})
	})
}

async function waitFor(check, timeoutMilliseconds, label) {
	const deadline = Date.now() + timeoutMilliseconds
	while (Date.now() < deadline) {
		if (await check()) return true
		await new Promise((resolve) => setTimeout(resolve, 1000))
	}
	throw new Error(`${label} did not happen in ${timeoutMilliseconds / 1000} s`)
}

// 1. Generate both clients with the built CLI, the way an app runs `native-molda generate`.

async function generate() {
	const cli = path.join(MOLDA, 'dist/cli.js')
	if (!existsSync(cli)) throw new Error('molda/dist/cli.js is missing: run pnpm build in molda first')
	// What `pnpm add -D @turystack/native-molda` leaves: the configs import `@turystack/native-molda`, resolved through its exports to dist.
	const link = path.join(HERE, 'node_modules/@turystack/native-molda')
	mkdirSync(path.dirname(link), { recursive: true })
	await unlink(link).catch(() => {})
	await symlink('../../../..', link, 'dir')
	if (options.platform !== 'android') step('generate-ios', process.execPath, [cli, 'generate'], { cwd: IOS })
	if (options.platform !== 'ios') step('generate-android', process.execPath, [cli, 'generate'], { cwd: ANDROID })
}

// 2. The Design mock of the generated project, built as `pnpm design` builds it, run without watch.

async function startMock() {
	const port = options.port ?? (await freePort())
	const build = step('mock-dependencies', 'pnpm', ['--filter', '@acme/api^...', 'run', 'build'], { cwd: options.api })
	if (build !== 0) throw new Error('the API workspace dependencies did not build')
	const logFile = path.join(OUT, 'logs', 'mock.log')
	const tsx = path.join(options.api, 'node_modules/.bin/tsx')
	const child = spawn(tsx, ['src/design.ts'], {
		cwd: options.api,
		detached: true,
		env: { ...process.env, PORT: String(port) },
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	const chunks = []
	child.stdout.on('data', (chunk) => chunks.push(chunk))
	child.stderr.on('data', (chunk) => chunks.push(chunk))
	cleanups.push(() => {
		log(`stopping the mock (process group ${child.pid})`)
		try {
			process.kill(-child.pid, 'SIGTERM')
		} catch {}
		writeFileSync(logFile, Buffer.concat(chunks))
	})
	const url = `http://127.0.0.1:${port}`
	await waitFor(async () => {
		try {
			return (await fetch(`${url}/__design`)).ok
		} catch {
			return false
		}
	}, 60_000, `the mock on ${url}`)
	log(`mock on ${url}, pid ${child.pid}`)
	results.push({ step: 'mock', exit: 0, url, pid: child.pid })
	return { port, url }
}

// 3. iOS: build for the simulator, then the XCUITests on a simulator of our own.

function simulatorUdid(name) {
	const listing = JSON.parse(spawnSync('xcrun', ['simctl', 'list', 'devices', '--json'], { encoding: 'utf8' }).stdout)
	for (const devices of Object.values(listing.devices)) {
		const device = devices.find((candidate) => candidate.name === name && candidate.isAvailable)
		if (device) return { udid: device.udid, state: device.state }
	}
	return undefined
}

function createSimulator(name) {
	const runtimes = JSON.parse(spawnSync('xcrun', ['simctl', 'list', 'runtimes', '--json'], { encoding: 'utf8' }).stdout)
	const ios = runtimes.runtimes.filter((runtime) => runtime.platform === 'iOS' && runtime.isAvailable).at(-1)
	if (!ios) throw new Error('no iOS simulator runtime is installed')
	const created = spawnSync('xcrun', ['simctl', 'create', name, 'com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro', ios.identifier], {
		encoding: 'utf8',
	})
	if (created.status !== 0) throw new Error(`simctl create failed: ${created.stderr}`)
	log(`created simulator ${name} (${created.stdout.trim()}) on ${ios.name}`)
	return { udid: created.stdout.trim(), state: 'Shutdown' }
}

async function runIos(mock) {
	const derived = path.join(WORK, 'ios-derived')
	const packages = path.join(WORK, 'ios-packages')
	const common = ['-project', 'CustomerApp.xcodeproj', '-scheme', 'CustomerApp', '-derivedDataPath', derived, '-clonedSourcePackagesDirPath', packages]
	const build = step('ios-build', 'xcodebuild', ['build', ...common, '-destination', 'generic/platform=iOS Simulator'], { cwd: IOS })
	if (build !== 0 || !mock) return

	const name = options.simulator ?? 'Molda-Customer-Example'
	const device = simulatorUdid(name) ?? createSimulator(name)
	if (device.state !== 'Booted') {
		spawnSync('xcrun', ['simctl', 'boot', device.udid])
		cleanups.push(() => {
			log(`shutting the simulator ${name} (${device.udid}) down`)
			spawnSync('xcrun', ['simctl', 'shutdown', device.udid])
		})
	}
	spawnSync('xcrun', ['simctl', 'bootstatus', device.udid, '-b'])
	results.push({ step: 'ios-simulator', exit: 0, name, udid: device.udid })

	// The tests ask for each still with `<name>.request`; the simulator's own screenshot answers it.
	const stills = path.join(OUT, 'screenshots')
	const poller = setInterval(() => {
		for (const file of readdirSync(stills).filter((entry) => entry.endsWith('.request'))) {
			const still = path.join(stills, file.replace(/\.request$/, '.png'))
			spawnSync('xcrun', ['simctl', 'io', device.udid, 'screenshot', still])
			rmSync(path.join(stills, file), { force: true })
			log(`screenshot ${still}`)
		}
	}, 250)
	const environment = {
		...process.env,
		TEST_RUNNER_MOLDA_EXAMPLE_API_URL: mock.url,
		TEST_RUNNER_MOLDA_EXAMPLE_SCREENSHOTS: stills,
	}
	const resultBundle = path.join(WORK, 'ios-tests.xcresult')
	rmSync(resultBundle, { force: true, recursive: true })
	await new Promise((resolve) => {
		const label = 'ios-ui-tests'
		const args = ['test', ...common, '-destination', `id=${device.udid}`, '-resultBundlePath', resultBundle]
		log(`${label}: xcodebuild ${args.join(' ')}`)
		const child = spawn('xcodebuild', args, { cwd: IOS, env: environment })
		const chunks = []
		child.stdout.on('data', (chunk) => chunks.push(chunk))
		child.stderr.on('data', (chunk) => chunks.push(chunk))
		child.on('close', (code) => {
			clearInterval(poller)
			const logFile = path.join(OUT, 'logs', `${label}.log`)
			writeFileSync(logFile, Buffer.concat(chunks))
			results.push({ step: label, exit: code ?? 1, log: logFile, resultBundle })
			log(`${label}: exit ${code} (log ${logFile})`)
			resolve()
		})
	})
}

// 4. Android: assembleDebug, then the Compose UI tests on an emulator this script starts read-only.

function gradle(label, args) {
	return step(label, './gradlew', ['--no-daemon', ...args], {
		cwd: ANDROID,
		env: { ...process.env, JAVA_HOME, ANDROID_HOME, ANDROID_SERIAL: EMULATOR_SERIAL },
	})
}

async function runAndroid(mock) {
	const build = gradle('android-assemble', [':app:assembleDebug'])
	if (build !== 0 || !mock) return

	const avd = options.avd ?? 'Medium_Phone_API_35'
	const running = spawnSync(ADB, ['devices'], { encoding: 'utf8' }).stdout.includes(EMULATOR_SERIAL)
	if (!running) {
		const logFile = path.join(OUT, 'logs', 'emulator.log')
		const emulator = spawn(
			EMULATOR,
			['-avd', avd, '-port', String(EMULATOR_PORT), '-read-only', '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'],
			{ detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
		)
		const chunks = []
		emulator.stdout.on('data', (chunk) => chunks.push(chunk))
		emulator.stderr.on('data', (chunk) => chunks.push(chunk))
		cleanups.push(() => {
			log(`stopping the emulator ${EMULATOR_SERIAL} (pid ${emulator.pid})`)
			spawnSync(ADB, ['-s', EMULATOR_SERIAL, 'emu', 'kill'])
			try {
				process.kill(-emulator.pid, 'SIGTERM')
			} catch {}
			writeFileSync(logFile, Buffer.concat(chunks))
		})
		log(`emulator ${avd} on ${EMULATOR_SERIAL}, pid ${emulator.pid}`)
		results.push({ step: 'android-emulator', exit: 0, avd, serial: EMULATOR_SERIAL, pid: emulator.pid })
	}
	await waitFor(() => {
		const booted = spawnSync(ADB, ['-s', EMULATOR_SERIAL, 'shell', 'getprop', 'sys.boot_completed'], { encoding: 'utf8' })
		return booted.stdout.trim() === '1'
	}, 300_000, `the emulator ${EMULATOR_SERIAL} booting`)

	// The emulator reaches the Mac's loopback at 10.0.2.2. The stills are UiAutomation screenshots the tests write to
	// the app's own files; the app stays installed after the run, and `run-as` (a debug build) reads them out.
	const runAs = (...command) => spawnSync(ADB, ['-s', EMULATOR_SERIAL, 'exec-out', 'run-as', PACKAGE, ...command], { maxBuffer: 1 << 28 })
	runAs('rm', '-rf', 'files/screenshots')
	gradle('android-ui-tests', [
		// :app only: the bare task would also run native-ui's and native-i18n's own device tests.
		':app:connectedDebugAndroidTest',
		'-Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true',
		`-Pandroid.testInstrumentationRunnerArguments.apiUrl=http://10.0.2.2:${mock.port}`,
		'-Pandroid.testInstrumentationRunnerArguments.screenshots=on',
	])
	const names = runAs('ls', 'files/screenshots').stdout.toString().split(/\s+/).filter((name) => name.endsWith('.png'))
	for (const name of names) writeFileSync(path.join(OUT, 'screenshots', name), runAs('cat', `files/screenshots/${name}`).stdout)
	log(`pulled ${names.length} Android stills: ${names.join(', ')}`)
}

let failure
try {
	mkdirSync(path.join(OUT, 'logs'), { recursive: true })
	mkdirSync(path.join(OUT, 'screenshots'), { recursive: true })
	mkdirSync(WORK, { recursive: true })
	await generate()
	const mock = options.tests && options.api ? await startMock() : undefined
	if (options.tests && !options.api) log('no --api: building only (the UI tests need the generated project’s mock)')
	if (options.platform !== 'android') await runIos(mock)
	if (options.platform !== 'ios') await runAndroid(mock)
} catch (error) {
	failure = error
	console.error(`[run] ${error instanceof Error ? error.message : String(error)}`)
} finally {
	for (const cleanup of cleanups.reverse()) cleanup()
	writeFileSync(path.join(OUT, 'run.json'), `${JSON.stringify({ results, failure: failure ? String(failure) : null }, null, 2)}\n`)
	const failed = results.filter((result) => result.exit !== 0)
	log(`${results.length - failed.length}/${results.length} steps passed; run.json in ${OUT}`)
	process.exitCode = failure || failed.length > 0 ? 1 : 0
}
