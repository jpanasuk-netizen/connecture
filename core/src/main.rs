// Closed set of probes. Only status codes and counters cross the process boundary.
use std::{
    fs,
    net::{SocketAddr, TcpStream},
    process::Command,
    time::Duration,
};
fn port(n: u16) -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], n)),
        Duration::from_millis(500),
    )
    .is_ok()
}
fn memory(raw: &str) -> Option<u64> {
    let value = |key: &str| {
        raw.lines()
            .find(|s| s.starts_with(key))?
            .split_whitespace()
            .nth(1)?
            .parse::<u64>()
            .ok()
    };
    let total = value("MemTotal:")?;
    let used = total.checked_sub(value("MemAvailable:")?)?;
    (used * 100).checked_div(total)
}
fn schedule(raw: &str) -> Result<Vec<Vec<usize>>, ()> {
    let deps = raw
        .split(';')
        .map(|s| {
            if s == "-" {
                Ok(vec![])
            } else {
                s.split(',')
                    .map(|x| x.parse::<usize>().map_err(|_| ()))
                    .collect()
            }
        })
        .collect::<Result<Vec<Vec<usize>>, ()>>()?;
    if deps.len() > 16 {
        return Err(());
    }
    let mut done = vec![false; deps.len()];
    let mut stages = vec![];
    while done.contains(&false) {
        let ready: Vec<_> = (0..deps.len())
            .filter(|&i| !done[i] && deps[i].iter().all(|&j| done.get(j) == Some(&true)))
            .collect();
        if ready.is_empty() {
            return Err(());
        }
        for &i in &ready {
            done[i] = true
        }
        stages.push(ready)
    }
    Ok(stages)
}
fn main() {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("plan") => match schedule(&args.next().unwrap_or_default()) {
            Ok(s) => println!("{s:?}"),
            Err(_) => std::process::exit(2),
        },
        Some("status") => {
            let ram = memory(&fs::read_to_string("/proc/meminfo").unwrap_or_default())
                .map(|v| v.to_string())
                .unwrap_or("null".into());
            let rev = Command::new("git")
                .args(["rev-parse", "HEAD"])
                .output()
                .ok()
                .and_then(|x| String::from_utf8(x.stdout).ok())
                .unwrap_or_default();
            let rev = rev.trim();
            let rev = if rev.len() == 40 && rev.bytes().all(|x| x.is_ascii_hexdigit()) {
                rev
            } else {
                "unknown"
            };
            println!(
                r#"{{"revision":"{}","ram":{},"api":{},"search":{},"client":{},"gate":{}}}"#,
                rev,
                ram,
                port(8765),
                port(18081),
                port(8786),
                port(8790)
            );
        }
        _ => std::process::exit(2),
    }
}
#[test]
fn branches() {
    assert_eq!(
        schedule("-;0;0;1,2").unwrap(),
        vec![vec![0], vec![1, 2], vec![3]]
    );
    assert!(schedule("1;0").is_err());
    assert!(schedule("-;9").is_err())
}
#[test]
fn telemetry() {
    assert_eq!(memory("MemTotal: 200 kB\nMemAvailable: 50 kB"), Some(75));
    assert_eq!(memory(""), None)
}
