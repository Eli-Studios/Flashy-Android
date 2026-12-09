<div align="center">

<img src="docs/logo.svg" width="120" alt="Flashy logo" />

# Flashy for Android

**The Flashy flashcard app as a native Android app — for phones, tablets and e-readers.**

Built with [Tauri 2](https://tauri.app) + Rust on top of the vanilla HTML/CSS/JS app from
[Eli-Studios/Flashy](https://github.com/Eli-Studios/Flashy). No frameworks, no telemetry,
no network access — everything runs on the device.

</div>

---

## What is this?

This repository wraps the complete Flashy web app (spaced-repetition flashcards, wiki-style
library, exam scheduler, Pomodoro focus timer, local backups, three themes) in a native
Android shell. The Rust side only hosts the system WebView — the app itself is the exact
same `index.html` / `app.js` / `styles.css` you know from the browser version, stored
locally and served offline by the app.

- 📱 **Phones & tablets** — responsive layout, touch drag & drop, drawer navigation
- 📖 **E-readers** — low-contrast themes and a full **Paper** mode with a creamy,
  pencil-like look
- 🔌 **Fully offline** — your cards live in the app's local storage, nothing leaves the device

## Install (no build needed)

1. Open the latest successful run of the
   [**Build Android APK** workflow](../../actions/workflows/build-android.yml)
2. Download the **Flashy-debug-apk** artifact and unzip it
3. On your device, allow "Install unknown apps" for your file manager, then open the APK

The debug APK is signed automatically and installable on any device with
Android 7.0 (API 24) or newer.

## Build it yourself

Requirements: **Rust** (stable), **Android Studio** (for SDK + NDK), and **JDK 17**.

```bash
# 1. Rust + the Android targets
rustup target add aarch64-linux-android armv7-linux-androideabi \
                 i686-linux-android x86_64-linux-android

# 2. The Tauri CLI
cargo install tauri-cli --version "^2" --locked

# 3. Point the tools at your SDK/NDK (Android Studio installs these)
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"

# 4. Generate the Android project once
cargo tauri android init

# 5a. Debug APK — installs on any device, no signing setup
cargo tauri android build --apk --debug

# 5b. Release APK — requires your own signing key
cargo tauri android build --apk
```

Output: `src-tauri/gen/android/app/build/outputs/apk/…`

For a signed release, create a keystore once
(`keytool -genkey -v -keystore flashy.keystore -alias flashy -keyalg RSA -keysize 2048`)
and configure `signingConfig` in the generated Gradle files under `src-tauri/gen/android/`.

## Project structure

```
app/
  index.html / app.js / styles.css ← the Flashy app (copied from the main repo)
docs/                              ← logo + screenshots
src-tauri/
  Cargo.toml                       ← Tauri 2 + Rust shell
  tauri.conf.json                  ← app id, window, bundle config (minSdk 24)
  src/lib.rs                       ← mobile entry point (hosts the WebView)
  capabilities/default.json        ← Tauri permission set (core only)
  icons/                           ← app icons
.github/workflows/build-android.yml ← builds an installable APK on every push
```

## Updating the app

The web app lives in [`Eli-Studios/Flashy`](https://github.com/Eli-Studios/Flashy).
When it changes, copy `index.html`, `app.js` and `styles.css` from there into the
`app/` folder of this repository and push — CI rebuilds the APK automatically.

## License

Same as the main Flashy project.
