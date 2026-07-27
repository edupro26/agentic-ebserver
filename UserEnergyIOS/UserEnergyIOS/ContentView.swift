//
//  ContentView.swift
//  UserEnergyIOS
//
//  Created by Wellington de Oliveira Junior on 16/06/2026.
//

import SwiftUI
import UIKit
import AVFoundation

struct ContentView: View {
    @State private var torchStatus: String = "Torch: unknown"

    var body: some View {
        VStack {
            Image(systemName: "globe")
                .imageScale(.large)
                .foregroundStyle(.tint)
            Text("Hello, world!")

            Button("Open Deep Link") {
                openDeepLinkFromEnvironment()
            }
            .accessibilityIdentifier("OpenDeepLinkButton")

            Button("Flashlight On") {
                setTorch(level: torchLevelFromEnvironment())
            }
            .accessibilityIdentifier("FlashlightOnButton")

            Button("Flashlight Off") {
                setTorch(level: nil)
            }
            .accessibilityIdentifier("FlashlightOffButton")

            Text(torchStatus)
                .accessibilityIdentifier("TorchStatusLabel")
        }
        .padding()
    }

    // Lets UI tests open another app via a URL scheme. XCUITest can't call
    // UIApplication.open(_:) on a third-party app directly, and real devices refuse to
    // automate Safari as a relay ("Application failed preflight checks"). Instead, the test
    // sets OPEN_URL in its own launch environment and taps this button, which mirrors how
    // Android's YouTubeActivity fires an Intent to open YouTube from within its own app.
    private func openDeepLinkFromEnvironment() {
        guard let urlString = ProcessInfo.processInfo.environment["OPEN_URL"],
              let url = URL(string: urlString) else { return }
        UIApplication.shared.open(url)
    }

    // Torch control has to live in the app itself (not the UI test target), since only the
    // app process has camera hardware access. Mirrors Android's FlashlightTest, which maps
    // MAX/HALF/QUARTER/MIN to a proportional intensity of the device's max torch level and
    // OFF to no-op-but-measure-baseline. The test controls timing (on, sleep, off), same as
    // Android's runtest() does around turnOnFlashlightForTest/turnOffFlashlightForTest.
    private func torchLevelFromEnvironment() -> Float? {
        switch (ProcessInfo.processInfo.environment["FLASHPOWER"] ?? "off").uppercased() {
        case "MAX": return 1.0
        case "HALF": return 0.5
        case "QUARTER": return 0.25
        case "MIN": return 0.1
        default: return nil // OFF
        }
    }

    // Merely calling the torch API never triggers iOS's camera permission prompt (that only
    // happens via requestAccess/AVCaptureSession) — it silently stays at "not determined"
    // and setTorchModeOn has no effect, which is exactly what we saw on-device: no error
    // was thrown, but nothing lit up. Explicitly request access first; after the first
    // grant/deny, requestAccess just calls back immediately with the stored result.
    private func setTorch(level: Float?) {
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                guard granted else {
                    torchStatus = "Torch: camera access denied"
                    return
                }
                applyTorch(level: level)
            }
        }
    }

    private func applyTorch(level: Float?) {
        guard let device = AVCaptureDevice.default(for: .video) else {
            torchStatus = "Torch: no camera device found"
            return
        }
        guard device.hasTorch else {
            torchStatus = "Torch: device has no torch"
            return
        }
        do {
            try device.lockForConfiguration()
            if let level = level, level > 0 {
                try device.setTorchModeOn(level: level)
                torchStatus = "Torch: ON at \(level)"
            } else {
                device.torchMode = .off
                torchStatus = "Torch: OFF"
            }
            device.unlockForConfiguration()
        } catch {
            torchStatus = "Torch: error \(error.localizedDescription)"
        }
    }
}

#Preview {
    ContentView()
}
