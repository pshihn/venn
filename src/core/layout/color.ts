import { BlendMode, ThemeName } from '../types';

/**
 * Perceptual OKLCH Color Engine, Curated Palettes, Pigment Mixing, and WCAG Auto-Contrast!
 *
 * Zero external dependencies — pure sRGB <-> linear RGB <-> OKLab <-> OKLCH math so:
 *  - Arbitrary N sets get balanced, equal-perceived-lightness colors.
 *  - Multi-set atomic zones can mix cleanly via perceptual pigment blending (Blue + Yellow => crisp Green!)
 *    instead of turning into muddy gray under alpha stacking.
 *  - Every label automatically selects a WCAG-compliant high-contrast text color.
 */

export interface RGB {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface OKLab {
  L: number;
  a: number;
  b: number;
}

export interface ThemePalette {
  name: ThemeName;
  colors: string[];
  background: string;
  surface: string;
  text: string;
  mutedText: string;
  stroke: string;
  fillOpacity: number;
  strokeWidth: number;
  fontFamily: string;
}

export const THEMES: Record<ThemeName, ThemePalette> = {
  default: {
    name: 'default',
    colors: ['#3b82f6', '#f97316', '#10b981', '#a855f7', '#ec4899', '#eab308', '#06b6d4', '#ef4444'],
    background: 'transparent',
    surface: '#ffffff',
    text: '#0f172a',
    mutedText: '#475569',
    stroke: '#ffffff',
    fillOpacity: 0.36,
    strokeWidth: 2,
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  editorial: {
    name: 'editorial',
    colors: ['#1d4ed8', '#d97706', '#047857', '#be185d', '#6d28d9', '#0e7490', '#b45309'],
    background: '#faf8f4',
    surface: '#ffffff',
    text: '#1c1917',
    mutedText: '#57534e',
    stroke: '#faf8f4',
    fillOpacity: 0.32,
    strokeWidth: 2,
    fontFamily: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  },
  vibrant: {
    name: 'vibrant',
    colors: ['#00d2ff', '#ff2e93', '#a3e635', '#ffb800', '#8b5cf6', '#ff5733', '#14b8a6'],
    background: 'transparent',
    surface: '#0f172a',
    text: '#0f172a',
    mutedText: '#475569',
    stroke: '#ffffff',
    fillOpacity: 0.42,
    strokeWidth: 2.2,
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  pastel: {
    name: 'pastel',
    colors: ['#93c5fd', '#fdba74', '#86efac', '#d8b4fe', '#f9a8d4', '#fde047', '#67e8f9'],
    background: '#ffffff',
    surface: '#f8fafc',
    text: '#1e293b',
    mutedText: '#64748b',
    stroke: '#ffffff',
    fillOpacity: 0.58,
    strokeWidth: 2.5,
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  blueprint: {
    name: 'blueprint',
    colors: ['#38bdf8', '#7dd3fc', '#bae6fd', '#60a5fa', '#93c5fd', '#22d3ee', '#a5f3fc'],
    background: '#0b2545',
    surface: '#13315c',
    text: '#e0f2fe',
    mutedText: '#93c5fd',
    stroke: '#e0f2fe',
    fillOpacity: 0.24,
    strokeWidth: 1.8,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  chalkboard: {
    name: 'chalkboard',
    colors: ['#fde047', '#f472b6', '#67e8f9', '#86efac', '#fdba74', '#c4b5fd', '#fca5a5'],
    background: '#1e2923',
    surface: '#24322b',
    text: '#f8fafc',
    mutedText: '#cbd5e1',
    stroke: '#f8fafc',
    fillOpacity: 0.28,
    strokeWidth: 2,
    fontFamily: '"Comic Sans MS", "Chalkboard SE", "Marker Felt", cursive, sans-serif',
  },
  academic: {
    name: 'academic',
    colors: ['#334155', '#64748b', '#94a3b8', '#1e293b', '#475569', '#0f172a', '#cbd5e1'],
    background: '#ffffff',
    surface: '#ffffff',
    text: '#0f172a',
    mutedText: '#475569',
    stroke: '#0f172a',
    fillOpacity: 0.16,
    strokeWidth: 1.6,
    fontFamily: '"Times New Roman", Times, Georgia, serif',
  },
  'okabe-ito': {
    // Gold-standard colorblind-safe palette (Okabe & Ito, 2008)
    name: 'okabe-ito',
    colors: ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9', '#D55E00', '#F0E442'],
    background: 'transparent',
    surface: '#ffffff',
    text: '#111827',
    mutedText: '#4b5563',
    stroke: '#ffffff',
    fillOpacity: 0.42,
    strokeWidth: 2,
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  tol: {
    // Paul Tol's colorblind-safe bright/vibrant scheme
    name: 'tol',
    colors: ['#4477AA', '#EE6677', '#228833', '#CCBB44', '#66CCEE', '#AA3377', '#BBBBBB'],
    background: 'transparent',
    surface: '#ffffff',
    text: '#111827',
    mutedText: '#4b5563',
    stroke: '#ffffff',
    fillOpacity: 0.42,
    strokeWidth: 2,
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  viridis: {
    name: 'viridis',
    colors: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725', '#31688e', '#90d743'],
    background: 'transparent',
    surface: '#ffffff',
    text: '#111827',
    mutedText: '#4b5563',
    stroke: '#ffffff',
    fillOpacity: 0.42,
    strokeWidth: 2,
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
};

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const v = clamp01(c);
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(clamp01(s) * 255);
}

export function parseColor(input: string): RGB {
  const s = input.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const rgbMatch = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
  if (rgbMatch) {
    return {
      r: Math.round(Number(rgbMatch[1])),
      g: Math.round(Number(rgbMatch[2])),
      b: Math.round(Number(rgbMatch[3])),
    };
  }
  return { r: 59, g: 130, b: 246 };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function rgbToOklab(rgb: RGB): OKLab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function oklabToRgb(lab: OKLab): RGB {
  const l = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l3 = l * l * l;
  const m3 = m * m * m;
  const s3 = s * s * s;

  return {
    r: linearToSrgb(+4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
    g: linearToSrgb(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
    b: linearToSrgb(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3),
  };
}

/**
 * Generates an evenly spaced perceptual OKLCH palette for arbitrary N sets!
 */
export function generateOklchColor(index: number, total: number, dark = false): string {
  const goldenHueStep = 137.508;
  const hueDeg =
    total <= 8
      ? (250 + (360 * index) / Math.max(1, total)) % 360
      : (250 + index * goldenHueStep) % 360;
  const hueRad = (hueDeg * Math.PI) / 180;
  const L = dark ? 0.72 : 0.64;
  const C = dark ? 0.16 : 0.17;
  return rgbToHex(
    oklabToRgb({
      L,
      a: C * Math.cos(hueRad),
      b: C * Math.sin(hueRad),
    }),
  );
}

export function getSetColor(
  index: number,
  total: number,
  themeName: ThemeName,
  customPalette?: readonly string[],
  dark = false,
): string {
  if (customPalette && customPalette.length > 0) {
    return customPalette[index % customPalette.length];
  }
  const theme = THEMES[themeName] ?? THEMES.default;
  if (index < theme.colors.length) {
    return theme.colors[index];
  }
  return generateOklchColor(index, total, dark);
}

/**
 * Computes the visual color of an atomic intersection face from its constituent set colors
 * according to the active blend strategy:
 *  - 'pigment': Subtractive-inspired perceptual OKLab mixing (preserves vivid saturation,
 *               e.g. Blue + Yellow => Green instead of muddy gray!)
 *  - 'multiply': Subtractive linear multiply blend over surface
 *  - 'screen': Additive glow blend (great on dark / chalkboard themes!)
 *  - 'alpha': Exact Porter-Duff alpha compositing over background
 */
export function mixZoneColor(
  setColors: readonly string[],
  blend: BlendMode,
  surfaceHex: string,
  fillOpacity: number,
  dark = false,
): string {
  if (setColors.length === 0) return surfaceHex;
  const rgbs = setColors.map(parseColor);
  const bg = parseColor(surfaceHex);

  if (blend === 'pigment') {
    // Subtractive-geometric + OKLab chroma preservation (inspired by Kubelka-Munk / Mixbox)
    if (rgbs.length === 1) {
      const lab = rgbToOklab(rgbs[0]);
      const bgLab = rgbToOklab(bg);
      const t = Math.min(0.85, fillOpacity + 0.15);
      return rgbToHex(
        oklabToRgb({
          L: bgLab.L * (1 - t) + lab.L * t,
          a: bgLab.a * (1 - t) + lab.a * t,
          b: bgLab.b * (1 - t) + lab.b * t,
        }),
      );
    }

    // Mix in perceptual OKLab + subtle subtractive darkening/lightening for depth
    let L = 0;
    let a = 0;
    let b = 0;
    let sumChroma = 0;
    for (const rgb of rgbs) {
      const lab = rgbToOklab(rgb);
      L += lab.L;
      a += lab.a;
      b += lab.b;
      sumChroma += Math.hypot(lab.a, lab.b);
    }
    const n = rgbs.length;
    L /= n;
    a /= n;
    b /= n;

    // Preserve chromatic vibrancy when mixing opposing pigments (prevents gray collapse)
    const curChroma = Math.hypot(a, b);
    const targetChroma = (sumChroma / n) * 0.88;
    if (curChroma > 1e-4 && targetChroma > curChroma) {
      const boost = Math.min(1.45, targetChroma / curChroma);
      a *= boost;
      b *= boost;
    }

    // Slight depth shift per overlap order
    const depthDelta = (n - 1) * (dark ? 0.045 : -0.055);
    L = clamp01(L + depthDelta);
    return rgbToHex(oklabToRgb({ L, a, b }));
  }

  if (blend === 'multiply') {
    let r = srgbToLinear(bg.r);
    let g = srgbToLinear(bg.g);
    let b = srgbToLinear(bg.b);
    for (const c of rgbs) {
      const cr = 1 - fillOpacity + fillOpacity * srgbToLinear(c.r);
      const cg = 1 - fillOpacity + fillOpacity * srgbToLinear(c.g);
      const cb = 1 - fillOpacity + fillOpacity * srgbToLinear(c.b);
      r *= cr;
      g *= cg;
      b *= cb;
    }
    return rgbToHex({ r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b) });
  }

  if (blend === 'screen') {
    let r = srgbToLinear(bg.r);
    let g = srgbToLinear(bg.g);
    let b = srgbToLinear(bg.b);
    for (const c of rgbs) {
      const cr = fillOpacity * srgbToLinear(c.r);
      const cg = fillOpacity * srgbToLinear(c.g);
      const cb = fillOpacity * srgbToLinear(c.b);
      r = 1 - (1 - r) * (1 - cr);
      g = 1 - (1 - g) * (1 - cg);
      b = 1 - (1 - b) * (1 - cb);
    }
    return rgbToHex({ r: linearToSrgb(r), g: linearToSrgb(g), b: linearToSrgb(b) });
  }

  // Default Porter-Duff alpha stacking over surface
  let r = bg.r;
  let g = bg.g;
  let b = bg.b;
  for (const c of rgbs) {
    r = c.r * fillOpacity + r * (1 - fillOpacity);
    g = c.g * fillOpacity + g * (1 - fillOpacity);
    b = c.b * fillOpacity + b * (1 - fillOpacity);
  }
  return rgbToHex({ r, g, b });
}

/**
 * Interpolates along a multi-stop perceptual OKLab color ramp for bivariate choropleth mode!
 */
export function sampleColorRamp(t: number, ramp: readonly string[]): string {
  const stops = ramp.length >= 2 ? ramp : ['#dbeafe', '#3b82f6', '#1e3a8a'];
  const clamped = clamp01(t);
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const localT = scaled - idx;
  const c0 = rgbToOklab(parseColor(stops[idx]));
  const c1 = rgbToOklab(parseColor(stops[idx + 1]));
  return rgbToHex(
    oklabToRgb({
      L: c0.L + (c1.L - c0.L) * localT,
      a: c0.a + (c1.a - c0.a) * localT,
      b: c0.b + (c1.b - c0.b) * localT,
    }),
  );
}

/**
 * Computes WCAG 2.2 relative luminance and selects the highest-contrast text color automatically.
 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseColor(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function autoContrastText(bgHex: string, darkText = '#0f172a', lightText = '#f8fafc'): string {
  const lum = relativeLuminance(bgHex);
  const darkLum = relativeLuminance(darkText);
  const lightLum = relativeLuminance(lightText);
  const contrastDark = (Math.max(lum, darkLum) + 0.05) / (Math.min(lum, darkLum) + 0.05);
  const contrastLight = (Math.max(lum, lightLum) + 0.05) / (Math.min(lum, lightLum) + 0.05);
  return contrastLight > contrastDark ? lightText : darkText;
}

export function darkenHex(hex: string, amount = 0.14): string {
  const lab = rgbToOklab(parseColor(hex));
  return rgbToHex(oklabToRgb({ L: clamp01(lab.L - amount), a: lab.a, b: lab.b }));
}
