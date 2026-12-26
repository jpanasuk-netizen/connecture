fn main() {
    // Generate the 32px desktop mark as a BGRA DIB with an opaque mask.
    let path =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("connecture.ico");
    let mut icon = vec![0u8, 0, 1, 0, 1, 0, 32, 32, 0, 0, 1, 0, 32, 0];
    for value in [4264u32, 22, 40, 32, 64, 0x200001, 0, 4096, 0, 0, 0, 0] {
        icon.extend(value.to_le_bytes());
    }
    for y in 0..32i32 {
        for x in 0..32i32 {
            let r = (x - 16).pow(2) + (y - 16).pow(2);
            let color = if (64..=169).contains(&r) && (x < 18 || (y - 16).abs() > 4) {
                [241, 219, 101, 255]
            } else if r <= 12 {
                [110, 194, 245, 255]
            } else {
                [38, 24, 9, 255]
            };
            icon.extend(color);
        }
    }
    icon.extend([0; 128]);
    std::fs::write(&path, icon).unwrap();
    let win = tauri_build::WindowsAttributes::new().window_icon_path(path);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(win)).unwrap();
}
