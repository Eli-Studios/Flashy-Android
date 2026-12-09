// Flashy — Android shell (Tauri 2).
//
// The whole app is the vanilla HTML/CSS/JS frontend one level up
// (`frontendDist: "../"` in tauri.conf.json); this Rust side just hosts
// the system WebView. Data stays in the WebView's localStorage, exactly
// like the browser version — no network access, fully offline.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the Flashy application");
}
