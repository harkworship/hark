// Stops Windows from opening an extra console window in release builds. Keep it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hark_lib::run();
}
