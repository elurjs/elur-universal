//! Núcleo del motor de layout unificado de Elur Universal sobre Taffy 0.14
//! (Flexbox L1 + CSS Grid + Block + RTL + `display:contents` + `position:static`).
//!
//! Expone dos contratos C-ABI sin dependencias externas:
//!   1. `native/layout/elur_layout.h` (`elur_layout_*`) para Android, Linux y Windows.
//!   2. `native/layout-oracle/elur_oracle.h` (`elur_oracle_*`) para `layout_oracle.wasm`
//!      y el binario CLI `layout_oracle`.

pub mod grid_parse;
pub mod oracle;
pub mod style;

use crate::style::{NodeRawStyle, RawDir, RawDisplay};
use std::alloc::{alloc, dealloc, Layout as AllocLayout};
use std::ffi::c_void;
use std::ptr;
use taffy::prelude::*;
use taffy::tree::LayoutInput;

pub const ELUR_MEASURE_UNDEFINED: u8 = 0;
pub const ELUR_MEASURE_EXACTLY: u8 = 1;
pub const ELUR_MEASURE_AT_MOST: u8 = 2;

pub const ELUR_DIR_INHERIT: i8 = 0;
pub const ELUR_DIR_LTR: i8 = 1;
pub const ELUR_DIR_RTL: i8 = 2;

pub type ElurMeasureFn = extern "C" fn(
    ctx: *mut c_void,
    w: f32,
    w_mode: u8,
    h: f32,
    h_mode: u8,
    out_w: *mut f32,
    out_h: *mut f32,
);

pub type ElurBaselineFn = extern "C" fn(ctx: *mut c_void, w: f32, h: f32) -> f32;

#[derive(Clone, Copy, Default)]
pub struct NodeHooks {
    pub measure: Option<(ElurMeasureFn, *mut c_void)>,
    pub baseline: Option<(ElurBaselineFn, *mut c_void)>,
}

// Single-threaded host / JsThread ownership (mismo contrato que Yoga).
unsafe impl Send for NodeHooks {}

struct NodeEntry {
    taffy_id: NodeId,
    raw: NodeRawStyle,
    parent: u32,
    children: Vec<u32>,
    effective_rtl: bool,
    style_dirty: bool,
    children_dirty: bool,
}

pub struct ElurLayoutTree {
    taffy: TaffyTree<NodeHooks>,
    /// Slot 0 reservado como centinela inválido (`ElurLayoutNode == 0`).
    nodes: Vec<Option<NodeEntry>>,
    free_list: Vec<u32>,
    point_scale_factor: f32,
    last_root_rtl: bool,
    has_computed: bool,
}

impl ElurLayoutTree {
    pub fn new(point_scale_factor: f32) -> Self {
        let mut taffy: TaffyTree<NodeHooks> = TaffyTree::new();
        // Manejamos el pixel snapping con `point_scale_factor` explícito al leer
        // rects para igualar la semántica exacta de `PointScaleFactor` (ADR-0120).
        taffy.disable_rounding();
        Self {
            taffy,
            nodes: vec![None],
            free_list: Vec::new(),
            point_scale_factor,
            last_root_rtl: false,
            has_computed: false,
        }
    }

    pub fn set_scale(&mut self, point_scale_factor: f32) {
        self.point_scale_factor = point_scale_factor;
    }

    pub fn node_new(&mut self) -> u32 {
        let raw = NodeRawStyle::default();
        let taffy_id = self
            .taffy
            .new_leaf_with_context(raw.to_taffy_style(false), NodeHooks::default())
            .expect("taffy new_leaf");
        let entry = NodeEntry {
            taffy_id,
            raw,
            parent: 0,
            children: Vec::new(),
            effective_rtl: false,
            style_dirty: true,
            children_dirty: false,
        };
        if let Some(id) = self.free_list.pop() {
            self.nodes[id as usize] = Some(entry);
            id
        } else {
            let id = self.nodes.len() as u32;
            self.nodes.push(Some(entry));
            id
        }
    }

