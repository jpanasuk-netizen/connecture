#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let url = "http://127.0.0.1:8765/#missions".parse()?;
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("Connecture • LightBringer")
                .inner_size(1440.0, 940.0)
                .on_navigation(|next| {
                    next.origin().ascii_serialization() == "http://127.0.0.1:8765"
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Unable to open the Connecture desktop window");
}
