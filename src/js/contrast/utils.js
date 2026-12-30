import { APCAcontrast, alphaBlend, fontLookupAPCA, sRGBtoY } from './apca';
import { convertToRGBA } from './convertColors';
import * as Utils from '../utils/utils';

// Browsers paint pages on white by default.
const white = [255, 255, 255, 1];

// Alpha from which a layer hides what is behind it. Below 1 to allow for rounding errors.
const opaqueAlpha = 0.999;

// Upper limit of gradient stop combinations to check for one element.
const maxGradientPairs = 64;

export function memoize(fn, keyResolver) {
  const cache = new Map();
  const memoized = (...args) => {
    const key = keyResolver ? keyResolver(...args) : JSON.stringify(args);
    if (cache.has(key)) {
      return cache.get(key);
    }
    const result = fn.apply(this, args);
    cache.set(key, result);
    return result;
  };

  memoized.clear = () => {
    cache.clear();
  };

  return memoized;
}

/* Clears all memoized caches and the DOM background and opacity caches. */
export function resetContrastCaches() {
  clearBackgroundCache();
  opacityCache = new WeakMap();
  if (getLuminance.clear) getLuminance.clear();
  if (calculateContrast.clear) calculateContrast.clear();
  if (suggestColorWCAG.clear) suggestColorWCAG.clear();
  if (suggestColorAPCA.clear) suggestColorAPCA.clear();
  if (extractColorFromString.clear) extractColorFromString.clear();
}

/**
 * Normalizes a given font weight to a numeric value. Maps keywords to their numeric equivalents.
 * @param {string|number} weight - The font weight, either as a number or a keyword.
 * @returns {number} - The numeric font weight.
 */
export function normalizeFontWeight(weight) {
  const numericWeight = parseInt(weight, 10);
  if (!Number.isNaN(numericWeight)) {
    return numericWeight;
  }
  const weightMap = {
    lighter: 100,
    normal: 400,
    bold: 700,
    bolder: 900,
  };
  return weightMap[weight] || 400;
}

/**
 * Get the column of a font weight in the APCA lookup table, which covers 100 to 900.
 * @param {number} fontWeight - The numeric font weight (CSS allows 1 to 1000).
 * @returns {number} - Index from 0 to 8.
 */
export function getFontWeightIndex(fontWeight) {
  return Math.min(Math.max(Math.floor(fontWeight / 100) - 1, 0), 8);
}

// Initialize the WeakMaps outside the functions to persist the caches across calls.
let backgroundCache = new WeakMap();
let opacityCache = new WeakMap();

/**
 * Composite two translucent layers ("over" operator). Unlike alphaBlend, the
 * result keeps a combined alpha so further layers can still be stacked on top.
 * @param {Array} fg - Upper layer [r, g, b, a].
 * @param {Array} bg - Lower layer [r, g, b, a].
 * @returns {Array} - Combined [r, g, b, a].
 */
export function stackTranslucent(fg, bg) {
  const fa = Math.max(Math.min(fg[3], 1), 0);
  const ba = Math.max(Math.min(bg[3], 1), 0);
  const outA = fa + ba * (1 - fa);
  if (outA === 0) return [0, 0, 0, 0];
  const out = [0, 0, 0, outA];
  for (let i = 0; i < 3; i++) {
    out[i] = (fg[i] * fa + bg[i] * ba * (1 - fa)) / outA;
  }
  return out;
}

/**
 * Get the parent of a node in the flattened tree (crosses slot and shadow boundaries).
 * @param {Node} node - The node to start from.
 * @param {Boolean} shadowDetection - Whether to traverse shadow DOM.
 * @returns {Node|null} - The visual parent.
 */
function getVisualParent(node, shadowDetection) {
  if (!node) return null;
  if (shadowDetection) {
    if (node.assignedSlot) return node.assignedSlot;
    // `instanceof ShadowRoot` is false across frames, so type + host.
    if (node.nodeType === 11 && node.host) return node.host;
  }
  return node.parentElement || node.parentNode;
}

/**
 * Whether an element is rendered in the top layer (modal dialogs and open popovers), where the
 * opacity of its DOM ancestors does not apply.
 */
