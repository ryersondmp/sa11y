import { test, expect } from '@playwright/test';
import { waitForCheckComplete } from './unit-test-utils';

/* Checks have asynchronous steps, so a new check can start before an earlier one is done.
   Only the newest may show its results, and only once. */
test.describe('Overlapping checks', () => {
  let errors;

  test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/test/pages/warnings.html');
    await waitForCheckComplete(page);

    await page.evaluate(async () => {
      const { default: checkAll } = await import('/src/js/core/checkAll.js');
      const { resetAll } = await import('/src/js/core/resetAll.js');
      const { State } = await import('/src/js/core/state.js');
      const helpers = {
        State,
        expected: State.counts.warning,
        completed: 0,
        asked: [],
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        check: () => {
          resetAll(false);
          return checkAll();
        },
        answer: (detail) => document.dispatchEvent(new CustomEvent('sa11y-resume', { detail })),
        // Keeps the test page from answering, so that the test can.
        answerManually: () => {
          const intercept = (event) => {
            event.stopImmediatePropagation();
            helpers.asked.push(event.detail.runId);
          };
          window.addEventListener('sa11y-custom-checks', intercept, true);
        },
        result: () => ({
          completed: helpers.completed,
          extraWarnings: State.counts.warning - helpers.expected,
        }),
      };
      document.addEventListener('sa11y-check-complete', () => {
        helpers.completed += 1;
      });
      window.overlap = helpers;
    });
  });

  const once = { completed: 1, extraWarnings: 0 };

  test('Timeout of a finished check does not affect a later check', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { State, check, wait, result } = window.overlap;
      State.option.delayCustomCheck = 200;
      await check();
      const start = performance.now();
      await wait(100);
      window.overlap.completed = 0;
      // Keep the page busy until the timeout is overdue, then check again.
      while (performance.now() - start < 220);
      await check();
      await wait(400);
      return result();
    });
    expect(result).toEqual(once);
    expect(errors).toEqual([]);
  });

  test('Answer to an earlier check is ignored', async ({ page }) => {
    const { early, final, asked } = await page.evaluate(async () => {
      const { State, check, wait, answer, answerManually, asked, result } = window.overlap;
      State.option.delayCustomCheck = 5000;
      answerManually();
      await check();
      await wait(50);
      await check();
      await wait(50);
      answer({ runId: asked[0] });
      await wait(50);
      const early = window.overlap.completed;
      answer({ runId: asked[1] });
      await wait(50);
      return { early, final: result(), asked };
    });
    expect(asked[1]).toBeGreaterThan(asked[0]);
    expect(early).toBe(0);
    expect(final).toEqual(once);
  });

  test('Answer after the timeout is ignored', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { State, check, wait, answer, answerManually, result } = window.overlap;
      State.option.delayCustomCheck = 50;
      answerManually();
      await check();
      await wait(200);
      answer();
      await wait(50);
      return result();
    });
    expect(result).toEqual(once);
    expect(errors).toEqual([expect.stringContaining('No custom checks were returned')]);
  });

  test('Checks started together only show results once', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { State, check, wait, result } = window.overlap;
      State.option.customChecks = false;
      await Promise.all([check(), check()]);
      await wait(100);
      return result();
    });
    expect(result).toEqual(once);
  });

  test('Slow language detection does not add results to a newer check', async ({ page }) => {
    const found = await page.evaluate(async () => {
      const { State, check, wait } = window.overlap;
      const detect = async () => {
        await wait(50);
        return [{ detectedLanguage: 'fr', confidence: 0.9 }];
      };
      Object.defineProperty(window, 'LanguageDetector', {
        configurable: true,
        value: { create: async () => ({ detect }) },
      });
      State.option.customChecks = false;
      State.option.langOfPartsPlugin = true;
      await Promise.all([check(), wait(20).then(check)]);
      await wait(100);
      return State.results.filter((issue) => issue.test === 'PAGE_LANG_CONFIDENCE').length;
    });
    expect(found).toBe(1);
  });

  // Starts a check whose language detection is slow, then one that is fast and finishes first.
  // Each check gets its answers from its own list: one for the page, then one per element, as
  // [language, confidence, delay]. Returns what is cached, and what a third check then finds.
  const detectOutOfOrder = (page, answers) =>
    page.evaluate(async (answers) => {
      const { State, check, wait } = window.overlap;
      const { store } = await import('/src/js/utils/utils.js');
      const key = 'sa11y-lang-detection';
      store.removeItem(key);
      const queues = structuredClone(answers);
      const detect = async () => {
        const [detectedLanguage, confidence, delay] = queues[State.runId - firstRunId].shift();
        await wait(delay);
        return [{ detectedLanguage, confidence }];
      };
      Object.defineProperty(window, 'LanguageDetector', {
        configurable: true,
        value: { create: async () => ({ detect }) },
      });
      State.option.customChecks = false;
      State.option.langOfPartsPlugin = true;
      State.option.langOfPartsCache = true;
      const firstRunId = State.runId + 1;
      await Promise.all([check(), wait(50).then(check)]);
      const cached = JSON.parse(store.getItem(key)).map((item) => item.test ?? 'pass');
      await check();
      const found = State.results.map((issue) => issue.test).filter((test) => /LANG/.test(test));
      return { cached, found };
    }, answers);

  test('Slow page language detection does not overwrite the cache of a newer check', async ({
    page,
  }) => {
    const result = await detectOutOfOrder(page, [[['en', 0.99, 200]], [['fr', 0.9, 0]]]);
    expect(result).toEqual({
      cached: ['PAGE_LANG_CONFIDENCE'],
      found: ['PAGE_LANG_CONFIDENCE'],
    });
  });

  test('Slow element language detection does not overwrite the cache of a newer check', async ({
    page,
  }) => {
    const result = await detectOutOfOrder(page, [
      [
        ['en', 0.5, 0],
        ['fr', 0.9, 200],
      ],
      [['en', 0.99, 0]],
    ]);
    expect(result).toEqual({ cached: ['pass'], found: [] });
  });
});
