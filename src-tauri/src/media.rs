// Which of the project's media files are gone from disk (moved, renamed, deleted, drive unplugged).
// Checked here rather than with the fs plugin, whose scope refuses hidden folders on macOS and so
// cannot tell "not there" from "not allowed". Only says whether a file exists; reads nothing.

#[tauri::command]
pub async fn missing_files(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|p| !std::path::Path::new(p).is_file()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_files_in_hidden_folders_and_reports_moved_ones() {
        let dir = std::env::temp_dir().join(format!("lahlah-missing-{}", std::process::id())).join(".video");
        std::fs::create_dir_all(&dir).unwrap();
        let here = dir.join("test.mp4");
        std::fs::write(&here, b"x").unwrap();
        let here = here.to_string_lossy().to_string();
        let gone = dir.join("moved.mp4").to_string_lossy().to_string();
        let got = tauri::async_runtime::block_on(missing_files(vec![here, gone.clone()]));
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
        assert_eq!(got, vec![gone]);
    }
}