function isInTopLayer(node) {
  const matches = (selector) => {
    try {
      return node.matches(selector);
    } catch {
      return false; // Selector not supported by this browser.
    }
  };
  return (
    (node.tagName === 'DIALOG' && matches(':modal')) ||
    (node.hasAttribute('popover') && matches(':popover-open'))
  );
}

/**
 * Get an element's own opacity. Elements at 0 count as opaque: they are usually waiting to be
 * revealed on scroll, and their content should be checked as it will appear.
 */
function getLayerOpacity(node) {
  return parseFloat(Utils.getCachedStyle(node).opacity) || 1;
}

/**
 * Get the opacity an element is painted with: its own, multiplied by that of every ancestor.
 * @param {Element} $el - The element to check.
 * @param {Boolean} shadowDetection - Whether to follow slotted content through its <slot>.
 * Shadow roots always continue to their host, as its opacity and background still apply.
 * @returns {number} - Opacity above 0 and up to 1.
 */
export function getEffectiveOpacity($el, shadowDetection) {
  const path = [];
  let opacity = 1;
  let node = $el;
  while (node && (node.nodeType === 1 || node.nodeType === 11)) {
    if (node.nodeType === 11) {
      node = node.host;
      continue;
    }
    const cached = opacityCache.get(node);
    if (cached !== undefined) {
      opacity = cached;
      break;
    }
    path.push(node);
    if (isInTopLayer(node)) break;
    node = getVisualParent(node, shadowDetection);
  }

  // Multiply from the outermost element inwards, caching every element passed on the way up.
  for (let i = path.length - 1; i >= 0; i--) {
    opacity *= getLayerOpacity(path[i]);
    opacityCache.set(path[i], opacity);
  }
  return opacity;
}

/**
 * Replace `currentcolor`, which browsers may keep in a computed gradient, with the actual colour.
 */
const resolveCurrentColor = (bgImage, styles) =>
  bgImage.replace(/\bcurrentcolor\b/gi, () => styles.color);

/**
 * Retrieves the background colour of an element by traversing up the DOM tree,
 * accounting for slotted content, shadow DOM boundaries, and utilizing a WeakMap cache.
 * Does not account for opacity: use `resolveContrastColors` for the colours as painted.
 * @param {HTMLElement} $el - The DOM element from which to start searching for the background.
 * @param {Boolean} shadowDetection - Whether to follow slotted content through its <slot>.
 * Shadow roots always continue to their host, as its opacity and background still apply.
 * @returns {string|Array|Object} - The background color in RGBA format, or object if image.
 */
