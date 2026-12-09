//! Evaluador del programa de texto del oráculo (`node ...` / `layout ...`)
//! sobre `ElurLayoutTree` (Taffy 0.14 — Flexbox L1 + CSS Grid + Block).
//!
//! 100 % retrocompatible con el protocolo stdin/stdout de `yoga_oracle` y
//! ampliado con separación de comas respetando paréntesis para CSS Grid
//! (`repeat(3, 1fr)`, `minmax(120px, 1fr)`).

use crate::{
    ElurLayoutTree, ELUR_MEASURE_AT_MOST, ELUR_MEASURE_EXACTLY,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::fmt::Write;

#[derive(Clone, Copy, Default)]
struct MeasureSpec {
    w: f32,
    h: f32,
    line_h: f32,
    max_lines: i32,
}

extern "C" fn oracle_measure_cb(
    ctx: *mut c_void,
    w: f32,
    w_mode: u8,
    h: f32,
    h_mode: u8,
    out_w: *mut f32,
    out_h: *mut f32,
) {
    let m = unsafe { *(ctx as *const MeasureSpec) };
    let mut ow = m.w;
    if w_mode == ELUR_MEASURE_EXACTLY {
        ow = w;
    } else if w_mode == ELUR_MEASURE_AT_MOST && w < ow {
        ow = w;
    }
    let mut lines = 1.0f32;
    if m.line_h > 0.0 && ow < m.w - 0.5 && ow > 0.0 {
        lines = (m.w / ow).ceil();
    }
    if m.max_lines > 0 && lines > m.max_lines as f32 {
        lines = m.max_lines as f32;
    }
    let mut oh = if m.line_h > 0.0 { m.line_h * lines } else { m.h };
    if h_mode == ELUR_MEASURE_EXACTLY {
        oh = h;
    } else if h_mode == ELUR_MEASURE_AT_MOST && h < oh {
        oh = h;
    }
    unsafe {
        *out_w = ow;
        *out_h = oh;
    }
}

fn split_props_top_level(props: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    for (i, ch) in props.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                let seg = props[start..i].trim();
                if !seg.is_empty() {
                    out.push(seg);
                }
                start = i + 1;
            }
            _ => {}
        }
    }
    let tail = props[start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

fn parse_measure(raw: &str) -> MeasureSpec {
    let parts: Vec<&str> = raw.split('x').collect();
    let w = parts.first().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
    let h = parts.get(1).and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
    let line_h = parts.get(2).and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
    let max_lines = parts.get(3).and_then(|s| s.parse::<i32>().ok()).unwrap_or(0);
    MeasureSpec { w, h, line_h, max_lines }
}

pub fn eval_program(program: &str) -> String {
    let mut tree = ElurLayoutTree::new(0.0);
    let mut nodes: HashMap<String, u32> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    // Mantiene vivos los `MeasureSpec` boxed durante toda la sesión del programa.
    let mut boxed_measures: Vec<Box<MeasureSpec>> = Vec::new();
    let mut result = String::new();

    for raw_line in program.lines() {
        let line = raw_line.trim_end_matches('\r').trim();
        if line.is_empty() {
            continue;
        }
        let mut iter = line.splitn(4, char::is_whitespace);
        let cmd = iter.next().unwrap_or("");
        if cmd == "node" {
            let Some(id) = iter.next() else { continue };
            let Some(parent) = iter.next() else { continue };
            let props = iter.next().unwrap_or("");
            let nid = tree.node_new();
            for kv in split_props_top_level(props) {
                if let Some(rest) = kv.strip_prefix("measure=") {
                    let spec = Box::new(parse_measure(rest));
                    let ptr = &*spec as *const MeasureSpec as *mut c_void;
                    boxed_measures.push(spec);
                    tree.set_measure(nid, oracle_measure_cb, ptr);
                    continue;
                }
                if let Some((k, v)) = kv.split_once('=') {
                    let k = k.trim();
                    let v = v.trim();
                    let parsed_num = v.parse::<f64>();
                    let (is_num, num) = match parsed_num {
                        Ok(n) if n.is_finite() => (true, n),
                        _ => (false, 0.0),
                    };
                    tree.set_style(nid, k, num, v, is_num);
                }
            }
            nodes.insert(id.to_string(), nid);
            order.push(id.to_string());
            if parent != "-" {
                if let Some(&pid) = nodes.get(parent) {
                    let idx = tree.child_count(pid);
                    tree.insert_child(pid, nid, idx);
                }
            }
        } else if cmd == "layout" {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                let root_id = parts[1];
                let w = parts[2].parse::<f32>().unwrap_or(f32::NAN);
                let h = parts[3].parse::<f32>().unwrap_or(f32::NAN);
                let extra = &parts[4..];
                let rtl = extra.iter().any(|&f| f == "rtl");
                let include_content = extra.iter().any(|&f| f == "+content");
                if let Some(&rnid) = nodes.get(root_id) {
                    tree.compute(rnid, w, h, rtl);
                    for id in &order {
                        if let Some(&nid) = nodes.get(id) {
                            if let Some((x, y, rw, rh)) = tree.get_rect(nid) {
                                if include_content {
                                    let (cw, ch) = tree.get_content_size(nid).unwrap_or((rw, rh));
                                    let _ = writeln!(result, "{id} {x:.2} {y:.2} {rw:.2} {rh:.2} {cw:.2} {ch:.2}");
                                } else {
                                    let _ = writeln!(result, "{id} {x:.2} {y:.2} {rw:.2} {rh:.2}");
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    drop(boxed_measures);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_css_grid_with_repeat_and_spans() {
        let prog = "\
node root - display=grid,gridTemplateColumns=80px repeat(2, 1fr),alignContent=start,gap=10
node header root height=40,gridColumn=1 / span 3,gridRow=1
node sidebar root gridColumn=1,gridRow=2
node main root height=100,gridColumn=2 / span 2,gridRow=2
layout root 400 200
";
        let out = eval_program(prog);
        let mut map = HashMap::new();
        for l in out.lines() {
            let p: Vec<&str> = l.split_whitespace().collect();
            map.insert(
                p[0].to_string(),
                (
                    p[1].parse::<f32>().unwrap(),
                    p[2].parse::<f32>().unwrap(),
                    p[3].parse::<f32>().unwrap(),
                    p[4].parse::<f32>().unwrap(),
                ),
            );
        }
        assert_eq!(map["header"], (0.0, 0.0, 400.0, 40.0));
        assert_eq!(map["sidebar"], (0.0, 50.0, 80.0, 100.0));
        assert_eq!(map["main"], (90.0, 50.0, 310.0, 100.0));
    }

    #[test]
    fn emits_content_size_when_requested_with_plus_content() {
        let prog = "\
node root - width=100,height=40,overflow=hidden
node child root width=180,height=20
layout root 100 40 +content
";
        let out = eval_program(prog);
        let first = out.lines().next().unwrap();
        let p: Vec<&str> = first.split_whitespace().collect();
        assert_eq!(p.len(), 7);
        assert_eq!(p[0], "root");
        assert_eq!(p[3].parse::<f32>().unwrap(), 100.0);
        assert!(p[5].parse::<f32>().unwrap() >= 180.0);
    }

    #[test]
    fn evaluates_rtl_logical_padding_and_placement() {
        let prog = "\
node root - flexDirection=row,width=200,height=50,paddingInlineStart=20
node a root width=40,height=20
layout root 200 50 rtl
";
        let out = eval_program(prog);
        let a_line = out.lines().find(|l| l.starts_with("a ")).unwrap();
        let p: Vec<&str> = a_line.split_whitespace().collect();
        let ax = p[1].parse::<f32>().unwrap();
        // In RTL with paddingInlineStart=20 (right edge), child of width 40 starts at x = 200 - 20 - 40 = 140
        assert!((ax - 140.0).abs() < 0.5, "expected RTL x=140, got {ax}");
    }
}