    fn get(&self, id: u32) -> Option<&NodeEntry> {
        self.nodes.get(id as usize).and_then(|o| o.as_ref())
    }

    fn get_mut(&mut self, id: u32) -> Option<&mut NodeEntry> {
        self.nodes.get_mut(id as usize).and_then(|o| o.as_mut())
    }

    pub fn node_free(&mut self, id: u32) {
        let parent_id = match self.get(id) {
            Some(n) => n.parent,
            None => return,
        };
        if parent_id != 0 {
            self.remove_child(parent_id, id);
        }
        let child_ids: Vec<u32> = self
            .get(id)
            .map(|n| n.children.clone())
            .unwrap_or_default();
        for c in child_ids {
            if let Some(cn) = self.get_mut(c) {
                if cn.parent == id {
                    cn.parent = 0;
                }
            }
        }
        if let Some(entry) = self.nodes.get_mut(id as usize).and_then(|o| o.take()) {
            let _ = self.taffy.remove(entry.taffy_id);
            self.free_list.push(id);
        }
    }

    fn mark_ancestor_children_dirty(&mut self, mut id: u32) {
        while id != 0 {
            let next = if let Some(n) = self.get_mut(id) {
                n.children_dirty = true;
                if n.raw.display == RawDisplay::Contents {
                    n.parent
                } else {
                    0
                }
            } else {
                0
            };
            id = next;
        }
    }

    pub fn insert_child(&mut self, parent: u32, child: u32, index: u32) {
        if parent == 0 || child == 0 || parent == child {
            return;
        }
        if self.get(parent).is_none() || self.get(child).is_none() {
            return;
        }
        let old_parent = self.get(child).map(|n| n.parent).unwrap_or(0);
        if old_parent != 0 {
            self.remove_child(old_parent, child);
        }
        if let Some(p) = self.get_mut(parent) {
            let idx = (index as usize).min(p.children.len());
            p.children.insert(idx, child);
        }
        if let Some(c) = self.get_mut(child) {
            c.parent = parent;
        }
        self.mark_ancestor_children_dirty(parent);
    }

    pub fn remove_child(&mut self, parent: u32, child: u32) {
        if let Some(p) = self.get_mut(parent) {
            if let Some(pos) = p.children.iter().position(|&c| c == child) {
                p.children.remove(pos);
            }
        }
        if let Some(c) = self.get_mut(child) {
            if c.parent == parent {
                c.parent = 0;
            }
        }
        self.mark_ancestor_children_dirty(parent);
    }

    pub fn move_child(&mut self, parent: u32, child: u32, index: u32) {
        if let Some(p) = self.get_mut(parent) {
            if let Some(pos) = p.children.iter().position(|&c| c == child) {
                p.children.remove(pos);
                let idx = (index as usize).min(p.children.len());
                p.children.insert(idx, child);
            }
        }
        self.mark_ancestor_children_dirty(parent);
    }

    pub fn child_count(&self, parent: u32) -> u32 {
        self.get(parent).map(|p| p.children.len() as u32).unwrap_or(0)
    }

    pub fn child_at(&self, parent: u32, index: u32) -> u32 {
        self.get(parent)
            .and_then(|p| p.children.get(index as usize).copied())
            .unwrap_or(0)
    }

    pub fn set_style(&mut self, id: u32, key: &str, num: f64, s: &str, is_num: bool) -> bool {
        let (changed, was_contents, now_contents, parent) = match self.get_mut(id) {
            Some(n) => {
                let before = n.raw.display == RawDisplay::Contents;
                let ok = n.raw.apply(key, num, s, is_num);
                if ok {
                    n.style_dirty = true;
                }
                let after = n.raw.display == RawDisplay::Contents;
                (ok, before, after, n.parent)
            }
            None => return false,
        };
        if changed && (was_contents != now_contents) && parent != 0 {
            self.mark_ancestor_children_dirty(parent);
        }
        changed
    }