export function getBackground($el, shadowDetection) {
  // 1. Check if we've already calculated the background for this exact element
  if (backgroundCache.has($el)) {
    return backgroundCache.get($el);
  }

  /**
   * Describe an element's background image/gradient. `base` is the opaque colour
   * behind the image (the element's own background-color, or the first opaque
   * ancestor once translucent layers are composited) so translucent gradient
   * stops can be blended onto it. Omitted when the colour behind is unknown.
   */
  const imageBackground = (el, styles, bgImage) => {
    const own = convertToRGBA(styles.backgroundColor);
    let base;
    if (own !== 'unsupported') {
      if (own[3] === 1) {
        base = own;
      } else {
        const behind = resolveAbove(el, own[3] > 0 ? own : null);
        if (Array.isArray(behind)) base = behind;
      }
    }
    return { type: 'image', value: resolveCurrentColor(bgImage, styles), ...(base && { base }) };
  };

  /**
   * Walk up from `fromEl` (exclusive) until an opaque background colour or a
   * background image is found. `stacked` holds already composited translucent
   * layers below `fromEl` (or null).
   * @returns {Array|Object|string} Opaque [r, g, b, a], image descriptor or 'unsupported'.
   */
  const resolveAbove = (fromEl, stacked) => {
    let layers = stacked;
    let parentEl = getVisualParent(fromEl, shadowDetection);

    while (parentEl && (parentEl.nodeType === 1 || parentEl.nodeType === 11)) {
      if (parentEl.nodeType === 11 && parentEl.host) {
        parentEl = parentEl.host;
        continue;
      }

      const parentStyles = Utils.getCachedStyle(parentEl);

      // Ancestor has a background image or gradient: blend translucent layers onto each stop later.
      const parentBgImage = parentStyles.backgroundImage;
      if (parentBgImage && parentBgImage !== 'none') {
        const image = imageBackground(parentEl, parentStyles, parentBgImage);
        return layers ? { ...image, overlay: layers } : image;
      }

      const parentBg = convertToRGBA(parentStyles.backgroundColor);
      if (parentBg === 'unsupported') return 'unsupported';

      // Stop, opaque colour found.
      if (parentBg[3] === 1) {
        return layers ? alphaBlend(layers, parentBg) : parentBg;
      }

      // Another translucent layer: composite and keep searching.
      if (parentBg[3] > 0) {
        layers = layers ? stackTranslucent(layers, parentBg) : parentBg;
      }

      if (parentEl.tagName === 'HTML') break;

      // Move up the flattened DOM tree.
      parentEl = getVisualParent(parentEl, shadowDetection);
    }

    // Reached the HTML tag without an opaque background: default to white.
    return layers ? alphaBlend(layers, white) : white;
  };

  let targetEl = $el;
  let finalBackground = white; // Default fallback to white

  // Elements passed on the way up. Each one's background is the same as the element the walk
  // stops at (they are transparent, or it is the element itself), so all of them are cached
  // below. Later walks from siblings and descendants stop at the first cached ancestor instead
  // of climbing to the page background again.
  const path = [];

  // Allow Node.ELEMENT_NODE (1) and Node.DOCUMENT_FRAGMENT_NODE / ShadowRoot (11).
  while (targetEl && (targetEl.nodeType === 1 || targetEl.nodeType === 11)) {
    // If we land exactly on a ShadowRoot, skip computing styles and jump to its host.
    // `instanceof ShadowRoot` is false across frames, so type + host.
    if (targetEl.nodeType === 11 && targetEl.host) {
      targetEl = targetEl.host;
      continue;
    }

    // An ancestor was already resolved by an earlier walk.
    const cached = backgroundCache.get(targetEl);
    if (cached !== undefined) {
      finalBackground = cached;
      break;
    }
    path.push(targetEl);

    const styles = Utils.getCachedStyle(targetEl);

    // Element has background image.
    const bgImage = styles.backgroundImage;
    if (bgImage && bgImage !== 'none') {
      finalBackground = imageBackground(targetEl, styles, bgImage);
      break;
    }

    // Element has background colour.
    const bgColor = convertToRGBA(styles.backgroundColor);

    if (bgColor === 'unsupported') {
      finalBackground = bgColor;
      break;
    }

    if (bgColor[3] !== 0) {
      // Translucent background colour: composite onto what lies behind it.
      if (bgColor[3] < 1) {
        finalBackground = resolveAbove(targetEl, bgColor);
        break;
      }

      // Solid color immediately found if no alpha channel.
      finalBackground = bgColor;
      break;
    }

    // Default to white if we reach the HTML tag.
    if (targetEl.tagName === 'HTML') {
      finalBackground = white;
      break;
    }

    // Move up the flattened DOM tree instead of just parentNode.
    targetEl = getVisualParent(targetEl, shadowDetection);
  }

  // 2. Cache the result for the element and every element passed on the way up.
  for (let i = 0; i < path.length; i++) backgroundCache.set(path[i], finalBackground);
  return finalBackground;
}

// Garbage collection.
export function clearBackgroundCache() {
  backgroundCache = new WeakMap();
}

/**
 * Pair the text colour with every colour of a gradient background.
 * @param {number[]} color - Text colour in [R,G,B,A] format.
 * @param {Object} image - Image background returned by `getBackground`.
 * @returns {Array|null} - `{ color, background }` for each stop, or null if a colour is unknown.
 */
function getGradientPairs(color, image) {
  const stops = extractColorFromString(image.value);
  if (!stops) return null;

  const pairs = [];
  for (const stop of stops) {
    // A translucent stop shows what is behind it, so that has to be known.
    if (stop[3] < 1 && !image.base) return null;
    let background = stop[3] < 1 ? alphaBlend([...stop], image.base) : stop;
    if (image.overlay) background = alphaBlend([...image.overlay], background);
    pairs.push({ color, background });
  }
  return pairs;
}

