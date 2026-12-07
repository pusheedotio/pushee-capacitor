// swift-tools-version: 5.9
import PackageDescription

// The plugin bridges the Pushee Swift SDK. Its sources are copied into ios/Vendor by
// `npm run sync:ios` (automatic on npm pack), so the package builds without a second checkout.
let package = Package(
    name: "PusheeCapacitor",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "PusheeCapacitor", targets: ["PusheePlugin"]),
        // For the app's Notification Service Extension (images and buttons on iOS).
        .library(name: "PusheeNotificationService", targets: ["PusheeNotificationService"]),
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0"),
    ],
    targets: [
        .target(name: "PusheeCore", path: "ios/Vendor/PusheeCore"),
        .target(name: "PusheeLiveActivities", path: "ios/Vendor/PusheeLiveActivities"),
        .target(name: "Pushee", dependencies: ["PusheeCore", "PusheeLiveActivities"], path: "ios/Vendor/Pushee"),
        .target(name: "PusheeNotificationService", dependencies: ["PusheeCore"], path: "ios/Vendor/PusheeNotificationService"),
        .target(
            name: "PusheePlugin",
            dependencies: [
                "Pushee",
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
            ],
            path: "ios/Sources/PusheePlugin"
        ),
    ]
)
