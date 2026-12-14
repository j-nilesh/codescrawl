use serde_json::Value;

pub fn basename(path: &str) -> String {
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let mut out = String::new();
    for ch in base.chars() {
        if out.chars().count() >= 40 {
            break;
        }
        if ch.is_control() {
            continue;
        }
        out.push(ch);
    }
    out
}

pub fn tool_name(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if out.chars().count() >= 24 {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        }
    }
    if out.is_empty() {
        "tool".into()
    } else {
        out
    }
}

pub fn action(tool: &str, file: Option<&str>) -> String {
    let tool = tool_name(tool);
    let Some(name) = file.map(basename).filter(|name| !name.is_empty()) else {
        return cap(&tool, 40);
    };
    let room = 40usize.saturating_sub(tool.chars().count().saturating_add(1));
    let file = fit_name(&name, room);
    if file.is_empty() {
        return cap(&tool, 40);
    }
    cap(&format!("{tool} {file}"), 40)
}

fn fit_name(name: &str, room: usize) -> String {
    if room == 0 {
        return String::new();
    }
    if name.chars().count() <= room {
        return name.to_string();
    }
    if room == 1 {
        return "…".into();
    }
    let mut out: String = name.chars().take(room - 1).collect();
    out.push('…');
    out
}

fn cap(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut out: String = text.chars().take(limit.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// File edits, matched after stripping non-alphanumerics.
/// Gemini CLI: `replace`, `write_file` (`packages/core/src/tools/tool-names.ts`).
/// Copilot CLI: `apply_patch`, `create`, `edit`, `str_replace_editor`
/// (https://docs.github.com/en/copilot/reference/hooks-reference).
/// Grok Build: `search_replace`, `write_file` (xai-org/grok-build shell README).
pub fn is_edit_tool(name: &str) -> bool {
    let flat: String = name
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(|ch| ch.to_lowercase())
        .collect();
    matches!(
        flat.as_str(),
        "edit"
            | "write"
            | "writefile"
            | "replace"
            | "create"
            | "multiedit"
            | "notebookedit"
            | "applypatch"
            | "strreplace"
            | "strreplaceeditor"
            | "searchreplace"
    )
}

pub fn claude_edit(name: &str) -> bool {
    matches!(name, "Edit" | "Write" | "MultiEdit" | "NotebookEdit")
}

/// Basename of a structured path field. String commands and free-text fields
/// are ignored so secrets inside them cannot reach the UI.
pub fn file_field(value: &Value) -> Option<String> {
    let obj = value.as_object()?;
    for key in [
        "file_path",
        "filePath",
        "path",
        "target_file",
        "target_filename",
    ] {
        if let Some(text) = obj.get(key).and_then(|item| item.as_str()) {
            let base = basename(text);
            if !base.is_empty() {
                return Some(base);
            }
        }
    }
    None
}

pub fn project_name(path: &str) -> String {
    let base = basename(path);
    if base.is_empty() {
        "session".into()
    } else {
        base
    }
}
