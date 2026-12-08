//! Parser completo de propiedades CSS Grid Level 1 a tipos de Taffy 0.14
//! (`subgrid` / Level 2 no está soportado por Taffy 0.14 y se rechaza fail-loud):
//! `gridTemplateColumns`, `gridTemplateRows`, `gridAutoColumns`, `gridAutoRows`,
//! `gridAutoFlow`, `gridColumn`, `gridRow`, `gridColumnStart/End`, `gridRowStart/End`.

use taffy::prelude::*;
use taffy::style::{
    GridAutoFlow, GridPlacement, GridTemplateComponent, GridTemplateRepetition,
    MaxTrackSizingFunction, MinTrackSizingFunction, RepetitionCount,
    TrackSizingFunction,
};

/// Divide una lista separada por espacios respetando paréntesis (`minmax(120px, 1fr)`,
/// `repeat(auto-fit, minmax(100px, 1fr))`).
fn split_ws_top_level(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut start: Option<usize> = None;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => {
                if start.is_none() {
                    start = Some(i);
                }
                depth += 1;
            }
            ')' => {
                depth = depth.saturating_sub(1);
            }
            c if c.is_whitespace() && depth == 0 => {
                if let Some(st) = start.take() {
                    out.push(&s[st..i]);
                }
            }
            _ => {
                if start.is_none() {
                    start = Some(i);
                }
            }
        }
    }
    if let Some(st) = start {
        out.push(&s[st..]);
    }
    out
}

