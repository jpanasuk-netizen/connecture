use std::{
    mem::zeroed,
    os::windows::process::CommandExt,
    process::Command,
    ptr::{null, null_mut},
    sync::Mutex,
    thread,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::*,
    System::{LibraryLoader::GetModuleHandleW, Threading::CreateMutexW},
    UI::{Shell::*, WindowsAndMessaging::*},
};
const EVENT: u32 = WM_APP + 1;
static STATUS: Mutex<String> = Mutex::new(String::new());
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn fill(buf: &mut [u16], s: &str) {
    for (i, v) in s.encode_utf16().take(buf.len() - 1).enumerate() {
        buf[i] = v;
    }
}
fn system(name: &str) -> Command {
    let mut cmd = Command::new(
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default())
            .join("System32")
            .join(name),
    );
    cmd.creation_flags(0x08000000);
    cmd
}
fn api(id: usize) -> Option<String> {
    let mut cmd = system("curl.exe");
    cmd.args([
        "-q",
        "--noproxy",
        "*",
        "-fsS",
        "--max-time",
        "4",
        "-H",
        "X-Connecture-Control: 1",
    ]);
    if let Some(body) = super::policy(id) {
        cmd.args([
            "-H",
            "Content-Type: application/json",
            "--data-binary",
            body,
            "http://127.0.0.1:8765/api/missions/hq",
        ]);
    } else {
        cmd.arg("http://127.0.0.1:8765/api/missions/tray");
    }
    let out = cmd.output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).to_string())
}
unsafe fn icon(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut data: NOTIFYICONDATAW = zeroed();
    data.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
    data.hWnd = hwnd;
    data.uID = 1;
    data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    data.hIcon = LoadIconW(null_mut(), IDI_APPLICATION);
    data.uCallbackMessage = EVENT;
    fill(&mut data.szTip, "Connecture · Mission Command");
    data
}
fn start(id: usize) {
    thread::spawn(move || match id {
        1 | 2 => unsafe {
            let url = if id == 1 {
                "http://127.0.0.1:8765/#missions"
            } else {
                "http://127.0.0.1:8765/#watercooler"
            };
            ShellExecuteW(
                null_mut(),
                null(),
                wide(url).as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            );
        },
        3 => {
            if let Ok(path) = std::env::current_exe() {
                let _ = system("WindowsPowerShell/v1.0/powershell.exe")
                    .args(["-NoProfile", "-File"])
                    .arg(path.with_file_name("start-search.ps1"))
                    .status();
            }
        }
        4..=8 => {
            let msg = if api(id).is_some() {
                "Control accepted. Check Mission Command for active work."
            } else {
                "Control failed. Check the local server."
            };
            unsafe {
                MessageBoxW(
                    null_mut(),
                    wide(msg).as_ptr(),
                    wide("Connecture").as_ptr(),
                    MB_OK,
                );
            }
        }
        9 => {
            let s = STATUS.lock().unwrap().clone();
            unsafe {
                MessageBoxW(
                    null_mut(),
                    wide(&s).as_ptr(),
                    wide("Connecture · latest sample").as_ptr(),
                    MB_OK,
                );
            }
        }
        _ => {}
    });
}
unsafe extern "system" fn wnd(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        EVENT if l as u32 == WM_LBUTTONDBLCLK => {
            start(1);
            0
        }
        EVENT if l as u32 == WM_RBUTTONUP => {
            let menu = CreatePopupMenu();
            let mut pos: POINT = zeroed();
            GetCursorPos(&mut pos);
            for (i, item) in [
                "Mission Command",
                "Watercooler",
                "Check Loyal and WSL search",
                "Emergency pause",
                "Gaming",
                "Balanced",
                "Research",
                "Overnight · local only",
                "Activity and health",
                "Exit companion",
            ]
            .iter()
            .enumerate()
            {
                AppendMenuW(menu, MF_STRING, i + 1, wide(item).as_ptr());
            }
            SetForegroundWindow(hwnd);
            let choice = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_RIGHTBUTTON,
                pos.x,
                pos.y,
                0,
                hwnd,
                null(),
            ) as usize;
            DestroyMenu(menu);
            if choice == 10 {
                DestroyWindow(hwnd);
            } else if choice > 0 {
                start(choice)
            }
            0
        }
        WM_DESTROY => {
            Shell_NotifyIconW(NIM_DELETE, &icon(hwnd));
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, w, l),
    }
}
pub fn run() {
    unsafe {
        let token = CreateMutexW(null(), 0, wide("Local\\ConnectureMissionTray").as_ptr());
        if token.is_null() || GetLastError() == ERROR_ALREADY_EXISTS {
            return;
        }
        let class = wide("ConnectureTray");
        let instance = GetModuleHandleW(null());
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wnd),
            hInstance: instance,
            lpszClassName: class.as_ptr(),
            ..zeroed()
        };
        if RegisterClassW(&wc) == 0 {
            return;
        }
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            class.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() || Shell_NotifyIconW(NIM_ADD, &icon(hwnd)) == 0 {
            return;
        }
        let handle = hwnd as usize;
        thread::spawn(move || {
            let mut pending = 0;
            loop {
                let s = api(0).unwrap_or_else(|| "Connecture unavailable".into());
                let gpu = system("nvidia-smi.exe")
                    .args([
                        "--query-gpu=memory.used,memory.total,utilization.gpu",
                        "--format=csv,noheader,nounits",
                    ])
                    .output()
                    .ok()
                    .and_then(|o| super::gpu(&String::from_utf8_lossy(&o.stdout)))
                    .unwrap_or_else(|| "GPU unknown".into());
                let full = format!("{s}\n{gpu}");
                *STATUS.lock().unwrap() = full.clone();
                let mut data = icon(handle as HWND);
                data.szTip = [0; 128];
                fill(&mut data.szTip, &full);
                if let Some(count) = s
                    .split_whitespace()
                    .next()
                    .and_then(|x| x.parse::<usize>().ok())
                {
                    if count > pending {
                        data.uFlags |= NIF_INFO;
                        fill(&mut data.szInfoTitle, "Connecture");
                        fill(
                            &mut data.szInfo,
                            "New decisions are waiting in Mission Command.",
                        );
                    }
                    pending = count;
                }
                Shell_NotifyIconW(NIM_MODIFY, &data);
                thread::sleep(Duration::from_secs(30));
            }
        });
        let mut msg: MSG = zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