    pub fn reset_style(&mut self, id: u32, key: &str) -> bool {
        let (changed, was_contents, now_contents, parent) = match self.get_mut(id) {
            Some(n) => {
                let before = n.raw.display == RawDisplay::Contents;
                let ok = n.raw.reset(key);
                if ok {
                    n.style_dirty = true;
                }
                let after = n.raw.display == RawDisplay::Contents;
                (ok, before, after, n.parent)
            }
            None => return false,
        };
        if changed && (was_contents != now_contents) && parent != 0 {
            self.mark_ancestor_children_dirty(parent);
        }
        changed
    }

    pub fn clear_padding(&mut self, id: u32) {
        if let Some(n) = self.get_mut(id) {
            n.raw.padding = crate::style::LogicalEdges::default();
            n.style_dirty = true;
        }
    }

    pub fn is_display_none(&self, id: u32) -> bool {
        self.get(id)
            .map(|n| n.raw.display == RawDisplay::None)
            .unwrap_or(false)
    }

    pub fn has_measure(&self, id: u32) -> bool {
        self.get(id)
            .and_then(|n| self.taffy.get_node_context(n.taffy_id))
            .map(|h| h.measure.is_some())
            .unwrap_or(false)
    }

    pub fn set_dir(&mut self, id: u32, dir: i8) {
        if let Some(n) = self.get_mut(id) {
            n.raw.dir = match dir {
                ELUR_DIR_LTR => RawDir::Ltr,
                ELUR_DIR_RTL => RawDir::Rtl,
                _ => RawDir::Inherit,
            };
            n.style_dirty = true;
        }
    }

    pub fn get_margin(&self, id: u32, edge: u8) -> f32 {
        match self.get(id) {
            Some(n) => n.raw.margin.physical_points(edge, n.effective_rtl),
            None => 0.0,
        }
    }

    pub fn set_measure(&mut self, id: u32, func: ElurMeasureFn, ctx: *mut c_void) {
        if let Some(tid) = self.get(id).map(|n| n.taffy_id) {
            if let Some(hooks) = self.taffy.get_node_context_mut(tid) {
                hooks.measure = Some((func, ctx));
            }
            let _ = self.taffy.mark_dirty(tid);
        }
    }

    pub fn set_baseline(&mut self, id: u32, func: ElurBaselineFn, ctx: *mut c_void) {
        if let Some(tid) = self.get(id).map(|n| n.taffy_id) {
            if let Some(hooks) = self.taffy.get_node_context_mut(tid) {
                hooks.baseline = Some((func, ctx));
            }
            let _ = self.taffy.mark_dirty(tid);
        }
    }

    pub fn clear_measure(&mut self, id: u32) {
        if let Some(tid) = self.get(id).map(|n| n.taffy_id) {
            if let Some(hooks) = self.taffy.get_node_context_mut(tid) {
                hooks.measure = None;
                hooks.baseline = None;
            }
            let _ = self.taffy.mark_dirty(tid);
        }
    }

    pub fn mark_dirty(&mut self, id: u32) {
        if let Some(tid) = self.get(id).map(|n| n.taffy_id) {
            let _ = self.taffy.mark_dirty(tid);
        }
    }

    /// Recolecta los hijos efectivos en Taffy (elevando hijos de nodos
    /// `display:contents` al ancestro no-contents).
    fn collect_effective_taffy_children(&self, id: u32, out: &mut Vec<NodeId>) {
        let Some(node) = self.get(id) else { return };
        for &cid in &node.children {
            if let Some(child) = self.get(cid) {
                if child.raw.display == RawDisplay::Contents {
                    self.collect_effective_taffy_children(cid, out);
                } else {
                    out.push(child.taffy_id);
                }
            }
        }
    }

