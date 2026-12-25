#![cfg_attr(windows, windows_subsystem = "windows")]
#[cfg(windows)]
mod tray;

#[cfg(any(windows, test))]
fn policy(id: usize) -> Option<&'static str> {
    match id {
        4 => Some(r#"{"action":"pause"}"#),
        5 => Some(r#"{"action":"profile","profile":"Gaming"}"#),
        6 => Some(r#"{"action":"profile","profile":"Balanced"}"#),
        7 => Some(r#"{"action":"profile","profile":"Research"}"#),
        8 => Some(r#"{"action":"profile","profile":"Overnight"}"#),
        _ => None,
    }
}
#[cfg(any(windows, test))]
fn gpu(raw: &str) -> Option<String> {
    let row = raw
        .lines()
        .next()?
        .split(',')
        .map(|x| x.trim().parse::<u32>())
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    let [used, total, load] = row.as_slice() else {
        return None;
    };
    if used > total || *total == 0 || *load > 100 {
        return None;
    }
    Some(format!("GPU {load}% · {used}/{total} MiB"))
}
#[cfg(windows)]
fn main() {
    tray::run()
}
#[cfg(not(windows))]
fn main() {
    println!("The Connecture tray requires Windows.")
}
#[test]
fn limits() {
    assert_eq!(gpu("3000, 12282, 48").unwrap(), "GPU 48% · 3000/12282 MiB");
    assert!(gpu("11,10,102").is_none());
    assert!(gpu("unknown").is_none());
    assert!(policy(4).unwrap().contains("pause"));
    assert!(policy(0).is_none());
    assert!(policy(99).is_none())
}
