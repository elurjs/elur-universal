// packages/universal-ui/src/icons/pack.ts
// Clean geometric 24x24 vector icon pack (uniform 1.75px stroke, platform-agnostic).
// Renders via IR `canvas` (`svgPath` commands, ADR-0020) across Web, Android, iOS, Linux, Windows.

export const VECTOR_ICON_PATHS: Readonly<Record<string, readonly string[]>> = {
    // Navigation
    home: ["M3 10.5L12 3L21 10.5", "M5 9.5V20H19V9.5", "M9.5 20V14H14.5V20"],
    menu: ["M4 6H20", "M4 12H20", "M4 18H20"],
    "arrow-left": ["M19 12H5", "M12 19L5 12L12 5"],
    "arrow-right": ["M5 12H19", "M12 5L19 12L12 19"],
    "arrow-up": ["M12 19V5", "M5 12L12 5L19 12"],
    "arrow-down": ["M12 5V19", "M19 12L12 19L5 12"],
    "chevron-right": ["M9 6L15 12L9 18"],
    "chevron-left": ["M15 6L9 12L15 18"],
    "chevron-down": ["M6 9L12 15L18 9"],
    "chevron-up": ["M18 15L12 9L6 15"],
    x: ["M18 6L6 18", "M6 6L18 18"],
    "external-link": ["M14 4H20V10", "M10 14L20 4", "M18 13V19H5V6H11"],
    "more-horizontal": ["M5 12H5.01", "M12 12H12.01", "M19 12H19.01"],
    "more-vertical": ["M12 5H12.01", "M12 12H12.01", "M12 19H12.01"],

    // Actions
    plus: ["M12 5V19", "M5 12H19"],
    minus: ["M5 12H19"],
    check: ["M5 13L9.5 17.5L19 7"],
    edit: ["M4 20H8L19 9L15 5L4 16V20Z", "M13.5 6.5L17.5 10.5"],
    trash: ["M4 7H20", "M10 11V17", "M14 11V17", "M6 7L7 20H17L18 7", "M9 7V4H15V7"],
    copy: ["M9 9H19V19H9V9Z", "M5 15V5H15"],
    share: ["M4 12V20H20V12", "M12 3V15", "M8 7L12 3L16 7"],
    download: ["M4 17V20H20V17", "M12 4V15", "M7 10L12 15L17 10"],
    upload: ["M4 17V20H20V17", "M12 15V4", "M7 9L12 4L17 9"],
    refresh: ["M20 11A8 8 0 1 0 18.3 16.5", "M20 4V11H13"],
    send: ["M21 3L10 14", "M21 3L14 21L10 14L3 10L21 3Z"],
    search: ["M11 19A8 8 0 1 0 11 3A8 8 0 0 0 11 19Z", "M21 21L16.65 16.65"],
    filter: ["M3 5H21L14 13V19L10 21V13L3 5Z"],
    sliders: ["M4 6H20", "M4 12H20", "M4 18H20", "M8 4V8", "M16 10V14", "M10 16V20"],
    save: ["M5 4H17L20 7V20H5V4Z", "M8 4V9H15V4", "M8 20V13H16V20"],

    // Status & feedback
    info: ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M12 16V12", "M12 8H12.01"],
    "alert-circle": ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M12 8V12", "M12 16H12.01"],
    "alert-triangle": ["M12 3L22 20H2L12 3Z", "M12 10V14", "M12 17H12.01"],
    "check-circle": ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M8.5 12.5L11 15L15.5 9.5"],
    "x-circle": ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M15 9L9 15", "M9 9L15 15"],
    shield: ["M12 3L20 6V12C20 16.5 16.5 19.8 12 21C7.5 19.8 4 16.5 4 12V6L12 3Z"],
    "shield-check": ["M12 3L20 6V12C20 16.5 16.5 19.8 12 21C7.5 19.8 4 16.5 4 12V6L12 3Z", "M9 12L11 14L15 10"],
    lock: ["M5 11H19V20H5V11Z", "M8 11V7A4 4 0 0 1 16 7V11"],
    unlock: ["M5 11H19V20H5V11Z", "M8 11V7A4 4 0 0 1 15.5 5"],
    sparkles: ["M12 3L14 9L20 11L14 13L12 19L10 13L4 11L10 9L12 3Z", "M18 4V7", "M16.5 5.5H19.5"],
    bell: ["M18 8A6 6 0 0 0 6 8C6 15 3 17 3 17H21C21 17 18 15 18 8Z", "M10 20A2 2 0 0 0 14 20"],
    clock: ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M12 7V12L15.5 14"],
    star: ["M12 3L14.9 8.9L21.4 9.8L16.7 14.4L17.8 20.9L12 17.8L6.2 20.9L7.3 14.4L2.6 9.8L9.1 8.9L12 3Z"],
    heart: ["M12 20.5L4.5 13A5 5 0 0 1 11.6 5.9L12 6.3L12.4 5.9A5 5 0 0 1 19.5 13L12 20.5Z"],

    // Hardware & field ops
    camera: ["M3 8H7L9 5H15L17 8H21V19H3V8Z", "M12 16A3 3 0 1 0 12 10A3 3 0 0 0 12 16Z"],
    image: ["M4 5H20V19H4V5Z", "M4 16L9 11L13 15L16 12L20 16", "M9 9H9.01"],
    mic: ["M12 15A3 3 0 0 0 15 12V6A3 3 0 0 0 9 6V12A3 3 0 0 0 12 15Z", "M19 11A7 7 0 0 1 5 11", "M12 18V21"],
    "mic-off": ["M9 9V12A3 3 0 0 0 14.2 14", "M15 9V6A3 3 0 0 0 9.5 4.3", "M19 11A7 7 0 0 1 7.2 16", "M3 3L21 21"],
    "volume-2": ["M4 9H8L13 5V19L8 15H4V9Z", "M16.5 8.5A5 5 0 0 1 16.5 15.5", "M19 6A8.5 8.5 0 0 1 19 18"],
    "map-pin": ["M12 21C12 21 19 14.6 19 9.5A7 7 0 0 0 5 9.5C5 14.6 12 21 12 21Z", "M12 12A2.5 2.5 0 1 0 12 7A2.5 2.5 0 0 0 12 12Z"],
    navigation: ["M3 11L21 3L13 21L11 13L3 11Z"],
    compass: ["M12 21A9 9 0 1 0 12 3A9 9 0 0 0 12 21Z", "M15.5 8.5L13.5 13.5L8.5 15.5L10.5 10.5L15.5 8.5Z"],
    paperclip: ["M21 11.5L11.8 20.7A5 5 0 0 1 4.7 13.6L14 4.3A3.2 3.2 0 0 1 18.5 8.8L9.3 18A1.5 1.5 0 0 1 7.2 15.9L15.5 7.6"],
    file: ["M6 3H14L19 8V21H6V3Z", "M14 3V8H19"],
    "file-text": ["M6 3H14L19 8V21H6V3Z", "M14 3V8H19", "M9 13H16", "M9 17H14"],
    folder: ["M3 6H9L11 8H21V19H3V6Z"],
    wifi: ["M5 12.5A10 10 0 0 1 19 12.5", "M8.5 16A5 5 0 0 1 15.5 16", "M12 19.5H12.01"],
    "wifi-off": ["M3 3L21 21", "M5 12.5A10 10 0 0 1 10 9.8", "M14.5 9.8A10 10 0 0 1 19 12.5", "M12 19.5H12.01"],
    battery: ["M3 8H18V16H3V8Z", "M21 10.5V13.5"],
    "qr-code": ["M4 4H10V10H4V4Z", "M14 4H20V10H14V4Z", "M4 14H10V20H4V14Z", "M14 14H17V17H14V14Z", "M18 18H20V20H18V18Z"],
    phone: ["M6 3H10L12 8L9.5 9.5A11 11 0 0 0 14.5 14.5L16 12L21 14V18A2 2 0 0 1 19 20A15 15 0 0 1 4 5A2 2 0 0 1 6 3Z"],
    mail: ["M3 6H21V18H3V6Z", "M3 7L12 13L21 7"],

    // Domain & UI
    user: ["M12 11A4 4 0 1 0 12 3A4 4 0 0 0 12 11Z", "M4 20A8 8 0 0 1 20 20"],
    users: ["M9 11A3.5 3.5 0 1 0 9 4A3.5 3.5 0 0 0 9 11Z", "M3 20A6 6 0 0 1 15 20", "M16 5A3 3 0 0 1 16 11", "M17 14A5 5 0 0 1 21 20"],
    calendar: ["M4 6H20V20H4V6Z", "M4 10H20", "M8 3V6", "M16 3V6"],
    "credit-card": ["M3 6H21V18H3V6Z", "M3 10H21", "M7 15H11"],
    "dollar-sign": ["M12 3V21", "M16.5 7.5A4 3 0 0 0 8 7.5C8 11 16.5 11 16.5 15A4 3.2 0 0 1 7.5 15"],
    "trending-up": ["M3 17L9 11L13 15L21 7", "M15 7H21V13"],
    "trending-down": ["M3 7L9 13L13 9L21 17", "M15 17H21V11"],
    activity: ["M3 12H7L10 5L14 19L17 12H21"],
    layers: ["M12 3L21 8L12 13L3 8L12 3Z", "M3 12.5L12 17.5L21 12.5", "M3 16.5L12 21.5L21 16.5"],
    grid: ["M4 4H10V10H4V4Z", "M14 4H20V10H14V4Z", "M4 14H10V20H4V14Z", "M14 14H20V20H14V14Z"],
    list: ["M8 6H20", "M8 12H20", "M8 18H20", "M4 6H4.01", "M4 12H4.01", "M4 18H4.01"],
    settings: ["M12 15A3 3 0 1 0 12 9A3 3 0 0 0 12 15Z", "M12 3V5", "M12 19V21", "M4.9 4.9L6.3 6.3", "M17.7 17.7L19.1 19.1", "M3 12H5", "M19 12H21", "M4.9 19.1L6.3 17.7", "M17.7 6.3L19.1 4.9"],
    sun: ["M12 16A4 4 0 1 0 12 8A4 4 0 0 0 12 16Z", "M12 2V4", "M12 20V22", "M4.9 4.9L6.3 6.3", "M17.7 17.7L19.1 19.1", "M2 12H4", "M20 12H22", "M4.9 19.1L6.3 17.7", "M17.7 6.3L19.1 4.9"],
    moon: ["M20 14.5A8 8 0 1 1 9.5 4A6.5 6.5 0 0 0 20 14.5Z"],
    eye: ["M2 12S5.5 6 12 6S22 12 22 12S18.5 18 12 18S2 12 2 12Z", "M12 15A3 3 0 1 0 12 9A3 3 0 0 0 12 15Z"],
    "eye-off": ["M3 3L21 21", "M10.5 6.2A10 10 0 0 1 22 12C20.8 14.1 18.9 15.8 16.6 16.8", "M6.5 7.5C4.5 8.8 3 10.5 2 12C3.5 14.7 7.1 18 12 18C13.2 18 14.3 17.8 15.3 17.4"],
    wrench: ["M14.7 6.3A4.5 4.5 0 0 0 9.4 12.6L4 18L6 20L11.4 14.6A4.5 4.5 0 0 0 17.7 9.3L15 12L12 9L14.7 6.3Z"],
    zap: ["M13 2L4 14H12L11 22L20 10H12L13 2Z"],
    message: ["M4 5H20V16H8L4 20V5Z"],
    "shopping-cart": ["M3 4H6L8.5 15H18.5L21 7H7", "M9 20A1 1 0 1 0 9 18A1 1 0 0 0 9 20Z", "M18 20A1 1 0 1 0 18 18A1 1 0 0 0 18 20Z"],
    play: ["M6 4L20 12L6 20V4Z"],
    pause: ["M6 4H10V20H6V4Z", "M14 4H18V20H14V4Z"],
    stop: ["M6 6H18V18H6V6Z"],
    "thumbs-up": ["M7 11V20H4V11H7Z", "M7 11L11 4A2 2 0 0 1 14 6V10H19A2 2 0 0 1 21 12.3L19.8 18.3A2 2 0 0 1 17.8 20H7"],
    "thumbs-down": ["M7 13V4H4V13H7Z", "M7 13L11 20A2 2 0 0 0 14 18V14H19A2 2 0 0 0 21 11.7L19.8 5.7A2 2 0 0 0 17.8 4H7"],
};

export type VectorIconName = keyof typeof VECTOR_ICON_PATHS;

export function getVectorIconPaths(name: string): readonly string[] | null {
    return VECTOR_ICON_PATHS[name] ?? null;
}

export function listVectorIcons(): VectorIconName[] {
    return Object.keys(VECTOR_ICON_PATHS) as VectorIconName[];
}
