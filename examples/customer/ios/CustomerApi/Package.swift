// swift-tools-version: 6.0

import PackageDescription

/// The customer audience's client, as Molda writes it (`../native-molda.config.ts`): every file under
/// `Sources/CustomerApi` is generated, so a run of `native-molda generate` replaces them all. Only this
/// manifest is written by hand.
let package = Package(
    name: "CustomerApi",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "CustomerApi", targets: ["CustomerApi"]),
    ],
    dependencies: [
        // MoldaRuntime and MoldaQuery, read from source as a local package (molda/runtime/swift).
        .package(path: "../../../../runtime/swift"),
    ],
    targets: [
        .target(
            name: "CustomerApi",
            dependencies: [
                .product(name: "MoldaRuntime", package: "swift"),
                .product(name: "MoldaQuery", package: "swift"),
            ],
            path: "Sources/CustomerApi",
            exclude: [],
            swiftSettings: [.swiftLanguageMode(.v6)]
        ),
    ]
)