/**
 * Composite text and background separately through every ancestor, applying the opacity of each.
 * Opacity fades an element as a group, so text and its background blend into whatever is behind
 * the faded element, not into each other.
 * @returns {Object} - See `resolveContrastColors`.
 */
function compositeWithOpacity($el, color, opacity, shadowDetection) {
  // One entry, or one per combination of gradient stops. Null once a colour is unknown.
  let layers = [{ color, background: [0, 0, 0, 0] }];
  let image = null;
  let inTopLayer = false;

  let node = $el;
  while (node && (node.nodeType === 1 || node.nodeType === 11)) {
    if (node.nodeType === 11) {
      node = node.host;
      continue;
    }
    const styles = Utils.getCachedStyle(node);

    // Backgrounds behind an opaque layer are not visible.
    if (layers?.some((layer) => layer.background[3] < opaqueAlpha)) {
      const paintBehind = (paints) => {
        layers = layers.flatMap((layer) =>
          paints.map((paint) => ({
            color: stackTranslucent(layer.color, paint),
            background: stackTranslucent(layer.background, paint),
          })),
        );
      };

      const bgImage = styles.backgroundImage;
      if (bgImage && bgImage !== 'none') {
        const value = resolveCurrentColor(bgImage, styles);
        // Prefer reporting a picture over a gradient, as it always needs manual review.
        if (!image || value.includes('url(')) image = { type: 'image', value };
        const stops = value.includes('url(') ? null : extractColorFromString(value);
        if (stops && stops.length * layers.length <= maxGradientPairs) paintBehind(stops);
        else layers = null;
      }

      const bgColor = convertToRGBA(styles.backgroundColor);
      if (bgColor === 'unsupported') return { color, background: bgColor, opacity };
      if (layers && bgColor[3] > 0) paintBehind([bgColor]);
    }

    const layerOpacity = inTopLayer ? 1 : getLayerOpacity(node);
    if (layers && layerOpacity < 1) {
      const fade = ([r, g, b, a]) => [r, g, b, a * layerOpacity];
      layers = layers.map((layer) => ({
        color: fade(layer.color),
        background: fade(layer.background),
      }));
    }

    inTopLayer ||= isInTopLayer(node);
    node = getVisualParent(node, shadowDetection);
  }

  const pairs = layers?.map((layer) => ({
    color: alphaBlend([...layer.color], white).slice(0, 4),
    background: alphaBlend([...layer.background], white).slice(0, 4),
  }));
  if (image) return { color, background: image, opacity, pairs: pairs || null };
  return { ...pairs[0], opacity };
}

/**
 * Get an element's text and background colours as painted, including translucent layers,
 * gradients, and the opacity of the element and its ancestors.
 * @param {Element} $el - The element to check.
 * @param {number[]|string} color - Its text colour from `convertToRGBA`, without its opacity.
 * @param {Boolean} shadowDetection - Whether to follow slotted content through its <slot>.
 * Shadow roots always continue to their host, as its opacity and background still apply.
 * @returns {{ color, background, opacity: number, pairs: (Array|null|undefined) }} - Colours and
 * effective opacity. Colours are 'unsupported' if unknown. If `background` is an image, `pairs`
 * has the `{ color, background }` to check for every gradient stop, or null if unknown.
 */
export function resolveContrastColors($el, color, shadowDetection) {
  const opacity = getEffectiveOpacity($el, shadowDetection);
  if (opacity < 1 && color !== 'unsupported') {
    return compositeWithOpacity($el, color, opacity, shadowDetection);
  }

  const background = getBackground($el, shadowDetection);
  if (background.type !== 'image' || color === 'unsupported') {
    return { color, background, opacity };
  }
  return { color, background, opacity, pairs: getGradientPairs(color, background) };
}

/**
 * Get the relative luminance of a colour based on WCAG 2.0
 * @link http://www.w3.org/TR/2008/REC-WCAG20-20081211/#relativeluminancedef
 * @param {number[]} color Colour code in [R,G,B] format.
 * @returns Luminance value.
 */
