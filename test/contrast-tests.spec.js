import { test, expect } from '@playwright/test';

/* Unit tests for colour parsing and compositing in src/js/contrast. */
let page;
test.describe('Sa11y contrast', () => {
  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await page.goto('/test/pages/no-props.html');
  });

  test.afterEach(async () => {
    await page.evaluate(() => document.getElementById('contrast-fixture')?.remove());
  });

  test.afterAll(async () => {
    await page.close();
  });

  // Runs `fn(c, arg)` in the page against the live ES modules. `arg` must be serializable.
  // `c.fresh()` returns convertToRGBA with an empty cache and an unused canvas.
  // `c.mount(html)` adds markup to the page and returns its `.target` element.
  const withContrast = (fn, arg) =>
    page.evaluate(
      async ({ source, arg }) => {
        const contrast = await import('/src/js/contrast/utils.js');
        const { convertToRGBA } = await import('/src/js/contrast/convertColors.js');
        const { default: resetCaches } = await import('/src/js/core/reset-caches.js');
        const c = {
          ...contrast,
          convertToRGBA,
          fresh: async () => {
            const url = `/src/js/contrast/convertColors.js?fresh=${Math.random()}`;
            return (await import(url)).convertToRGBA;
          },
          mount: (html) => {
            resetCaches();
            const root = document.createElement('div');
            root.id = 'contrast-fixture';
            root.style.background = '#fff';
            root.innerHTML = html;
            document.body.append(root);
            return root.querySelector('.target');
          },
          // Resolved colours of an element, as checkContrast reads them.
          resolve: (el, shadowDetection = false) =>
            contrast.resolveContrastColors(
              el,
              convertToRGBA(getComputedStyle(el).color),
              shadowDetection,
            ),
        };
        // eslint-disable-next-line no-new-func
        return new Function('c', 'arg', `return (${source})(c, arg);`)(c, arg);
      },
      { source: fn.toString(), arg },
    );

  // Each channel may differ by `tolerance`, as browsers round conversions differently.
  const expectColor = (actual, expected, tolerance = 2) => {
    expect(Array.isArray(actual), `${JSON.stringify(actual)} is a colour`).toBe(true);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(actual[i] - expected[i]), `${actual} vs ${expected}`).toBeLessThanOrEqual(
        tolerance,
      );
    }
    expect(actual[3]).toBeCloseTo(expected[3] ?? 1, 5);
  };

  test.describe('convertToRGBA', () => {
    const text = 'lch(89.7998 68.5303 288.155)';
    const translucent = 'lch(88 80.6205 288.155 / 0.15)';

    for (const order of [
      [text, translucent],
      [translucent, text],
    ]) {
      test(`does not depend on what was converted before: ${order[0]} first`, async () => {
        const result = await withContrast(async (c, colors) => {
          const convert = await c.fresh();
          return Object.fromEntries(colors.map((color) => [color, convert(color)]));
        }, order);
        expect(result[text][3]).toBe(1);
        expect(result[translucent][3]).toBe(0.15);
        // The text colour must not leak into the translucent one.
        const alone = await withContrast(async (c, color) => (await c.fresh())(color), translucent);
        expect(result[translucent]).toEqual(alone);
      });
    }

    test('returns sRGB values whichever colour space is converted first', async () => {
      const result = await withContrast(async (c) => {
        const convert = await c.fresh();
        convert('color(display-p3 0 1 0)');
        return [convert('color(srgb 1 0 0)'), convert('color(srgb 0.2 0.4 0.6)')];
      });
      expectColor(result[0], [255, 0, 0, 1], 0);
      expectColor(result[1], [51, 102, 153, 1], 1);
    });

    test('converts wide gamut colours, including rec2020', async () => {
      const result = await withContrast((c) => [
        c.convertToRGBA('color(display-p3 1 1 1)'),
        c.convertToRGBA('color(rec2020 1 1 1)'),
        c.convertToRGBA('color(rec2020 0 0 0 / 0.5)'),
      ]);
      expectColor(result[0], [255, 255, 255, 1]);
      expectColor(result[1], [255, 255, 255, 1]);
      expectColor(result[2], [0, 0, 0, 0.5]);
    });

    test('reports colours the browser rejects as unsupported', async () => {
      const result = await withContrast((c) => {
        c.convertToRGBA('red');
        return ['none', 'not-a-color', '', 'url("#a")', '#12345', undefined].map((color) =>
          c.convertToRGBA(color),
        );
      });
      expect(result).toEqual(Array(6).fill('unsupported'));
    });

    test('accepts colours equal to the values used to detect rejected ones', async () => {
      const result = await withContrast((c) => [
        c.convertToRGBA('black'),
        c.convertToRGBA('white'),
        c.convertToRGBA('transparent'),
      ]);
      expect(result).toEqual([
        [0, 0, 0, 1],
        [255, 255, 255, 1],
        [0, 0, 0, 0],
      ]);
    });

    test('keeps exact alpha and full colour precision', async () => {
      const result = await withContrast((c) => [
        c.convertToRGBA('color(srgb 0.2 0.4 0.6 / 0.03)'),
        c.convertToRGBA('rgb(51 102 153 / 50%)'),
        c.convertToRGBA('oklch(0.5 0.1 200 / none)')[3],
        c.convertToRGBA('rgba(1, 2, 3, 0.333)', 0.5),
      ]);
      expectColor(result[0], [51, 102, 153, 0.03], 1);
      expectColor(result[1], [51, 102, 153, 0.5], 1);
      expect(result[2]).toBe(0);
      expectColor(result[3], [1, 2, 3, 0.1665], 0);
    });

    test('parses every hex length', async () => {
      const result = await withContrast((c) =>
        ['#f00', '#f008', '#ff0000', '#FF000080'].map((color) => c.convertToRGBA(color)),
      );
      expectColor(result[0], [255, 0, 0, 1], 0);
      expectColor(result[1], [255, 0, 0, 136 / 255], 0);
      expectColor(result[2], [255, 0, 0, 1], 0);
      expectColor(result[3], [255, 0, 0, 128 / 255], 0);
    });
  });

  test.describe('extractColorFromString', () => {
    test('finds stops in every colour syntax', async () => {
      const result = await withContrast((c) =>
        c.extractColorFromString(
          'linear-gradient(to right in oklab, color(srgb 1 0 0 / 0.5) 0%, hwb(120 0% 0%), color-mix(in srgb, rgb(0 0 255 / 100%), blue) 50%, #fff 90%, black)',
        ),
      );
      expect(result).toHaveLength(5);
      expectColor(result[0], [255, 0, 0, 0.5], 0);
      expectColor(result[1], [0, 255, 0, 1], 0);
      expectColor(result[2], [0, 0, 255, 1], 0);
      expectColor(result[3], [255, 255, 255, 1], 0);
      expectColor(result[4], [0, 0, 0, 1], 0);
    });

    test('ignores colour names inside url() and returns null when no colour is known', async () => {
      const result = await withContrast((c) => [
        c.extractColorFromString('url("/red/black.png")'),
        c.extractColorFromString('url(white.png), linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))'),
        c.extractColorFromString('linear-gradient(color(not-a-space 1 0 0), red)'),
      ]);
      expect(result[0]).toBeNull();
      expect(result[1]).toEqual([
        [1, 2, 3, 1],
        [4, 5, 6, 1],
      ]);
      expect(result[2]).toBeNull();
    });
  });

  test.describe('resolveContrastColors', () => {
    test('composites the reported translucent background', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="background: rgb(27, 27, 29)">
          <p class="target" style="color: lch(89.7998 68.5303 288.155);
            background: lch(88 80.6205 288.155 / 0.15)">Text</p></div>`);
        const { color, background } = c.resolve(el);
        return { background, ratio: c.calculateContrast(color, background, 'AA').ratio };
      });
      expectColor(result.background, [52, 54, 63, 1], 3);
      expect(result.ratio).toBeGreaterThan(8);
      expect(result.ratio).toBeLessThan(9.2);
    });

    test('leaves fully opaque elements to getBackground', async () => {
      const result = await withContrast((c) => {
        const el = c.mount('<p class="target" style="color: #000; background: #ccc">Text</p>');
        return c.resolve(el);
      });
      expect(result).toEqual({ color: [0, 0, 0, 1], background: [204, 204, 204, 1], opacity: 1 });
    });

    test('multiplies nested ancestor opacity', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="opacity: 0.5"><div style="opacity: 0.5">
          <p class="target" style="color: #000">Text</p></div></div>`);
        return c.resolve(el);
      });
      expect(result.opacity).toBeCloseTo(0.25, 5);
      expectColor(result.color, [191, 191, 191, 1], 1);
      expectColor(result.background, [255, 255, 255, 1], 0);
    });

    test("fades an element's own background together with its text", async () => {
      const result = await withContrast((c) => {
        const el = c.mount(
          '<p class="target" style="opacity: 0.5; color: #fff; background: #000">Text</p>',
        );
        return c.resolve(el);
      });
      expectColor(result.color, [255, 255, 255, 1], 0);
      expectColor(result.background, [128, 128, 128, 1], 1);
    });

    test('fades an opaque card inside a faded parent', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="background: #000"><div style="opacity: 0.5">
          <p class="target" style="color: #000; background: #fff">Text</p></div></div>`);
        return c.resolve(el);
      });
      expectColor(result.color, [0, 0, 0, 1], 0);
      expectColor(result.background, [128, 128, 128, 1], 1);
    });

    test('treats an ancestor at opacity 0 as opaque so scroll-reveal content is checked', async () => {
      const opacity = await withContrast((c) => {
        const el = c.mount('<div style="opacity: 0"><p class="target">Text</p></div>');
        return c.getEffectiveOpacity(el, false);
      });
      expect(opacity).toBe(1);
    });

    test('caches opacity per element without mixing up siblings', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="opacity: 0.5"><p class="target" style="opacity: 0.5">A</p>
          <p class="sibling">B</p></div>`);
        const sibling = el.parentElement.querySelector('.sibling');
        return [el, sibling, el.parentElement, el].map((node) =>
          c.getEffectiveOpacity(node, false),
        );
      });
      expect(result).toEqual([0.25, 0.5, 0.5, 0.25]);
    });

    test('returns one pair per gradient stop', async () => {
      const result = await withContrast((c) => {
        const opaque = c.mount(
          '<p class="target" style="color: #000; background: linear-gradient(#fff, #000)">A</p>',
        );
        const plain = c.resolve(opaque);
        opaque.closest('#contrast-fixture').remove();
        const faded = c.mount(`<div style="opacity: 0.5"><p class="target"
          style="color: #000; background: linear-gradient(#fff, #000)">A</p></div>`);
        return { plain, faded: c.resolve(faded) };
      });
      expect(result.plain.background.type).toBe('image');
      expect(result.plain.pairs).toHaveLength(2);
      expectColor(result.plain.pairs[0].background, [255, 255, 255, 1], 0);
      expectColor(result.plain.pairs[1].background, [0, 0, 0, 1], 0);
      expect(result.faded.background.type).toBe('image');
      expectColor(result.faded.pairs[0].color, [128, 128, 128, 1], 1);
      expectColor(result.faded.pairs[0].background, [255, 255, 255, 1], 0);
      expectColor(result.faded.pairs[1].background, [128, 128, 128, 1], 1);
    });

    test('has no pairs when the colour behind a translucent stop is unknown', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="background-image: url(x.png)"><p class="target"
          style="background-image: linear-gradient(rgba(0, 0, 0, 0.1), #000)">Text</p></div>`);
        return c.resolve(el).pairs;
      });
      expect(result).toBeNull();
    });

    test('ignores an image hidden behind an opaque background', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="background-image: url(x.png)">
          <div style="background: #fff"><p class="target" style="opacity: 0.5; color: #000">Text</p>
          </div></div>`);
        return c.resolve(el);
      });
      expectColor(result.background, [255, 255, 255, 1], 0);
      expectColor(result.color, [128, 128, 128, 1], 1);
    });

    test('follows opacity through a shadow host', async () => {
      const opacity = await withContrast((c) => {
        const host = c.mount('<div style="opacity: 0.5"><div class="target"></div></div>');
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = '<p>Text</p>';
        return c.getEffectiveOpacity(root.querySelector('p'), true);
      });
      expect(opacity).toBe(0.5);
    });

    test('does not fade a modal dialog with its ancestors', async () => {
      const result = await withContrast((c) => {
        const el = c.mount(`<div style="opacity: 0.5"><dialog><p class="target">Text</p></dialog>
          <dialog class="inline" open><p>Text</p></dialog></div>`);
        el.parentElement.showModal();
        const inline = document.querySelector('#contrast-fixture .inline p');
        const opacity = [c.getEffectiveOpacity(el, false), c.getEffectiveOpacity(inline, false)];
        el.parentElement.close();
        return opacity;
      });
      expect(result).toEqual([1, 0.5]);
    });
  });

  test.describe('APCA', () => {
    test('suggests a usable colour on the default white background', async () => {
      const result = await withContrast((c) => {
        // Directly below <html>, with no background set anywhere above it.
        const el = document.createElement('p');
        const { style } = document.documentElement;
        style.setProperty('background', 'none', 'important');
        document.documentElement.append(el);
        c.resetContrastCaches();
        const background = c.getBackground(el, false);
        el.remove();
        style.removeProperty('background');
        return {
          background,
          suggestion: c.suggestColorAPCA([170, 170, 170, 1], background, 400, 16),
        };
      });
      expect(result.background).toEqual([255, 255, 255, 1]);
      expect(result.suggestion.size).toBeNull();
      expect(result.suggestion.color).not.toBe('#ffffff');
    });

    test('checks font weights outside 100 to 900 against the nearest weight', async () => {
      const result = await withContrast((c) =>
        [1, 100, 400, 950, 1000].map((weight) => c.getFontWeightIndex(weight)),
      );
      expect(result).toEqual([0, 0, 3, 8, 8]);
    });
  });

  test.describe('checkContrast', () => {
    // Runs the ruleset on `html` and returns the test keys reported inside it.
    const check = (html, contrastAlgorithm = 'AA') =>
      page.evaluate(
        async ({ html, contrastAlgorithm }) => {
          const { State } = await import('/src/js/core/state.js');
          const { default: Elements } = await import('/src/js/utils/elements.js');
          const { default: checkContrast } = await import('/src/js/contrast/checkContrast.js');
          const { default: resetCaches } = await import('/src/js/core/reset-caches.js');
          resetCaches();
          const root = document.createElement('div');
          root.id = 'contrast-fixture';
          root.style.cssText = 'background: #fff; color: #000; font-size: 16px';
          root.innerHTML = html;
          document.body.append(root);

          const previous = {
            option: State.option,
            results: State.results,
            found: Elements.Found,
            matchesContrastExclusion: Elements.matchesContrastExclusion,
          };
          // Sa11y has not run on this page, so its exclusions are not initialized.
          Elements.matchesContrastExclusion = () => false;
          State.option = { ...previous.option, contrastPlugin: true, contrastAlgorithm };
          State.results = [];
          Elements.Found = {
            Contrast: Array.from(root.querySelectorAll('p')),
            Svg: Array.from(root.querySelectorAll('svg')),
            Inputs: Array.from(root.querySelectorAll('input')),
          };
          try {
            checkContrast();
            return State.results.map((result) => result.test);
          } finally {
            State.option = previous.option;
            State.results = previous.results;
            Elements.Found = previous.found;
            Elements.matchesContrastExclusion = previous.matchesContrastExclusion;
          }
        },
        { html, contrastAlgorithm },
      );

    const svg = (attributes, style = '') =>
      `<svg width="60" height="60" style="${style}"><rect width="60" height="60" ${attributes}></rect></svg>`;

    test('reports text faded by its parent', async () => {
      expect(await check('<p style="color: #000">Text</p>')).toEqual([]);
      expect(
        await check('<div style="opacity: 0.4"><p style="color: #000">Text</p></div>'),
      ).toEqual(['CONTRAST_ERROR']);
    });

    test('measures the painted text fill colour', async () => {
      expect(
        await check('<p style="color: #fff0f0; -webkit-text-fill-color: #000">Text</p>'),
      ).toEqual([]);
      expect(await check('<p style="color: #000; -webkit-text-fill-color: #ddd">Text</p>')).toEqual(
        ['CONTRAST_ERROR'],
      );
    });

    test('checks gradients written with color()', async () => {
      const gradient = 'background: linear-gradient(color(srgb 1 1 1), color(srgb 0.9 0.9 0.9))';
      expect(await check(`<p style="color: #000; ${gradient}">Text</p>`)).toEqual([]);
      expect(await check(`<p style="color: #ddd; ${gradient}">Text</p>`)).toEqual([
        'CONTRAST_WARNING',
      ]);
    });

    test('applies fill, stroke and svg opacity', async () => {
      expect(await check(svg('fill="#000"'))).toEqual([]);
      expect(await check(svg('fill="#000" fill-opacity="0.2"'))).toEqual([
        'CONTRAST_ERROR_GRAPHIC',
      ]);
      expect(
        await check(svg('fill="none" stroke="#000" stroke-width="5" stroke-opacity="0.2"')),
      ).toEqual(['CONTRAST_ERROR_GRAPHIC']);
      expect(await check(svg('fill="#000"', 'opacity: 0.2'))).toEqual(['CONTRAST_ERROR_GRAPHIC']);
    });

    test('asks for manual review of paint servers', async () => {
      expect(await check(svg('fill="url(#missing-gradient)"'))).toEqual([
        'CONTRAST_WARNING_GRAPHIC',
      ]);
    });

    test('passes light on dark graphics with APCA', async () => {
      expect(await check(svg('fill="#fff"', 'background: #000'), 'APCA')).toEqual([]);
      expect(await check(svg('fill="#333"', 'background: #000'), 'APCA')).toEqual([
        'CONTRAST_ERROR_GRAPHIC',
      ]);
    });

    test('applies placeholder opacity', async () => {
      const input = (opacity) => `<style>#contrast-fixture input::placeholder
        { color: #000; opacity: ${opacity} }</style>
        <input placeholder="Name" style="background: #fff; color: #000">`;
      expect(await check(input(1))).toEqual([]);
      expect(await check(input(0.3))).toEqual(['CONTRAST_PLACEHOLDER']);
    });
  });
});
