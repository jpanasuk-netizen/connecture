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
        Some("dispatch") => match dispatch(&args.next().unwrap_or_default()) {
            Some(i) => println!("{i}"),
            None => std::process::exit(2),
        },
        Some("pressure") => match pressure(&args.next().unwrap_or_default()) {
            Some(v) => println!("{v}"),
            None => std::process::exit(2),
        },
        Some("vectors") => {
            use std::io::Read;
            let mut data = String::new();
            if std::io::stdin()
                .take(16000001)
                .read_to_string(&mut data)
                .is_ok()
                && data.len() <= 16000000
            {
                if let Some(scores) = similarities(&data) {
                    println!("{scores:?}");
                    return;
                }
            }
            std::process::exit(2)
        }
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

fn similarities(input: &str) -> Option<Vec<f64>> {
    let mut rows = input.lines().map(|s| {
        let mut x = s
            .split_whitespace()
            .map(str::parse::<f64>)
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        let norm = x.iter().map(|n| n * n).sum::<f64>().sqrt();
        if !norm.is_finite() || norm == 0.0 || x.len() > 8192 {
            return None;
        }
        for v in &mut x {
            *v /= norm
        }
        Some(x)
    });
    let query = rows.next()??;
    rows.map(|row| {
        let row = row?;
        if row.len() != query.len() {
            return None;
        }
        Some(query.iter().zip(row).map(|(a, b)| a * b).sum())
    })
    .collect()
}
#[test]
fn vectors() {
    assert_eq!(similarities("2 0\n1 0\n0 1\n-1 0"), Some(vec![1., 0., -1.]));
    for bad in ["", "0 0", "1 2\n3", "NaN", "1\ninf"] {
        assert!(similarities(bad).is_none())
    }
}

// Only coarse queue classes and numeric counters enter the scheduler.
fn dispatch(queue: &str) -> Option<usize> {
    if queue.is_empty() || queue.len() > 8 || !queue.bytes().all(|b| b == b'f' || b == b'b') {
        return None;
    }
    Some(queue.find('f').unwrap_or(0))
}
fn pressure(sample: &str) -> Option<bool> {
    let values = sample
        .split(',')
        .map(str::parse::<u64>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    match values.as_slice() {
        [used, total, load] if used <= total && *total > 0 && *load <= 100 => {
            Some(total - used < 512 || *load >= 95)
        }
        _ => None,
    }
}
#[test]
fn resource_policy() {
    assert_eq!(dispatch("bbff"), Some(2));
    assert_eq!(dispatch("bb"), Some(0));
    assert_eq!(dispatch("x"), None);
    assert_eq!(pressure("100,612,94"), Some(false));
    assert_eq!(pressure("100,612,95"), Some(true));
    assert_eq!(pressure("120,110,3"), None)
}
