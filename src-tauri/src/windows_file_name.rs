//! Validation for a single Windows file name, independent of its parent directory.

pub(crate) fn validate_file_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.chars().all(|ch| ch == ' ') {
        return Err("文件名不能为空。".to_string());
    }
    if name
        .chars()
        .any(|ch| ch <= '\u{1f}' || "<>:\"/\\|?*".contains(ch))
    {
        return Err("文件名不能包含字符 < > : \" / \\ | ? * 或控制字符。".to_string());
    }
    if name.ends_with('.') {
        return Err("Windows 文件名不能以句点结尾。".to_string());
    }
    if name.ends_with(' ') {
        return Err("Windows 文件名不能以空格结尾。".to_string());
    }
    if name.encode_utf16().count() > 255 {
        return Err("文件名过长，请缩短后重试。".to_string());
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if device {
        return Err("此名称是 Windows 保留名称，请更换文件名。".to_string());
    }
    Ok(())
}
