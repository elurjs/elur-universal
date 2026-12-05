//! Tabla normativa de estilos Elur (Flexbox L1 + CSS Grid + Block + RTL +
//! bordes lógicos + `display:contents` + `position:static`), traducida a
//! `taffy::Style` manteniendo el 100 % de paridad con el perfil L1 de Elur.

use crate::grid_parse::{
    parse_grid_auto_flow, parse_grid_auto_tracks, parse_grid_line,
    parse_grid_placement, parse_grid_template_tracks,
};
use taffy::geometry::Point;
use taffy::prelude::*;
use taffy::style::{
    AlignContent, AlignItems, AlignSelf, BoxSizing, Direction, JustifyContent, Overflow,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawDisplay {
    Flex,
    Grid,
    Block,
    None,
    Contents,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawPosition {
    Static,
    Relative,
    Absolute,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawDir {
    Inherit,
    Ltr,
    Rtl,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EdgeVal {
    Unset,
    Length(f32),
    Percent(f32),
    Auto,
}

impl EdgeVal {
    fn to_lp(self) -> LengthPercentage {
        match self {
            EdgeVal::Length(v) => LengthPercentage::length(v),
            EdgeVal::Percent(p) => LengthPercentage::percent(p / 100.0),
            EdgeVal::Unset | EdgeVal::Auto => LengthPercentage::length(0.0),
        }
    }

    fn to_lpa(self) -> LengthPercentageAuto {
        match self {
            EdgeVal::Length(v) => LengthPercentageAuto::length(v),
            EdgeVal::Percent(p) => LengthPercentageAuto::percent(p / 100.0),
            EdgeVal::Auto => LengthPercentageAuto::auto(),
            EdgeVal::Unset => LengthPercentageAuto::length(0.0),
        }
    }

    fn to_inset(self) -> LengthPercentageAuto {
        match self {
            EdgeVal::Length(v) => LengthPercentageAuto::length(v),
            EdgeVal::Percent(p) => LengthPercentageAuto::percent(p / 100.0),
            EdgeVal::Auto | EdgeVal::Unset => LengthPercentageAuto::auto(),
        }
    }

    fn resolved_points(self) -> f32 {
        match self {
            EdgeVal::Length(v) => v,
            _ => 0.0,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct LogicalEdges {
    pub all: Option<EdgeVal>,
    pub horizontal: Option<EdgeVal>,
    pub vertical: Option<EdgeVal>,
    pub top: Option<EdgeVal>,
    pub bottom: Option<EdgeVal>,
    pub left: Option<EdgeVal>,
    pub right: Option<EdgeVal>,
    pub start: Option<EdgeVal>,
    pub end: Option<EdgeVal>,
}

impl LogicalEdges {
    pub fn set_suffix(&mut self, suffix: &str, val: EdgeVal) {
        match suffix {
            "" | "All" | "all" => self.all = Some(val),
            "Top" | "top" | "BlockStart" | "blockStart" => self.top = Some(val),
            "Bottom" | "bottom" | "BlockEnd" | "blockEnd" => self.bottom = Some(val),
            "Right" | "right" => self.right = Some(val),
            "Start" | "start" | "InlineStart" | "inlineStart" => self.start = Some(val),
            "End" | "end" | "InlineEnd" | "inlineEnd" => self.end = Some(val),
            "Horizontal" | "horizontal" | "Inline" | "inline" => self.horizontal = Some(val),
            "Vertical" | "vertical" | "Block" | "block" => self.vertical = Some(val),
            _ => self.left = Some(val),
        }
    }

    pub fn reset_suffix(&mut self, suffix: &str) {
        match suffix {
            "" | "All" | "all" => self.all = None,
            "Top" | "top" | "BlockStart" | "blockStart" => self.top = None,
            "Bottom" | "bottom" | "BlockEnd" | "blockEnd" => self.bottom = None,
            "Right" | "right" => self.right = None,
            "Start" | "start" | "InlineStart" | "inlineStart" => self.start = None,
            "End" | "end" | "InlineEnd" | "inlineEnd" => self.end = None,
            "Horizontal" | "horizontal" | "Inline" | "inline" => self.horizontal = None,
            "Vertical" | "vertical" | "Block" | "block" => self.vertical = None,
            _ => self.left = None,
        }
    }

    /// Precedencia Yoga/CSS: logical Start/End > physical Left/Right > Horizontal/Vertical > All.
    fn resolve_side(
        specific_logical: Option<EdgeVal>,
        specific_physical: Option<EdgeVal>,
        axis: Option<EdgeVal>,
        all: Option<EdgeVal>,
    ) -> EdgeVal {
        specific_logical
            .or(specific_physical)
            .or(axis)
            .or(all)
            .unwrap_or(EdgeVal::Unset)
    }

    pub fn resolve_lp(&self, rtl: bool) -> Rect<LengthPercentage> {
        let (left_log, right_log) = if rtl {
            (self.end, self.start)
        } else {
            (self.start, self.end)
        };
        Rect {
            left: Self::resolve_side(left_log, self.left, self.horizontal, self.all).to_lp(),
            right: Self::resolve_side(right_log, self.right, self.horizontal, self.all).to_lp(),
            top: Self::resolve_side(None, self.top, self.vertical, self.all).to_lp(),
            bottom: Self::resolve_side(None, self.bottom, self.vertical, self.all).to_lp(),
        }
    }

    pub fn resolve_lpa(&self, rtl: bool) -> Rect<LengthPercentageAuto> {
        let (left_log, right_log) = if rtl {
            (self.end, self.start)
        } else {
            (self.start, self.end)
        };
        Rect {
            left: Self::resolve_side(left_log, self.left, self.horizontal, self.all).to_lpa(),
            right: Self::resolve_side(right_log, self.right, self.horizontal, self.all).to_lpa(),
            top: Self::resolve_side(None, self.top, self.vertical, self.all).to_lpa(),
            bottom: Self::resolve_side(None, self.bottom, self.vertical, self.all).to_lpa(),
        }
    }

    pub fn resolve_inset(&self, rtl: bool) -> Rect<LengthPercentageAuto> {
        let (left_log, right_log) = if rtl {
            (self.end, self.start)
        } else {
            (self.start, self.end)
        };
        Rect {
            left: Self::resolve_side(left_log, self.left, self.horizontal, self.all).to_inset(),
            right: Self::resolve_side(right_log, self.right, self.horizontal, self.all).to_inset(),
            top: Self::resolve_side(None, self.top, self.vertical, self.all).to_inset(),
            bottom: Self::resolve_side(None, self.bottom, self.vertical, self.all).to_inset(),
        }
    }

    pub fn physical_points(&self, edge: u8, rtl: bool) -> f32 {
        let (left_log, right_log) = if rtl {
            (self.end, self.start)
        } else {
            (self.start, self.end)
        };
        match edge {
            0 => Self::resolve_side(left_log, self.left, self.horizontal, self.all).resolved_points(),
            1 => Self::resolve_side(None, self.top, self.vertical, self.all).resolved_points(),
            2 => Self::resolve_side(right_log, self.right, self.horizontal, self.all).resolved_points(),
            3 => Self::resolve_side(None, self.bottom, self.vertical, self.all).resolved_points(),
            _ => 0.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct NodeRawStyle {
    pub display: RawDisplay,
    pub position: RawPosition,
    pub dir: RawDir,
    pub box_sizing: BoxSizing,
    pub overflow: Point<Overflow>,
    pub flex_direction: FlexDirection,
    pub flex_wrap: FlexWrap,
    pub flex_grow: f32,
    pub flex_shrink: f32,
    pub flex_basis: Dimension,
    pub justify_content: Option<JustifyContent>,
    pub align_items: Option<AlignItems>,
    pub align_self: Option<AlignSelf>,
    pub align_content: Option<AlignContent>,
    pub justify_items: Option<AlignItems>,
    pub justify_self: Option<AlignSelf>,
    pub aspect_ratio: Option<f32>,
    pub gap: Size<LengthPercentage>,
    pub size: Size<Dimension>,
    pub min_size: Size<LengthPercentageAuto>,
    pub max_size: Size<LengthPercentageAuto>,
    pub padding: LogicalEdges,
    pub margin: LogicalEdges,
    pub border: LogicalEdges,
    pub inset: LogicalEdges,
    // CSS Grid
    pub grid_template_columns: Vec<taffy::style::GridTemplateComponent<String>>,
    pub grid_template_rows: Vec<taffy::style::GridTemplateComponent<String>>,
    pub grid_auto_columns: Vec<taffy::style::TrackSizingFunction>,
    pub grid_auto_rows: Vec<taffy::style::TrackSizingFunction>,
    pub grid_auto_flow: taffy::style::GridAutoFlow,
    pub grid_column: Line<taffy::style::GridPlacement<String>>,
    pub grid_row: Line<taffy::style::GridPlacement<String>>,
}

impl Default for NodeRawStyle {
    fn default() -> Self {
        // Defaults normativos del perfil L1 de Elur (ADR-0107 / ADR-0118):
        //   flexDirection: column, flexShrink: 0, alignContent: flex-start,
        //   boxSizing: border-box.
        Self {
            display: RawDisplay::Flex,
            position: RawPosition::Relative,
            dir: RawDir::Inherit,
            box_sizing: BoxSizing::BorderBox,
            overflow: Point {
                x: Overflow::Visible,
                y: Overflow::Visible,
            },
            flex_direction: FlexDirection::Column,
            flex_wrap: FlexWrap::NoWrap,
            flex_grow: 0.0,
            flex_shrink: 0.0,
            flex_basis: Dimension::auto(),
            justify_content: None,
            align_items: None,
            align_self: None,
            align_content: None,
            justify_items: None,
            justify_self: None,
            aspect_ratio: None,
            gap: Size {
                width: LengthPercentage::length(0.0),
                height: LengthPercentage::length(0.0),
            },
            size: Size::auto(),
            min_size: Size {
                width: LengthPercentageAuto::auto(),
                height: LengthPercentageAuto::auto(),
            },
            max_size: Size {
                width: LengthPercentageAuto::auto(),
                height: LengthPercentageAuto::auto(),
            },
            padding: LogicalEdges::default(),
            margin: LogicalEdges::default(),
            border: LogicalEdges::default(),
            inset: LogicalEdges::default(),
            grid_template_columns: Vec::new(),
            grid_template_rows: Vec::new(),
            grid_auto_columns: Vec::new(),
            grid_auto_rows: Vec::new(),
            grid_auto_flow: taffy::style::GridAutoFlow::Row,
            grid_column: Line {
                start: taffy::style::GridPlacement::Auto,
                end: taffy::style::GridPlacement::Auto,
            },
            grid_row: Line {
                start: taffy::style::GridPlacement::Auto,
                end: taffy::style::GridPlacement::Auto,
            },
        }
    }
}

fn parse_pct(s: &str) -> Option<f32> {
    if s.len() < 2 || !s.ends_with('%') {
        return None;
    }
    s[..s.len() - 1].trim().parse::<f32>().ok()
}

fn parse_align_items(s: &str) -> Option<AlignItems> {
    match s {
        "start" => Some(AlignItems::START),
        "end" => Some(AlignItems::END),
        "flex-start" => Some(AlignItems::FLEX_START),
        "flex-end" => Some(AlignItems::FLEX_END),
        "center" => Some(AlignItems::CENTER),
        "stretch" => Some(AlignItems::STRETCH),
        "baseline" => Some(AlignItems::BASELINE),
        _ => None,
    }
}

fn parse_align_content(s: &str) -> Option<AlignContent> {
    match s {
        "start" => Some(AlignContent::START),
        "end" => Some(AlignContent::END),
        "flex-start" => Some(AlignContent::FLEX_START),
        "flex-end" => Some(AlignContent::FLEX_END),
        "center" => Some(AlignContent::CENTER),
        "stretch" => Some(AlignContent::STRETCH),
        "space-between" => Some(AlignContent::SPACE_BETWEEN),
        "space-around" => Some(AlignContent::SPACE_AROUND),
        "space-evenly" => Some(AlignContent::SPACE_EVENLY),
        _ => None,
    }
}

fn parse_justify_content(s: &str) -> Option<JustifyContent> {
    match s {
        "start" => Some(JustifyContent::START),
        "end" => Some(JustifyContent::END),
        "flex-start" => Some(JustifyContent::FLEX_START),
        "flex-end" => Some(JustifyContent::FLEX_END),
        "center" => Some(JustifyContent::CENTER),
        "stretch" => Some(JustifyContent::STRETCH),
        "space-between" => Some(JustifyContent::SPACE_BETWEEN),
        "space-around" => Some(JustifyContent::SPACE_AROUND),
        "space-evenly" => Some(JustifyContent::SPACE_EVENLY),
        _ => None,
    }
}

impl NodeRawStyle {
    pub fn apply(&mut self, key: &str, num: f64, s: &str, is_num: bool) -> bool {
        if !is_num && s.is_empty() {
            return false;
        }
        let v = num as f32;
        match key {
            "flexDirection" => {
                self.flex_direction = match s {
                    "column" => FlexDirection::Column,
                    "row" => FlexDirection::Row,
                    "column-reverse" => FlexDirection::ColumnReverse,
                    "row-reverse" => FlexDirection::RowReverse,
                    _ => return false,
                };
            }
            "justifyContent" => {
                self.justify_content = Some(match parse_justify_content(s) {
                    Some(j) => j,
                    None => return false,
                });
            }
            "alignItems" => {
                self.align_items = Some(match parse_align_items(s) {
                    Some(a) => a,
                    None => return false,
                });
            }
            "alignSelf" => {
                if s == "auto" {
                    self.align_self = None;
                } else {
                    self.align_self = Some(match parse_align_items(s) {
                        Some(a) => a,
                        None => return false,
                    });
                }
            }
            "justifyItems" => {
                self.justify_items = Some(match parse_align_items(s) {
                    Some(a) => a,
                    None => return false,
                });
            }
            "justifySelf" => {
                if s == "auto" {
                    self.justify_self = None;
                } else {
                    self.justify_self = Some(match parse_align_items(s) {
                        Some(a) => a,
                        None => return false,
                    });
                }
            }
            "alignContent" => {
                self.align_content = Some(match parse_align_content(s) {
                    Some(a) => a,
                    None => return false,
                });
            }
            "aspectRatio" => {
                if !is_num {
                    return false;
                }
                self.aspect_ratio = if v > 0.0 && v.is_finite() { Some(v) } else { None };
            }
            "gap" => {
                let lp = if is_num {
                    LengthPercentage::length(v)
                } else if let Some(p) = parse_pct(s) {
                    LengthPercentage::percent(p / 100.0)
                } else {
                    return false;
                };
                self.gap = Size { width: lp, height: lp };
            }
            "rowGap" => {
                let lp = if is_num {
                    LengthPercentage::length(v)
                } else if let Some(p) = parse_pct(s) {
                    LengthPercentage::percent(p / 100.0)
                } else {
                    return false;
                };
                self.gap.height = lp;
            }
            "columnGap" => {
                let lp = if is_num {
                    LengthPercentage::length(v)
                } else if let Some(p) = parse_pct(s) {
                    LengthPercentage::percent(p / 100.0)
                } else {
                    return false;
                };
                self.gap.width = lp;
            }
            "width" => {
                if is_num {
                    self.size.width = Dimension::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.size.width = Dimension::percent(p / 100.0);
                } else if s == "auto" {
                    self.size.width = Dimension::auto();
                } else {
                    return false;
                }
            }
            "height" => {
                if is_num {
                    self.size.height = Dimension::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.size.height = Dimension::percent(p / 100.0);
                } else if s == "auto" {
                    self.size.height = Dimension::auto();
                } else {
                    return false;
                }
            }
            "minWidth" => {
                if is_num {
                    self.min_size.width = LengthPercentageAuto::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.min_size.width = LengthPercentageAuto::percent(p / 100.0);
                } else if s == "auto" {
                    self.min_size.width = LengthPercentageAuto::auto();
                } else {
                    return false;
                }
            }
            "maxWidth" => {
                if is_num {
                    self.max_size.width = LengthPercentageAuto::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.max_size.width = LengthPercentageAuto::percent(p / 100.0);
                } else if s == "auto" || s == "none" {
                    self.max_size.width = LengthPercentageAuto::auto();
                } else {
                    return false;
                }
            }
            "minHeight" => {
                if is_num {
                    self.min_size.height = LengthPercentageAuto::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.min_size.height = LengthPercentageAuto::percent(p / 100.0);
                } else if s == "auto" {
                    self.min_size.height = LengthPercentageAuto::auto();
                } else {
                    return false;
                }
            }
            "maxHeight" => {
                if is_num {
                    self.max_size.height = LengthPercentageAuto::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.max_size.height = LengthPercentageAuto::percent(p / 100.0);
                } else if s == "auto" || s == "none" {
                    self.max_size.height = LengthPercentageAuto::auto();
                } else {
                    return false;
                }
            }
            "flex" => {
                if !is_num {
                    return false;
                }
                if v > 0.0 {
                    self.flex_grow = v;
                    self.flex_shrink = 1.0;
                    self.flex_basis = Dimension::length(0.0);
                } else if v == 0.0 {
                    self.flex_grow = 0.0;
                    self.flex_shrink = 0.0;
                    self.flex_basis = Dimension::auto();
                } else {
                    self.flex_grow = 0.0;
                    self.flex_shrink = -v;
                    self.flex_basis = Dimension::auto();
                }
            }
            "flexGrow" => {
                if !is_num {
                    return false;
                }
                self.flex_grow = v;
            }
            "flexShrink" => {
                if !is_num {
                    return false;
                }
                self.flex_shrink = v;
            }
            "flexBasis" => {
                if is_num {
                    self.flex_basis = Dimension::length(v);
                } else if let Some(p) = parse_pct(s) {
                    self.flex_basis = Dimension::percent(p / 100.0);
                } else if s == "auto" {
                    self.flex_basis = Dimension::auto();
                } else {
                    return false;
                }
            }
            "flexWrap" => {
                self.flex_wrap = match s {
                    "wrap" => FlexWrap::Wrap,
                    "wrap-reverse" => FlexWrap::WrapReverse,
                    _ => FlexWrap::NoWrap,
                };
            }
            "position" => {
                self.position = match s {
                    "absolute" => RawPosition::Absolute,
                    "static" => RawPosition::Static,
                    _ => RawPosition::Relative,
                };
            }
            "top" | "bottom" | "left" | "right" | "start" | "end" | "insetInlineStart"
            | "insetInlineEnd" | "insetBlockStart" | "insetBlockEnd" | "inset" => {
                let suffix = match key {
                    "insetInlineStart" => "InlineStart",
                    "insetInlineEnd" => "InlineEnd",
                    "insetBlockStart" => "BlockStart",
                    "insetBlockEnd" => "BlockEnd",
                    "inset" => "",
                    other => other,
                };
                let ev = if is_num {
                    EdgeVal::Length(v)
                } else if let Some(p) = parse_pct(s) {
                    EdgeVal::Percent(p)
                } else if s == "auto" {
                    EdgeVal::Auto
                } else {
                    return false;
                };
                self.inset.set_suffix(suffix, ev);
            }
            "display" => {
                self.display = match s {
                    "none" => RawDisplay::None,
                    "contents" => RawDisplay::Contents,
                    "grid" => RawDisplay::Grid,
                    "block" => RawDisplay::Block,
                    _ => RawDisplay::Flex,
                };
            }
            "boxSizing" => {
                self.box_sizing = if s == "content-box" {
                    BoxSizing::ContentBox
                } else {
                    BoxSizing::BorderBox
                };
            }
            "overflow" => {
                let ov = match s {
                    "visible" => Overflow::Visible,
                    "hidden" => Overflow::Hidden,
                    "clip" => Overflow::Clip,
                    "scroll" | "auto" => Overflow::Scroll,
                    _ => return false,
                };
                self.overflow = Point { x: ov, y: ov };
            }
            "overflowX" => {
                self.overflow.x = match s {
                    "visible" => Overflow::Visible,
                    "hidden" => Overflow::Hidden,
                    "clip" => Overflow::Clip,
                    "scroll" | "auto" => Overflow::Scroll,
                    _ => return false,
                };
            }
            "overflowY" => {
                self.overflow.y = match s {
                    "visible" => Overflow::Visible,
                    "hidden" => Overflow::Hidden,
                    "clip" => Overflow::Clip,
                    "scroll" | "auto" => Overflow::Scroll,
                    _ => return false,
                };
            }
            "direction" => {
                self.dir = match s {
                    "rtl" => RawDir::Rtl,
                    "ltr" => RawDir::Ltr,
                    _ => RawDir::Inherit,
                };
            }
            // CSS Grid Level 1/2
            "gridTemplateColumns" => {
                if let Some(tracks) = parse_grid_template_tracks(s) {
                    self.grid_template_columns = tracks;
                } else {
                    return false;
                }
            }
            "gridTemplateRows" => {
                if let Some(tracks) = parse_grid_template_tracks(s) {
                    self.grid_template_rows = tracks;
                } else {
                    return false;
                }
            }
            "gridAutoColumns" => {
                if let Some(tracks) = parse_grid_auto_tracks(s) {
                    self.grid_auto_columns = tracks;
                } else {
                    return false;
                }
            }
            "gridAutoRows" => {
                if let Some(tracks) = parse_grid_auto_tracks(s) {
                    self.grid_auto_rows = tracks;
                } else {
                    return false;
                }
            }
            "gridAutoFlow" => {
                if let Some(flow) = parse_grid_auto_flow(s) {
                    self.grid_auto_flow = flow;
                } else {
                    return false;
                }
            }
            "gridColumn" => {
                let raw = if is_num {
                    format!("{}", num as i16)
                } else {
                    s.to_string()
                };
                if let Some(gl) = parse_grid_line(&raw) {
                    self.grid_column = gl;
                } else {
                    return false;
                }
            }
            "gridRow" => {
                let raw = if is_num {
                    format!("{}", num as i16)
                } else {
                    s.to_string()
                };
                if let Some(gl) = parse_grid_line(&raw) {
                    self.grid_row = gl;
                } else {
                    return false;
                }
            }
            "gridColumnStart" => {
                let raw = if is_num { format!("{}", num as i16) } else { s.to_string() };
                if let Some(p) = parse_grid_placement(&raw) {
                    self.grid_column.start = p;
                } else {
                    return false;
                }
            }
            "gridColumnEnd" => {
                let raw = if is_num { format!("{}", num as i16) } else { s.to_string() };
                if let Some(p) = parse_grid_placement(&raw) {
                    self.grid_column.end = p;
                } else {
                    return false;
                }
            }
            "gridRowStart" => {
                let raw = if is_num { format!("{}", num as i16) } else { s.to_string() };
                if let Some(p) = parse_grid_placement(&raw) {
                    self.grid_row.start = p;
                } else {
                    return false;
                }
            }
            "gridRowEnd" => {
                let raw = if is_num { format!("{}", num as i16) } else { s.to_string() };
                if let Some(p) = parse_grid_placement(&raw) {
                    self.grid_row.end = p;
                } else {
                    return false;
                }
            }
            _ => {
                if let Some(suffix) = key.strip_prefix("padding") {
                    let ev = if is_num {
                        EdgeVal::Length(v)
                    } else if let Some(p) = parse_pct(s) {
                        EdgeVal::Percent(p)
                    } else {
                        return false;
                    };
                    self.padding.set_suffix(suffix, ev);
                } else if let Some(suffix) = key.strip_prefix("margin") {
                    let ev = if is_num {
                        EdgeVal::Length(v)
                    } else if let Some(p) = parse_pct(s) {
                        EdgeVal::Percent(p)
                    } else if s == "auto" {
                        EdgeVal::Auto
                    } else {
                        return false;
                    };
                    self.margin.set_suffix(suffix, ev);
                } else if key == "borderWidth"
                    || (key.starts_with("border") && key.len() > 11 && key.ends_with("Width"))
                {
                    if !is_num {
                        return false;
                    }
                    let suffix = &key[6..key.len() - 5];
                    self.border.set_suffix(suffix, EdgeVal::Length(v));
                } else {
                    return false;
                }
            }
        }
        true
    }

    pub fn reset(&mut self, key: &str) -> bool {
        let def = NodeRawStyle::default();
        match key {
            "flexDirection" => self.flex_direction = def.flex_direction,
            "justifyContent" => self.justify_content = def.justify_content,
            "alignItems" => self.align_items = def.align_items,
            "alignSelf" => self.align_self = def.align_self,
            "justifyItems" => self.justify_items = def.justify_items,
            "justifySelf" => self.justify_self = def.justify_self,
            "alignContent" => self.align_content = def.align_content,
            "aspectRatio" => self.aspect_ratio = None,
            "gap" => self.gap = def.gap,
            "rowGap" => self.gap.height = LengthPercentage::length(0.0),
            "columnGap" => self.gap.width = LengthPercentage::length(0.0),
            "width" => self.size.width = Dimension::auto(),
            "height" => self.size.height = Dimension::auto(),
            "minWidth" => self.min_size.width = LengthPercentageAuto::auto(),
            "maxWidth" => self.max_size.width = LengthPercentageAuto::auto(),
            "minHeight" => self.min_size.height = LengthPercentageAuto::auto(),
            "maxHeight" => self.max_size.height = LengthPercentageAuto::auto(),
            "flex" => {
                self.flex_grow = 0.0;
                self.flex_shrink = 0.0;
                self.flex_basis = Dimension::auto();
            }
            "flexGrow" => self.flex_grow = 0.0,
            "flexShrink" => self.flex_shrink = 0.0,
            "flexBasis" => self.flex_basis = Dimension::auto(),
            "flexWrap" => self.flex_wrap = FlexWrap::NoWrap,
            "position" => self.position = RawPosition::Relative,
            "display" => self.display = RawDisplay::Flex,
            "boxSizing" => self.box_sizing = BoxSizing::BorderBox,
            "overflow" => {
                self.overflow = Point {
                    x: Overflow::Visible,
                    y: Overflow::Visible,
                };
            }
            "overflowX" => self.overflow.x = Overflow::Visible,
            "overflowY" => self.overflow.y = Overflow::Visible,
            "direction" => self.dir = RawDir::Inherit,
            "gridTemplateColumns" => self.grid_template_columns.clear(),
            "gridTemplateRows" => self.grid_template_rows.clear(),
            "gridAutoColumns" => self.grid_auto_columns.clear(),
            "gridAutoRows" => self.grid_auto_rows.clear(),
            "gridAutoFlow" => self.grid_auto_flow = def.grid_auto_flow,
            "gridColumn" => self.grid_column = def.grid_column,
            "gridRow" => self.grid_row = def.grid_row,
            "gridColumnStart" => self.grid_column.start = taffy::style::GridPlacement::Auto,
            "gridColumnEnd" => self.grid_column.end = taffy::style::GridPlacement::Auto,
            "gridRowStart" => self.grid_row.start = taffy::style::GridPlacement::Auto,
            "gridRowEnd" => self.grid_row.end = taffy::style::GridPlacement::Auto,
            "top" | "bottom" | "left" | "right" | "start" | "end" | "insetInlineStart"
            | "insetInlineEnd" | "insetBlockStart" | "insetBlockEnd" | "inset" => {
                let suffix = match key {
                    "insetInlineStart" => "InlineStart",
                    "insetInlineEnd" => "InlineEnd",
                    "insetBlockStart" => "BlockStart",
                    "insetBlockEnd" => "BlockEnd",
                    "inset" => "",
                    other => other,
                };
                self.inset.reset_suffix(suffix);
            }
            _ => {
                if let Some(suffix) = key.strip_prefix("padding") {
                    self.padding.reset_suffix(suffix);
                } else if let Some(suffix) = key.strip_prefix("margin") {
                    self.margin.reset_suffix(suffix);
                } else if key == "borderWidth"
                    || (key.starts_with("border") && key.len() > 11 && key.ends_with("Width"))
                {
                    let suffix = &key[6..key.len() - 5];
                    self.border.reset_suffix(suffix);
                } else {
                    return false;
                }
            }
        }
        true
    }

    /// Materializa un `taffy::Style` resuelto para la dirección efectiva (`rtl`).
    pub fn to_taffy_style(&self, effective_rtl: bool) -> Style<String> {
        let display = match self.display {
            RawDisplay::Flex => Display::Flex,
            RawDisplay::Grid => Display::Grid,
            RawDisplay::Block => Display::Block,
            RawDisplay::None | RawDisplay::Contents => Display::None,
        };
        let (position, inset) = match self.position {
            RawPosition::Static => (Position::Relative, Rect::auto()),
            RawPosition::Relative => (Position::Relative, self.inset.resolve_inset(effective_rtl)),
            RawPosition::Absolute => (Position::Absolute, self.inset.resolve_inset(effective_rtl)),
        };
        // Perfil L1 (ADR-0118): cuando `aspectRatio` acompaña una altura
        // explícita y ancho `auto` sin `alignSelf`, derivar el ancho acotado
        // por `minWidth`/`maxWidth` conservando la altura explícita (paridad
        // 31/31 con el corpus L1).
        let mut resolved_size = self.size;
        let mut resolved_ar = self.aspect_ratio;
        if let Some(ar) = self.aspect_ratio {
            if self.align_self.is_none() && self.size.width.is_auto() {
                if let Some(h) = self.size.height.into_option() {
                    let mut w = h * ar;
                    if let taffy::style::ExpandedLengthPercentageAuto::Length(min_w) = self.min_size.width.expand() {
                        if w < min_w {
                            w = min_w;
                        }
                    }
                    if let taffy::style::ExpandedLengthPercentageAuto::Length(max_w) = self.max_size.width.expand() {
                        if w > max_w {
                            w = max_w;
                        }
                    }
                    resolved_size.width = Dimension::length(w);
                    resolved_ar = None;
                }
            }
        }

        Style {
            display,
            box_sizing: self.box_sizing,
            overflow: self.overflow,
            direction: if effective_rtl { Direction::Rtl } else { Direction::Ltr },
            position,
            inset,
            size: resolved_size,
            min_size: self.min_size,
            max_size: self.max_size,
            aspect_ratio: resolved_ar,
            margin: self.margin.resolve_lpa(effective_rtl),
            padding: self.padding.resolve_lp(effective_rtl),
            border: self.border.resolve_lp(effective_rtl),
            align_items: self.align_items,
            align_self: self.align_self,
            justify_items: self.justify_items,
            justify_self: self.justify_self,
            align_content: match self.display {
                RawDisplay::Flex => self.align_content.or(Some(AlignContent::FLEX_START)),
                _ => self.align_content,
            },
            justify_content: self.justify_content,
            gap: self.gap,
            flex_direction: self.flex_direction,
            flex_wrap: self.flex_wrap,
            flex_basis: self.flex_basis,
            flex_grow: self.flex_grow,
            flex_shrink: self.flex_shrink,
            grid_template_columns: self.grid_template_columns.clone(),
            grid_template_rows: self.grid_template_rows.clone(),
            grid_auto_columns: self.grid_auto_columns.clone(),
            grid_auto_rows: self.grid_auto_rows.clone(),
            grid_auto_flow: self.grid_auto_flow,
            grid_column: self.grid_column.clone(),
            grid_row: self.grid_row.clone(),
            ..Default::default()
        }
    }
}