    /// Sincroniza dirección RTL efectiva, estilos y lista de hijos en Taffy
    /// antes de `compute_layout_with_measure`.
    fn sync_subtree(&mut self, id: u32, inherited_rtl: bool, force_style: bool) {
        let (taffy_id, effective_rtl, need_style, need_children, is_contents, children_copy) = {
            let Some(n) = self.get(id) else { return };
            let eff_rtl = match n.raw.dir {
                RawDir::Inherit => inherited_rtl,
                RawDir::Ltr => false,
                RawDir::Rtl => true,
            };
            let rtl_changed = eff_rtl != n.effective_rtl;
            (
                n.taffy_id,
                eff_rtl,
                n.style_dirty || rtl_changed || force_style,
                n.children_dirty,
                n.raw.display == RawDisplay::Contents,
                n.children.clone(),
            )
        };

        if need_style {
            let taffy_style = {
                let n = self.get_mut(id).unwrap();
                n.effective_rtl = effective_rtl;
                n.style_dirty = false;
                n.raw.to_taffy_style(effective_rtl)
            };
            let _ = self.taffy.set_style(taffy_id, taffy_style);
        }

        for cid in &children_copy {
            self.sync_subtree(*cid, effective_rtl, force_style);
        }

        if need_children && !is_contents {
            let mut eff = Vec::new();
            self.collect_effective_taffy_children(id, &mut eff);
            let _ = self.taffy.set_children(taffy_id, &eff);
            if let Some(n) = self.get_mut(id) {
                n.children_dirty = false;
            }
        } else if need_children && is_contents {
            let _ = self.taffy.set_children(taffy_id, &[]);
            if let Some(n) = self.get_mut(id) {
                n.children_dirty = false;
            }
        }
    }

    pub fn compute(&mut self, root: u32, avail_w: f32, avail_h: f32, rtl: bool) {
        let Some(root_tid) = self.get(root).map(|n| n.taffy_id) else {
            return;
        };
        let rtl_changed = !self.has_computed || self.last_root_rtl != rtl;
        self.last_root_rtl = rtl;
        self.has_computed = true;
        self.sync_subtree(root, rtl, rtl_changed);

        let avail = Size {
            width: if avail_w.is_nan() || !avail_w.is_finite() {
                AvailableSpace::MaxContent
            } else {
                AvailableSpace::Definite(avail_w)
            },
            height: if avail_h.is_nan() || !avail_h.is_finite() {
                AvailableSpace::MaxContent
            } else {
                AvailableSpace::Definite(avail_h)
            },
        };

        // Si el root tiene size.width/height auto y recibimos viewport definido,
        // Yoga le da al root el tamaño del viewport (ADR-0107 / ADR-0120).
        // Aplicamos temporalmente el tamaño definido si el root tenía `auto`
        // para garantizar 100 % de paridad con el comportamiento raíz de Yoga.
        let (orig_root_style, patched_root) = {
            let n = self.get(root).unwrap();
            let mut st = self.taffy.style(root_tid).unwrap().clone();
            let mut changed = false;
            if n.raw.size.width.is_auto() && avail_w.is_finite() {
                st.size.width = Dimension::length(avail_w);
                changed = true;
            }
            if n.raw.size.height.is_auto() && avail_h.is_finite() {
                st.size.height = Dimension::length(avail_h);
                changed = true;
            }
            if changed {
                let orig = self.taffy.style(root_tid).unwrap().clone();
                let _ = self.taffy.set_style(root_tid, st);
                (Some(orig), true)
            } else {
                (None, false)
            }
        };

        let _ = self.taffy.compute_layout_with_measure(
            root_tid,
            avail,
            |inputs: LayoutInput, _node_id, ctx, style| {
                let mut baseline_hook: Option<(ElurBaselineFn, *mut c_void)> = None;
                let measure_hook = ctx.and_then(|h| {
                    baseline_hook = h.baseline;
                    h.measure
                });

                let mut output = taffy::compute_leaf_layout(
                    inputs,
                    style,
                    |_, _| 0.0,
                    |known_dimensions, available_space| {
                        let Some((measure_fn, user_ctx)) = measure_hook else {
                            return Size::ZERO;
                        };
                        let (w, w_mode) = match known_dimensions.width {
                            Some(kw) => (kw, ELUR_MEASURE_EXACTLY),
                            None => match available_space.width {
                                AvailableSpace::Definite(aw) => (aw, ELUR_MEASURE_AT_MOST),
                                AvailableSpace::MinContent => (0.0, ELUR_MEASURE_AT_MOST),
                                AvailableSpace::MaxContent => (f32::NAN, ELUR_MEASURE_UNDEFINED),
                            },
                        };
                        let (h, h_mode) = match known_dimensions.height {
                            Some(kh) => (kh, ELUR_MEASURE_EXACTLY),
                            None => match available_space.height {
                                AvailableSpace::Definite(ah) => (ah, ELUR_MEASURE_AT_MOST),
                                AvailableSpace::MinContent => (0.0, ELUR_MEASURE_AT_MOST),
                                AvailableSpace::MaxContent => (f32::NAN, ELUR_MEASURE_UNDEFINED),
                            },
                        };
                        let mut out_w = 0.0f32;
                        let mut out_h = 0.0f32;
                        measure_fn(user_ctx, w, w_mode, h, h_mode, &mut out_w, &mut out_h);
                        Size {
                            width: known_dimensions.width.unwrap_or(out_w),
                            height: known_dimensions.height.unwrap_or(out_h),
                        }
                    },
                );

                if let Some((base_fn, base_ctx)) = baseline_hook {
                    let b = base_fn(base_ctx, output.size.width, output.size.height);
                    output.baselines.first = Some(b);
                    output.baselines.last = Some(b);
                }
                output
            },
        );

        if patched_root {
            if let Some(orig) = orig_root_style {
                let _ = self.taffy.set_style(root_tid, orig);
            }
        }
    }

