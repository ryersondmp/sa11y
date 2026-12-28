const maxCacheSize = 500;
const colorCache = new Map();

// Legacy comma syntax, which is how getComputedStyle returns sRGB colours.
const legacyRgbPattern =
  /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+(?:e[+-]?\d+)?)\s*)?\)$/i;
const hexPattern = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
// Alpha of a modern colour function, e.g. `/ 0.15)`, `/ 50%)` or `/ none)`.
const alphaPattern = /\s*\/\s*(?:(\d*\.?\d+(?:e[+-]?\d+)?)(%?)|none)\s*\)$/i;

/**
 * Single persistent canvas pixel, used to let the browser convert colours we do not parse.
 * It is always sRGB: contrast formulas expect sRGB values, so wide gamut colours (display-p3,
 * rec2020) have to be converted, not read back in their own colour space.
 */
let sharedContext = null;
function getSharedContext() {
  if (!sharedContext) {
    let canvas;
    if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(1, 1);
    } else {
      canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
    }
    sharedContext = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  }
  return sharedContext;
}

// Delete the oldest entry (the one added first) if cache size exceeds max.
function setCache(key, value) {
  if (colorCache.size >= maxCacheSize) {
    const firstKey = colorCache.keys().next().value;
    colorCache.delete(firstKey);
  }
  colorCache.set(key, value);
}

const clamp = (value, max) => Math.min(Math.max(value, 0), max);

function parseHex(color) {
  let hex = color.slice(1);
  if (hex.length < 6) hex = hex.replace(/./g, '$&$&');
  const channel = (start) => parseInt(hex.slice(start, start + 2), 16);
  return [channel(0), channel(2), channel(4), hex.length === 8 ? channel(6) / 255 : 1];
}

/**
 * Set the fill colour. A canvas silently ignores colours it cannot parse and keeps the previous
 * one, so try over two different colours: if neither is replaced, the colour was rejected.
 */
function setFillStyle(ctx, color) {
  return ['#000000', '#ffffff'].some((sentinel) => {
    ctx.fillStyle = sentinel;
    ctx.fillStyle = color;
    return ctx.fillStyle !== sentinel;
  });
}

function convertWithCanvas(color) {
  const ctx = getSharedContext();
  if (!ctx) return 'unsupported';

  // Paint the colour as opaque and attach its alpha afterwards. A canvas stores 8-bit
  // premultiplied values, so reading back a colour with low alpha loses most of its precision.
  const alphaMatch = color.match(alphaPattern);
  const opaqueColor = alphaMatch ? color.replace(alphaPattern, ')') : color;
  if (!setFillStyle(ctx, opaqueColor)) return 'unsupported';

  // Without clearing, a translucent colour would be painted on top of the previous colour.
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, pixelAlpha] = ctx.getImageData(0, 0, 1, 1).data;

  let alpha = pixelAlpha / 255;
  if (alphaMatch) {
    const value = parseFloat(alphaMatch[1] ?? 0);
    alpha = clamp(alphaMatch[2] ? value / 100 : value, 1);
  }
  return [r, g, b, alpha];
}

function parseColor(color) {
  if (hexPattern.test(color)) return parseHex(color);

  const rgb = color.match(legacyRgbPattern);
  if (rgb) {
    const [r, g, b] = rgb.slice(1, 4).map((value) => clamp(Math.round(parseFloat(value)), 255));
    return [r, g, b, rgb[4] === undefined ? 1 : clamp(parseFloat(rgb[4]), 1)];
  }

  return convertWithCanvas(color);
}

/**
 * Convert colour string to RGBA format.
 * @param {string} color The colour string to convert.
 * @param {number} opacity Opacity to multiply the colour's alpha by (0 to 1).
 * @returns {number[]|string} sRGB colour in [R,G,B,A] format, or 'unsupported' if the browser
 * cannot parse it. Do not modify the returned array: it is shared through the cache.
 */
export function convertToRGBA(color, opacity = 1) {
  if (typeof color !== 'string') return 'unsupported';

  let result = colorCache.get(color);
  if (result === undefined) {
    result = parseColor(color);
    setCache(color, result);
  }

  if (result === 'unsupported' || !(opacity < 1)) return result;
  return [result[0], result[1], result[2], result[3] * opacity];
}