export const getLuminance = memoize(
  function getLuminance(color) {
    const rgb = color.slice(0, 3).map((x) => {
      const normalized = x / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  },
  (color) => color.join(','), // Key resolver: e.g., "255,255,255,1"
);

/**
 * Compute an APCA (Advanced Perceptual Contrast Algorithm) contrast value
 * between a foreground color and a background color.
 * @param {number[]} color - Foreground color in `[R, G, B, A]` format.
 * @param {number[]} bg - Background color in `[R, G, B, A]` format.
 * @returns {{ ratio: number, blendedColor: number[] }} Computed APCA value & alpha-blended foreground.
 */
export function getAPCAValue(color, bg) {
  return calculateContrast(color, bg, 'APCA');
}

/**
 * Get WCAG 2.0 contrast ratio from luminance value.
 * @link http://www.w3.org/TR/2008/REC-WCAG20-20081211/#contrast-ratiodef
 * @param {number} l1 Luminance value of foreground colour.
 * @param {number} l2 Luminance value of background colour.
 * @returns WCAG 2.0 contrast ratio.
 */
export function getWCAG2Ratio(l1, l2) {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Brighten a foreground text colour.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {number} amount Number or increment to brighten by.
 * @returns Lighter foreground text colour.
 */
export function brighten(color, amount) {
  return color.map((value, index) => {
    if (index < 3) {
      // Only brighten [R,G,B]
      const newValue = Math.ceil(value + (255 - value) * amount);
      return Math.min(newValue, 255);
    }
    return value;
  });
}

/**
 * Darken a foreground text colour.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {number} amount Number or increment to darken by.
 * @returns Darker foreground text colour.
 */
export function darken(color, amount) {
  return color.map((value, index) => {
    if (index < 3) {
      // Only darken [R,G,B]
      const newValue = Math.floor(value * (1 - amount));
      return Math.max(0, newValue);
    }
    return value;
  });
}

/**
 * Get the hex code equivalent of an RGB colour.
 * @param {number[]} color Colour in [R,G,B,A] format.
 * @returns Hexcode equivalent.
 */
export function getHex(color) {
  const [r, g, b] = color.map((value) => Math.min(255, Math.max(0, value)));
  const hexR = r.toString(16).padStart(2, '0');
  const hexG = g.toString(16).padStart(2, '0');
  const hexB = b.toString(16).padStart(2, '0');
  return `#${hexR}${hexG}${hexB}`;
}

/**
 * Get the display-friendly APCA contrast value for output.
 * @param {Object} value - The value object containing the contrast ratio.
 * @returns {string|number} The formatted APCA contrast value.
 */
export function displayAPCAValue(value) {
  return Math.abs(Number(value.toFixed(1)));
}

/**
 * Get the display-friendly WCAG ratio for output.
 * @param {Object} value - The value object containing the contrast ratio.
 * @returns {string|number} The formatted contrast ratio.
 */
export function displayWCAGRatio(value) {
  const truncatedRatio = Math.trunc(value * 10) / 10;
  // Round to decimal places, and display without decimals if integer.
  const formattedRatio = Number.isInteger(truncatedRatio)
    ? truncatedRatio.toFixed(0)
    : truncatedRatio;
  return `${formattedRatio}:1`;
}

/**
 * Get the display-friendly contrast value for output.
 * @param {Object} value - The value object containing the contrast ratio.
 * @param {String} contrastAlgorithm - Preferred contrast algorithm.
 * @returns {string|number} The formatted contrast ratio.
 */
export function ratioToDisplay(value, contrastAlgorithm) {
  return contrastAlgorithm === 'APCA' ? displayAPCAValue(value) : displayWCAGRatio(value);
}

/**
 * Calculate the contrast ratio or value between two colours.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {Array} bg Background colour in [R,G,B,A] format.
 * @param {String} contrastAlgorithm Preferred algorithm.
 * @returns Either WCAG 2.0 contrast ratio or APCA contrast value.
 */
export const calculateContrast = memoize(
  function calculateContrast(color, bg, contrastAlgorithm) {
    let ratio;
    const blendedColor = alphaBlend(color, bg).slice(0, 4);
    if (contrastAlgorithm === 'APCA') {
      const foreground = sRGBtoY(blendedColor);
      const background = sRGBtoY(bg);
      ratio = APCAcontrast(foreground, background);
    } else {
      // Uses WCAG 2.0 contrast algorithm based on luminance.
      const foreground = getLuminance(blendedColor);
      const background = getLuminance(bg);
      ratio = getWCAG2Ratio(foreground, background);
    }
    return { ratio, blendedColor };
  },
  (color, bg, alg) => `${color.join(',')}|${bg.join(',')}|${alg}`,
);

/**
 * Suggest a foreground colour with sufficient contrast.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {number[]} background Background colour in [R,G,B,A] format.
 * @param {boolean} isLargeText Whether text is normal or large size.
 * @param {boolean} contrastAlgorithm Preferred contrast algorithm
 * @returns Compliant colour hexcode.
 */
export const suggestColorWCAG = memoize(
  function suggestColorWCAG(color, background, isLargeText, contrastAlgorithm) {
    let minContrastRatio;
    if (contrastAlgorithm === 'AAA') {
      minContrastRatio = isLargeText ? 4.5 : 7;
    } else {
      minContrastRatio = isLargeText ? 3 : 4.5;
    }

    // Get luminance
    const fgLuminance = getLuminance(color);
    const bgLuminance = getLuminance(background);

    // Determine if text color should be lightened or darkened (considers extreme values).
    const adjustMode =
      fgLuminance > bgLuminance
        ? getWCAG2Ratio(1, bgLuminance) > minContrastRatio
        : getWCAG2Ratio(0, bgLuminance) < minContrastRatio;

    const adjustColor = (foregroundColor, amount, mode) =>
      mode ? brighten(foregroundColor, amount) : darken(foregroundColor, amount);

    let adjustedColor = color;
    let lastValidColor = adjustedColor;
    let contrastRatio = getWCAG2Ratio(fgLuminance, bgLuminance);
    let bestContrast = contrastRatio;
    let previousColor = color;

    // Loop parameters.
    let step = 0.16;
    const percentChange = 0.5;
    const precision = 0.01;
    let iterations = 0;
    const maxIterations = 100;

    while (step >= precision) {
      iterations += 1;

      // Return null if no colour found.
      if (iterations > maxIterations) {
        return { color: null };
      }

      adjustedColor = adjustColor(adjustedColor, step, adjustMode);
      const newLuminance = getLuminance(adjustedColor);
      contrastRatio = getWCAG2Ratio(newLuminance, bgLuminance);

      // console.log(`%c ${getHex(adjustedColor)} | ${contrastRatio}`, `color:${getHex(adjustedColor)};background:${getHex(background)}`);

      // Save valid colour, go back to previous, and continue with a smaller step.
      if (contrastRatio >= minContrastRatio) {
        // Ensure new colour is closer to the contrast minimum than old colour.
        lastValidColor = contrastRatio <= bestContrast ? adjustedColor : lastValidColor;
        bestContrast = contrastRatio;
        adjustedColor = previousColor;
        step *= percentChange;
      }

      previousColor = adjustedColor;
    }
    return { color: getHex(lastValidColor) };
  },
  (color, bg, isLargeText, alg) => `${color.join(',')}|${bg.join(',')}|${isLargeText}|${alg}`,
);

/**
 * Determines the optimal contrasting color (either #000 or #FFF) for a given background color and the minimum font size required to meet APCA.
 * @param {number[]} background The background color in [R, G, B, A] format.
 * @param {number} fontWeight The computed weight of the font.
 * @returns Object containing hex code (#000/#FFF) and the recommended font size.
 */
const getOptimalAPCACombo = (background, fontWeight) => {
  const contrastWithDark = getAPCAValue(background, [0, 0, 0, 1]);
  const contrastWithLight = getAPCAValue(background, [255, 255, 255, 1]);
  const isDarkBetter = Math.abs(contrastWithDark.ratio) > Math.abs(contrastWithLight.ratio);
  const suggestedColor = isDarkBetter ? [0, 0, 0, 1] : [255, 255, 255, 1];
  const bestContrastRatio = isDarkBetter ? contrastWithDark.ratio : contrastWithLight.ratio;
  const newFontLookup = fontLookupAPCA(bestContrastRatio).slice(1);
  const size = Math.ceil(newFontLookup[getFontWeightIndex(fontWeight)]);
  return { suggestedColor, size };
};

/**
 * Suggests a new colour or font size based on APCA contrast algorithm.
 * @param {Array[]} color Text colour in [R,G,B,A] format.
 * @param {Array[]} background Background colour in [R,G,B,A] format.
 * @param {number} fontWeight Current font weight of the element.
 * @param {number} fontSize Current font size of the element.
 * @returns Compliant colour hexcode and/or font size combination.
 */
export const suggestColorAPCA = memoize(
  function suggestColorAPCA(color, background, fontWeight, fontSize) {
    const graphicMinLc = 45;
    const isGraphic = fontWeight == null || fontSize == null;
    const bgLuminance = sRGBtoY(background);

    const adjustColor = (foregroundColor, amount) =>
      bgLuminance <= 0.179 ? brighten(foregroundColor, amount) : darken(foregroundColor, amount);

    let adjustedColor = color;
    let contrast = getAPCAValue(adjustedColor, background);
    let { ratio } = contrast;

    let bestTextCombo = null;
    let bestContrast = ratio;
    let lastValidColor = null;

    let fontLookup;
    let minimumSizeRequired;

    const passesText = () => {
      fontLookup = fontLookupAPCA(ratio).slice(1);
      minimumSizeRequired = fontLookup[getFontWeightIndex(fontWeight)];
      return (
        minimumSizeRequired <= fontSize &&
        minimumSizeRequired !== 999 &&
        minimumSizeRequired !== 777
      );
    };

    const passesGraphic = () => Math.abs(ratio) >= graphicMinLc;

    if (!isGraphic) {
      bestTextCombo = getOptimalAPCACombo(background, fontWeight);

      // If only bigger text will work, return that suggestion.
      if (bestTextCombo.size > fontSize) {
        return {
          color: getHex(bestTextCombo.suggestedColor),
          size: bestTextCombo.size,
        };
      }

      // If current combo already passes, no need to adjust colour.
      if (passesText()) {
        return { color: getHex(color), size: null };
      }
    } else if (passesGraphic()) {
      return { color: getHex(color), size: null };
    }

    let previousColor = color;
    let step = 0.16;
    const percentChange = 0.5;
    const precision = 0.01;
    let iterations = 0;
    const maxIterations = 50;

    while (step >= precision && iterations < maxIterations) {
      iterations += 1;
      adjustedColor = adjustColor(adjustedColor, step);

      contrast = getAPCAValue(adjustedColor, background);
      ratio = contrast.ratio;

      const passes = isGraphic ? passesGraphic() : passesText();

      // console.log(`%c ${getHex(adjustedColor)} | ${displayAPCAValue(ratio)} | ${isGraphic ? `Lc≥${graphicMinLc}` : fontLookup}`, `color:${getHex(adjustedColor)};background:${getHex(background)}`);

      if (passes) {
        if (Math.abs(ratio) <= Math.abs(bestContrast) || !lastValidColor) {
          lastValidColor = adjustedColor;
          bestContrast = ratio;
        }
        adjustedColor = previousColor;
        step *= percentChange;
      }

      previousColor = adjustedColor;
    }

    if (lastValidColor) {
      return { color: getHex(lastValidColor), size: null };
    }

    if (!isGraphic && bestTextCombo) {
      return {
        color: getHex(bestTextCombo.suggestedColor),
        size: bestTextCombo.size,
      };
    }

    return { color: getHex(color), size: null };
  },
  (color, bg, weight, size) => `${color.join(',')}|${bg.join(',')}|${weight}|${size}`,
);

/**
 * Calculate an elements contrast based on WCAG 2.0 contrast algorithm.
 * @param {HTMLElement} $el The element in the DOM.
 * @param {Array} color Text colour in [R,G,B,A] format.
 * @param {Array} background Background colour in [R,G,B,A] format.
 * @param {number} fontSize Element's font size.
 * @param {number} fontWeight Element's font weight.
 * @param {number} opacity Element's opacity value.
 * @param {boolean} contrastAlgorithm Preferred contrast algorithm.
 * @returns {Object} Object containing the element, ratio, and extra details.
 */
export function wcagAlgorithm(
  $el,
  color,
  background,
  fontSize,
  fontWeight,
  opacity,
  contrastAlgorithm,
) {
  const { ratio, blendedColor } = calculateContrast(color, background);
  const isLargeText = fontSize >= 24 || (fontSize >= 18.67 && fontWeight >= 700);

  // Misc exceptions.
  const tagName = $el.tagName.toLowerCase();
  const isCloseIcon = /^[x×✕✖✗✘]$/i.test($el.textContent);
  const isCloseButton = (tagName === 'button' || tagName === 'a') && isCloseIcon;

  // Evaluate.
  let hasLowContrast;
  if (isCloseButton) {
    hasLowContrast = ratio > 0 && ratio < 3;
  } else if (contrastAlgorithm === 'AAA') {
    hasLowContrast = isLargeText ? ratio < 4.5 : ratio < 7;
  } else {
    const hasLowContrastNormalText = ratio > 0 && ratio < 4.5;
    hasLowContrast = isLargeText ? ratio < 3 : hasLowContrastNormalText;
  }

  if (hasLowContrast) {
    return {
      $el,
      ratio: displayWCAGRatio(ratio),
      color: blendedColor,
      background,
      fontSize,
      fontWeight,
      isLargeText,
      opacity,
      textUnderline: Utils.getCachedStyle($el).textDecorationLine,
    };
  }
  return null;
}

/**
 * Calculate an elements contrast based on APCA algorithm.
 * @param {HTMLElement} $el The element in the DOM.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {Array} background Background colour in [R,G,B,A] format.
 * @param {number} fontSize Element's font size.
 * @param {number} fontWeight Element's font weight.
 * @param {number} opacity Element's opacity value.
 * @returns {Object} Object containing the element, ratio, and extra details.
 */
export function apcaAlgorithm(
  $el,
  color,
  background,
  fontSize,
  fontWeight,
  opacity,
  contrastAlgorithm,
) {
  const { ratio, blendedColor } = calculateContrast(color, background, contrastAlgorithm);

  // Returns 9 font sizes in px corresponding to weights 100 thru 900.
  // Returns ['LcValue',100,200,300,400,500,600,700,800,900]
  const fontLookup = fontLookupAPCA(ratio).slice(1);

  // Get minimum font size based on weight.
  const minFontSize = fontLookup[getFontWeightIndex(fontWeight)];

  if (fontSize < minFontSize) {
    return {
      $el,
      ratio: displayAPCAValue(ratio),
      color: blendedColor,
      background,
      fontWeight,
      fontSize,
      opacity,
      textUnderline: Utils.getCachedStyle($el).textDecorationLine,
    };
  }
  return null;
}

/**
 * Check an element's contrast based on APCA or WCAG 2.0 algorithm.
 * @param {HTMLElement} $el The element in the DOM.
 * @param {number[]} color Text colour in [R,G,B,A] format.
 * @param {Array} background Background colour in [R,G,B,A] format.
 * @param {number} fontSize Element's font size.
 * @param {number} fontWeight Element's font weight.
 * @param {number} opacity Element's opacity value.
 * @param {boolean} contrastAlgorithm Which algorithm to use.
 * @returns {Object} Object containing the element, ratio, and extra details.
 */
export function checkElementContrast(
  $el,
  color,
  background,
  fontSize,
  fontWeight,
  opacity,
  contrastAlgorithm,
) {
  const algorithm = contrastAlgorithm === 'APCA' ? apcaAlgorithm : wcagAlgorithm;
  return algorithm($el, color, background, fontSize, fontWeight, opacity, contrastAlgorithm);
}

const urlPattern = /url\((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)]*)\)/gi;
// Hex, colour functions (with up to two levels of nested parentheses), and words that may be names.
const colorTokenPattern =
  /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\b[a-z]+\b/gi;

/**
 * Extracts and normalizes all CSS color values found in a string.
 * @param {String} cssValue Usually from `background-image:`
 * @returns {Array|null} Returns array of RGB-converted colours, or null if any colour is not
 * supported or there are none (e.g. a picture).
 */
export const extractColorFromString = memoize(
  function extractColorFromString(cssValue) {
    // File names can contain colour names.
    const tokens = cssValue.replace(urlPattern, '').match(colorTokenPattern) || [];
    const colors = [];
    for (const token of tokens) {
      if (/^[a-z]+$/i.test(token) && !CSS.supports('color', token)) continue;
      const color = convertToRGBA(token);
      if (color === 'unsupported') return null;
      colors.push(color);
    }
    return colors.length ? colors : null;
  },
  (cssValue) => cssValue,
);