    fn snap(&self, v: f32) -> f32 {
        if self.point_scale_factor > 0.0 {
            (v * self.point_scale_factor).round() / self.point_scale_factor
        } else {
            v
        }
    }

    pub fn get_rect(&self, id: u32) -> Option<(f32, f32, f32, f32)> {
        let n = self.get(id)?;
        if n.raw.display == RawDisplay::Contents || n.raw.display == RawDisplay::None {
            return Some((0.0, 0.0, 0.0, 0.0));
        }
        let l = self.taffy.layout(n.taffy_id).ok()?;
        let x = self.snap(l.location.x);
        let y = self.snap(l.location.y);
        let w = self.snap(l.size.width);
        let h = self.snap(l.size.height);
        Some((x, y, w, h))
    }

    pub fn get_content_size(&self, id: u32) -> Option<(f32, f32)> {
        let n = self.get(id)?;
        let l = self.taffy.layout(n.taffy_id).ok()?;
        let cw = l.size.width.max(l.scrollable_overflow_rect.right);
        let ch = l.size.height.max(l.scrollable_overflow_rect.bottom);
        Some((self.snap(cw), self.snap(ch)))
    }
}

// ============================================================================
// C-ABI: native/layout/elur_layout.h
// ============================================================================

#[unsafe(no_mangle)]
pub extern "C" fn elur_layout_tree_new(point_scale_factor: f32) -> *mut ElurLayoutTree {
    Box::into_raw(Box::new(ElurLayoutTree::new(point_scale_factor)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_tree_free(tree: *mut ElurLayoutTree) {
    if !tree.is_null() {
        unsafe { drop(Box::from_raw(tree)) };
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_tree_set_scale(
    tree: *mut ElurLayoutTree,
    point_scale_factor: f32,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.set_scale(point_scale_factor);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_node_new(tree: *mut ElurLayoutTree) -> u32 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        match unsafe { tree.as_mut() } {
            Some(t) => t.node_new(),
            None => 0,
        }
    }))
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_node_free(tree: *mut ElurLayoutTree, node: u32) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.node_free(node);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_insert_child(
    tree: *mut ElurLayoutTree,
    parent: u32,
    child: u32,
    index: u32,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.insert_child(parent, child, index);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_remove_child(
    tree: *mut ElurLayoutTree,
    parent: u32,
    child: u32,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.remove_child(parent, child);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_move_child(
    tree: *mut ElurLayoutTree,
    parent: u32,
    child: u32,
    index: u32,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.move_child(parent, child, index);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_child_count(
    tree: *const ElurLayoutTree,
    parent: u32,
) -> u32 {
    match unsafe { tree.as_ref() } {
        Some(t) => t.child_count(parent),
        None => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_child_at(
    tree: *const ElurLayoutTree,
    parent: u32,
    index: u32,
) -> u32 {
    match unsafe { tree.as_ref() } {
        Some(t) => t.child_at(parent, index),
        None => 0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_set_style(
    tree: *mut ElurLayoutTree,
    node: u32,
    key: *const u8,
    key_len: usize,
    num: f64,
    str_ptr: *const u8,
    str_len: usize,
    is_num: bool,
) -> bool {
    let Some(t) = (unsafe { tree.as_mut() }) else {
        return false;
    };
    if key.is_null() || key_len == 0 {
        return false;
    }
    let k = match std::str::from_utf8(unsafe { std::slice::from_raw_parts(key, key_len) }) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let s = if str_ptr.is_null() || str_len == 0 {
        ""
    } else {
        match std::str::from_utf8(unsafe { std::slice::from_raw_parts(str_ptr, str_len) }) {
            Ok(v) => v,
            Err(_) => return false,
        }
    };
    t.set_style(node, k, num, s, is_num)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_reset_style(
    tree: *mut ElurLayoutTree,
    node: u32,
    key: *const u8,
    key_len: usize,
) -> bool {
    let Some(t) = (unsafe { tree.as_mut() }) else {
        return false;
    };
    if key.is_null() || key_len == 0 {
        return false;
    }
    let k = match std::str::from_utf8(unsafe { std::slice::from_raw_parts(key, key_len) }) {
        Ok(s) => s,
        Err(_) => return false,
    };
    t.reset_style(node, k)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_clear_padding(tree: *mut ElurLayoutTree, node: u32) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.clear_padding(node);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_set_dir(
    tree: *mut ElurLayoutTree,
    node: u32,
    dir: i8,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.set_dir(node, dir);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_is_display_none(
    tree: *const ElurLayoutTree,
    node: u32,
) -> bool {
    match unsafe { tree.as_ref() } {
        Some(t) => t.is_display_none(node),
        None => false,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_get_margin(
    tree: *const ElurLayoutTree,
    node: u32,
    edge: u8,
) -> f32 {
    match unsafe { tree.as_ref() } {
        Some(t) => t.get_margin(node, edge),
        None => 0.0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_set_measure(
    tree: *mut ElurLayoutTree,
    node: u32,
    func: ElurMeasureFn,
    ctx: *mut c_void,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.set_measure(node, func, ctx);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_set_baseline(
    tree: *mut ElurLayoutTree,
    node: u32,
    func: ElurBaselineFn,
    ctx: *mut c_void,
) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.set_baseline(node, func, ctx);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_clear_measure(tree: *mut ElurLayoutTree, node: u32) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.clear_measure(node);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_has_measure(
    tree: *const ElurLayoutTree,
    node: u32,
) -> bool {
    match unsafe { tree.as_ref() } {
        Some(t) => t.has_measure(node),
        None => false,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_mark_dirty(tree: *mut ElurLayoutTree, node: u32) {
    if let Some(t) = unsafe { tree.as_mut() } {
        t.mark_dirty(node);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_compute(
    tree: *mut ElurLayoutTree,
    root: u32,
    avail_w: f32,
    avail_h: f32,
    rtl: bool,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if let Some(t) = unsafe { tree.as_mut() } {
            t.compute(root, avail_w, avail_h, rtl);
        }
    }));
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_get_rect(
    tree: *const ElurLayoutTree,
    node: u32,
    x: *mut f32,
    y: *mut f32,
    w: *mut f32,
    h: *mut f32,
) -> bool {
    let Some(t) = (unsafe { tree.as_ref() }) else {
        return false;
    };
    let Some((rx, ry, rw, rh)) = t.get_rect(node) else {
        return false;
    };
    unsafe {
        if !x.is_null() {
            *x = rx;
        }
        if !y.is_null() {
            *y = ry;
        }
        if !w.is_null() {
            *w = rw;
        }
        if !h.is_null() {
            *h = rh;
        }
    }
    true
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_get_content_size(
    tree: *const ElurLayoutTree,
    node: u32,
    w: *mut f32,
    h: *mut f32,
) -> bool {
    let Some(t) = (unsafe { tree.as_ref() }) else {
        return false;
    };
    let Some((cw, ch)) = t.get_content_size(node) else {
        return false;
    };
    unsafe {
        if !w.is_null() {
            *w = cw;
        }
        if !h.is_null() {
            *h = ch;
        }
    }
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn elur_layout_engine_name() -> *const u8 {
    b"taffy\0".as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_layout_has_capability(cap: *const u8, cap_len: usize) -> bool {
    if cap.is_null() || cap_len == 0 {
        return false;
    }
    let Ok(s) = std::str::from_utf8(unsafe { std::slice::from_raw_parts(cap, cap_len) }) else {
        return false;
    };
    matches!(
        s,
        "flex" | "grid" | "block" | "rtl" | "aspect-ratio" | "box-sizing" | "display-contents" | "baseline"
    )
}

// ============================================================================
// C-ABI / WASM: native/layout-oracle/elur_oracle.h
// ============================================================================

/// Encabezado de 8 bytes delante de cada bloque asignado por `elur_oracle_alloc`
/// para poder liberar con el `AllocLayout` exacto en `elur_oracle_free`.
const ALLOC_HDR: usize = 8;

#[unsafe(no_mangle)]
pub extern "C" fn elur_oracle_alloc(size: i32) -> *mut u8 {
    if size <= 0 {
        return ptr::null_mut();
    }
    let total = (size as usize).saturating_add(ALLOC_HDR);
    let Ok(layout) = AllocLayout::from_size_align(total, 8) else {
        return ptr::null_mut();
    };
    unsafe {
        let base = alloc(layout);
        if base.is_null() {
            return ptr::null_mut();
        }
        *(base as *mut u64) = total as u64;
        base.add(ALLOC_HDR)
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_oracle_free(ptr_val: *mut u8) {
    if ptr_val.is_null() {
        return;
    }
    unsafe {
        let base = ptr_val.sub(ALLOC_HDR);
        let total = *(base as *const u64) as usize;
        if let Ok(layout) = AllocLayout::from_size_align(total, 8) {
            dealloc(base, layout);
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn elur_oracle_eval(
    input: *const u8,
    input_len: i32,
    out: *mut u8,
    out_cap: i32,
) -> i32 {
    if input.is_null() || input_len < 0 {
        return -1;
    }
    let Ok(program) = std::str::from_utf8(unsafe {
        std::slice::from_raw_parts(input, input_len as usize)
    }) else {
        return -1;
    };
    let Ok(res) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        oracle::eval_program(program)
    })) else {
        return -1;
    };
    let bytes = res.as_bytes();
    let Ok(needed) = i32::try_from(bytes.len()) else {
        return -1;
    };
    if out.is_null() || out_cap < needed {
        return -needed;
    }
    if needed > 0 {
        unsafe { ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    }
    needed
}

#[unsafe(no_mangle)]
pub extern "C" fn elur_oracle_abi_version() -> i32 {
    2
}

#[unsafe(no_mangle)]
pub extern "C" fn elur_oracle_engine_id() -> i32 {
    // 1 = yoga (legacy), 2 = taffy (flex + css grid + block)
    2
}
