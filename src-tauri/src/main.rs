// Prevents an extra console window on Windows in release builds (harmless on Android).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    flashy_android_lib::run()
}
