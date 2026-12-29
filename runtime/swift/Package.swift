// swift-tools-version: 6.0

import PackageDescription

/// The Swift side of Molda's runtime: what every generated module imports besides Foundation.
///
/// Its names are a contract shared with the Kotlin runtime (`molda-runtime`); `ARCHITECTURE.md`
/// at the root of `molda` holds the table both follow. No third-party dependency, on purpose: a
/// generated client brings nothing into the app but this package.
let package = Package(
    name: "MoldaRuntime",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "MoldaRuntime", targets: ["MoldaRuntime"]),
        // Server state, the native TanStack Query (ARCHITECTURE.md, "State (phase 2)").
        .library(name: "MoldaQuery", targets: ["MoldaQuery"]),
        // Realtime events over AWS AppSync Events (ARCHITECTURE.md, "Realtime").
        .library(name: "MoldaRealtime", targets: ["MoldaRealtime"]),
    ],
    targets: [
        .target(
            name: "MoldaRuntime",
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .testTarget(
            name: "MoldaRuntimeTests",
            dependencies: ["MoldaRuntime"],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .target(
            name: "MoldaQuery",
            dependencies: ["MoldaRuntime"],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .testTarget(
            name: "MoldaQueryTests",
            dependencies: ["MoldaQuery", "MoldaRuntime"],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .target(
            name: "MoldaRealtime",
            dependencies: ["MoldaQuery", "MoldaRuntime"],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
        .testTarget(
            name: "MoldaRealtimeTests",
            dependencies: ["MoldaRealtime", "MoldaQuery", "MoldaRuntime"],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
    ]
)
