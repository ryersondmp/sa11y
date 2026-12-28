import { test, expect } from '@playwright/test';
import { waitForCheckComplete } from './unit-test-utils';

/* Unit tests for LINK_IDENTICAL_NAME in src/js/rulesets/link-text.js. */
let page;
test.describe('Links with identical names', () => {
  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await page.goto('/test/pages/no-props.html');
    await waitForCheckComplete(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  // Runs the ruleset on `html`; returns the flagged IDs, each with the IDs of its related elements.
  const flagged = (html) =>
    page.evaluate(async (markup) => {
      const { default: checkLinkText } = await import('/src/js/rulesets/link-text.js');
      const { default: Elements } = await import('/src/js/utils/elements.js');
      const { State } = await import('/src/js/core/state.js');
      const root = document.createElement('div');
      root.innerHTML = markup;
      document.body.append(root);
      const saved = { links: Elements.Found.Links, results: State.results };
      Elements.Found.Links = [...root.querySelectorAll('a[href]')];
      State.results = [];
      checkLinkText();
      const found = State.results
        .filter((result) => result.test === 'LINK_IDENTICAL_NAME')
        .map((result) => [result.element.id, result.relatedElements?.map((el) => el.id).join(' ')]);
      Elements.Found.Links = saved.links;
      State.results = saved.results;
      root.remove();
      return found;
    }, html);

  test('Flags each further destination once', async () => {
    const result = await flagged(`
      <a id="switcher" href="/zh-hant/node/1">中文</a>
      <a id="body" href="https://www.example.com/">中文</a>
      <a id="repeat" href="http://example.com">中文</a>`);
    expect(result).toEqual([['body', 'switcher body repeat']]);
  });

  test('Flags a destination already linked under another name', async () => {
    const result = await flagged(`
      <a id="a" href="https://example.com/a">Annual report</a>
      <a id="other" href="https://example.com/b">Budget</a>
      <a id="b" href="https://example.com/b">Annual report</a>`);
    expect(result).toEqual([['b', 'a b']]);
  });

  test('Treats relative and absolute URLs of one page as the same', async () => {
    const result = await flagged(`
      <a id="relative" href="/about">About us</a>
      <a id="absolute" href="${new URL(page.url()).origin}/about">About us</a>`);
    expect(result).toEqual([]);
  });

  test('Ignores links that nobody can reach, and names of built-in properties', async () => {
    const result = await flagged(`
      <a id="hidden" href="https://example.com/a" aria-hidden="true" tabindex="-1">Minutes</a>
      <a id="shown" href="https://example.com/b">Minutes</a>
      <a id="builtin" href="https://example.com/c">constructor</a>`);
    expect(result).toEqual([]);
  });

  test('Ignores bookmarks on the same page', async () => {
    const { pathname, search } = new URL(page.url());
    const result = await flagged(`
      <p id="ref1">A point <a id="down" href="#note1">[ft1]</a></p>
      <p id="note1"><a id="up" href="#ref1">[ft1]</a> A footnote.</p>
      <a id="next-one" href="#ref1">Next section</a>
      <a id="next-two" href="#note1">Next section</a>
      <a id="full-url" href="${pathname}${search}#ref1">Overview</a>
      <a id="fragment" href="#note1">Overview</a>
      <a id="bookmark" href="#ref1">Turtles</a>
      <a id="page" href="https://example.com/turtles">Turtles</a>`);
    expect(result).toEqual([]);
  });

  test('Flags bookmarks on other pages, and app routes', async () => {
    const result = await flagged(`
      <a id="page-a" href="/other#a">Billing</a>
      <a id="page-b" href="/other#b">Billing</a>
      <a id="route-a" href="#/settings">Preferences</a>
      <a id="route-b" href="#/account">Preferences</a>`);
    expect(result).toEqual([
      ['page-b', 'page-a page-b'],
      ['route-b', 'route-a route-b'],
    ]);
  });
});