/// Divide por comas solo a profundidad de paréntesis 0.
fn split_comma_top_level(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    for (i, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                out.push(s[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(s[start..].trim());
    out
}

fn parse_px_or_num(tok: &str) -> Option<f32> {
    let t = tok.trim();
    if let Some(v) = t.strip_suffix("px") {
        v.trim().parse::<f32>().ok()
    } else {
        t.parse::<f32>().ok()
    }
}

fn parse_min_track(tok: &str) -> Option<MinTrackSizingFunction> {
    let t = tok.trim();
    if t == "auto" {
        return Some(MinTrackSizingFunction::auto());
    }
    if t == "min-content" {
        return Some(MinTrackSizingFunction::min_content());
    }
    if t == "max-content" {
        return Some(MinTrackSizingFunction::max_content());
    }
    if let Some(p) = t.strip_suffix('%') {
        return p.trim().parse::<f32>().ok().map(|v| MinTrackSizingFunction::percent(v / 100.0));
    }
    if let Some(v) = parse_px_or_num(t) {
        return Some(MinTrackSizingFunction::length(v));
    }
    None
}

fn parse_max_track(tok: &str) -> Option<MaxTrackSizingFunction> {
    let t = tok.trim();
    if t == "auto" {
        return Some(MaxTrackSizingFunction::auto());
    }
    if t == "min-content" {
        return Some(MaxTrackSizingFunction::min_content());
    }
    if t == "max-content" {
        return Some(MaxTrackSizingFunction::max_content());
    }
    if let Some(f) = t.strip_suffix("fr") {
        return f.trim().parse::<f32>().ok().map(MaxTrackSizingFunction::fr);
    }
    if let Some(p) = t.strip_suffix('%') {
        return p.trim().parse::<f32>().ok().map(|v| MaxTrackSizingFunction::percent(v / 100.0));
    }
    if let Some(inner) = t.strip_prefix("fit-content(").and_then(|r| r.strip_suffix(')')) {
        let arg = inner.trim();
        if let Some(p) = arg.strip_suffix('%') {
            return p.trim().parse::<f32>().ok().map(|v| MaxTrackSizingFunction::fit_content_percent(v / 100.0));
        }
        if let Some(v) = parse_px_or_num(arg) {
            return Some(MaxTrackSizingFunction::fit_content_px(v));
        }
        return None;
    }
    if let Some(v) = parse_px_or_num(t) {
        return Some(MaxTrackSizingFunction::length(v));
    }
    None
}

/// Parsea una sola función de tamaño de pista (`1fr`, `80px`, `auto`, `50%`,
/// `min-content`, `max-content`, `minmax(120px, 1fr)`, `fit-content(200px)`).
pub fn parse_track_sizing(tok: &str) -> Option<TrackSizingFunction> {
    let t = tok.trim();
    if t.is_empty() {
        return None;
    }
    if let Some(inner) = t.strip_prefix("minmax(").and_then(|r| r.strip_suffix(')')) {
        let args = split_comma_top_level(inner);
        if args.len() != 2 {
            return None;
        }
        let min = parse_min_track(args[0])?;
        let max = parse_max_track(args[1])?;
        return Some(TrackSizingFunction { min, max });
    }
    if t == "auto" {
        return Some(auto());
    }
    if t == "min-content" {
        return Some(min_content());
    }
    if t == "max-content" {
        return Some(max_content());
    }
    if let Some(f) = t.strip_suffix("fr") {
        return f.trim().parse::<f32>().ok().map(fr);
    }
    if let Some(p) = t.strip_suffix('%') {
        return p.trim().parse::<f32>().ok().map(|v| percent(v / 100.0));
    }
    if let Some(inner) = t.strip_prefix("fit-content(").and_then(|r| r.strip_suffix(')')) {
        let max = parse_max_track(t)?;
        let _ = inner;
        return Some(TrackSizingFunction {
            min: MinTrackSizingFunction::auto(),
            max,
        });
    }
    if let Some(v) = parse_px_or_num(t) {
        return Some(length(v));
    }
    None
}

/// Límite defensivo de repeticiones `repeat(N, ...)` para evitar DoS por
/// documentos SDUI maliciosos en el oráculo WASM o hosts nativos.
pub const MAX_GRID_REPEAT_COUNT: u16 = 256;

/// Parsea `gridTemplateColumns` / `gridTemplateRows`:
/// soporta pistas sueltas, `minmax(...)`, `repeat(N, ...)`, `repeat(auto-fill, ...)`
/// y `repeat(auto-fit, ...)`.
pub fn parse_grid_template_tracks(input: &str) -> Option<Vec<GridTemplateComponent<String>>> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "none" {
        return Some(Vec::new());
    }
    let tokens = split_ws_top_level(trimmed);
    let mut out = Vec::with_capacity(tokens.len());
    for tok in tokens {
        if let Some(inner) = tok.strip_prefix("repeat(").and_then(|r| r.strip_suffix(')')) {
            let args = split_comma_top_level(inner);
            if args.len() != 2 {
                return None;
            }
            let count = match args[0] {
                "auto-fill" => RepetitionCount::AutoFill,
                "auto-fit" => RepetitionCount::AutoFit,
                n_str => {
                    let n = n_str.parse::<u16>().ok()?;
                    if n == 0 || n > MAX_GRID_REPEAT_COUNT {
                        return None;
                    }
                    RepetitionCount::Count(n)
                }
            };
            let track_tokens = split_ws_top_level(args[1]);
            if track_tokens.is_empty() {
                return None;
            }
            let mut tracks = Vec::with_capacity(track_tokens.len());
            for tt in track_tokens {
                tracks.push(parse_track_sizing(tt)?);
            }
            out.push(GridTemplateComponent::Repeat(GridTemplateRepetition {
                count,
                tracks,
                line_names: Vec::new(),
            }));
        } else {
            out.push(GridTemplateComponent::Single(parse_track_sizing(tok)?));
        }
    }
    Some(out)
}

/// Parsea `gridAutoColumns` / `gridAutoRows`.
pub fn parse_grid_auto_tracks(input: &str) -> Option<Vec<TrackSizingFunction>> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "auto" {
        return Some(Vec::new());
    }
    let tokens = split_ws_top_level(trimmed);
    let mut out = Vec::with_capacity(tokens.len());
    for tok in tokens {
        out.push(parse_track_sizing(tok)?);
    }
    Some(out)
}

/// Parsea `gridAutoFlow`: `"row"`, `"column"`, `"dense"`, `"row dense"`, `"column dense"`.
pub fn parse_grid_auto_flow(input: &str) -> Option<GridAutoFlow> {
    let normalized: Vec<&str> = input.split_whitespace().collect();
    match normalized.as_slice() {
        ["row"] => Some(GridAutoFlow::Row),
        ["column"] => Some(GridAutoFlow::Column),
        ["dense"] | ["row", "dense"] | ["dense", "row"] => Some(GridAutoFlow::RowDense),
        ["column", "dense"] | ["dense", "column"] => Some(GridAutoFlow::ColumnDense),
        _ => None,
    }
}

/// Parsea un extremo de colocación (`auto`, `1`, `-1`, `span 2`).
pub fn parse_grid_placement(tok: &str) -> Option<GridPlacement<String>> {
    let t = tok.trim();
    if t.is_empty() || t == "auto" {
        return Some(GridPlacement::Auto);
    }
    if let Some(rest) = t.strip_prefix("span") {
        let n = rest.trim().parse::<u16>().ok()?;
        if n == 0 {
            return None;
        }
        return Some(GridPlacement::Span(n));
    }
    if let Ok(line_num) = t.parse::<i16>() {
        if line_num == 0 {
            return None;
        }
        return Some(line(line_num));
    }
    None
}

/// Parsea `gridColumn` / `gridRow`: `"1"`, `"span 2"`, `"1 / 3"`, `"1 / -1"`, `"2 / span 2"`.
pub fn parse_grid_line(input: &str) -> Option<Line<GridPlacement<String>>> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "auto" {
        return Some(Line {
            start: GridPlacement::Auto,
            end: GridPlacement::Auto,
        });
    }
    if let Some((lhs, rhs)) = trimmed.split_once('/') {
        let start = parse_grid_placement(lhs)?;
        let end = parse_grid_placement(rhs)?;
        return Some(Line { start, end });
    }
    let start = parse_grid_placement(trimmed)?;
    Some(Line {
        start,
        end: GridPlacement::Auto,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_repeat_minmax_and_mixed_tracks() {
        let t = parse_grid_template_tracks("80px repeat(2, 1fr) minmax(120px, 2fr) auto").unwrap();
        assert_eq!(t.len(), 4);
        let auto_fit = parse_grid_template_tracks("repeat(auto-fit, minmax(120px, 1fr))").unwrap();
        assert_eq!(auto_fit.len(), 1);
        assert!(parse_grid_template_tracks("repeat(65535, 1fr)").is_none());
        assert!(parse_grid_template_tracks("repeat(257, 1fr)").is_none());
        assert!(parse_grid_template_tracks("repeat(256, 1fr)").is_some());
    }

    #[test]
    fn parses_grid_lines_and_spans() {
        let l1 = parse_grid_line("1 / span 3").unwrap();
        assert_eq!(l1.start, line(1));
        assert_eq!(l1.end, span(3));

        let l2 = parse_grid_line("1 / -1").unwrap();
        assert_eq!(l2.start, line(1));
        assert_eq!(l2.end, line(-1));

        let l3 = parse_grid_line("span 2").unwrap();
        assert_eq!(l3.start, span(2));
        assert_eq!(l3.end, GridPlacement::Auto);
    }

    #[test]
    fn parses_grid_auto_flow() {
        assert_eq!(parse_grid_auto_flow("row"), Some(GridAutoFlow::Row));
        assert_eq!(parse_grid_auto_flow("column dense"), Some(GridAutoFlow::ColumnDense));
        assert_eq!(parse_grid_auto_flow("dense"), Some(GridAutoFlow::RowDense));
    }
}
