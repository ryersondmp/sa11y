import { test, expect } from '@playwright/test';
import { waitForCheckComplete } from './unit-test-utils';

/* Unit tests for references to IDs from content inside an iframe, as in rich text editors.
   They resolve in the content's own document, never in the page around it. */
let page;
test.describe('IDs referenced inside an iframe', () => {
  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await page.goto('/test/pages/no-props.html');
    await waitForCheckComplete(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  // Puts `outer` in the page and `inner` in an iframe, then runs one ruleset on the iframe's
  // links with the iframe body as fixed root. `known` lists the IDs the host page vouches for.
  // Returns the class of each element flagged by `key`, and the questions the host was asked.
  const run = (options) =>
    page.evaluate(async ({ ruleset, key, outer = '', inner, known = null }) => {
      const { default: check } = await import(`/src/js/rulesets/${ruleset}.js`);
      const { default: Elements } = await import('/src/js/utils/elements.js');
      const { State } = await import('/src/js/core/state.js');
      const host = document.createElement('div');
      host.innerHTML = outer;
      const frame = document.createElement('iframe');
      document.body.append(host, frame);
      const { body } = frame.contentDocument;
      body.innerHTML = inner;

      const asked = [];
      const saved = { found: { ...Elements.Found }, results: State.results, option: State.option };
      Object.keys(Elements.Found).forEach((name) => {
        if (Array.isArray(Elements.Found[name])) Elements.Found[name] = [];
      });
      Elements.Found.Links = [...body.querySelectorAll('a[href]')];
      State.results = [];
      State.option = {
        ...State.option,
        fixedRoots: [body],
        checks: { ...State.option.checks, [key]: true },
        inPageTargetExists:
          known &&
          ((id, link) => {
            asked.push([id, link.className]);
            return known.includes(id);
          }),
      };
      try {
        check();
        const flagged = State.results
          .filter((result) => result.test === key)
          .map((result) => result.element.className);
        return { flagged, asked };
      } finally {
        Object.assign(Elements.Found, saved.found);
        State.results = saved.results;
        State.option = saved.option;
        host.remove();
        frame.remove();
      }
    }, options);

  const links = { ruleset: 'link-text', key: 'QA_IN_PAGE_LINK' };

  test('Same-page links find targets in their own document', async () => {
    const { flagged } = await run({
      ...links,
      inner: `
        <a class="id" href="#here">Turtle diets</a><p id="here"></p>
        <a class="encoded" href="#caf%C3%A9">Turtle cafes</a><p id="café"></p>
        <a class="malformed" href="#100%">Turtle scores</a><p id="100%"></p>
        <a class="named" href="#name">Turtle names</a><a name="name"></a>
        <a class="controls" href="#gone" aria-controls="here">Turtle panels</a>
        <a class="missing" href="#missing">Turtle nothings</a>`,
    });
    expect(flagged).toEqual(['missing']);
  });

  test('Same-page links ignore targets in the page around the iframe', async () => {
    const { flagged } = await run({
      ...links,
      outer: '<p id="outer-id"></p><a name="outer-name"></a>',
      inner: `
        <a class="id" href="#outer-id">Turtle admins</a>
        <a class="name" href="#outer-name">Turtle anchors</a>`,
    });
    expect(flagged).toEqual(['id', 'name']);
  });

  test('inPageTargetExists answers for targets that are not on the page', async () => {
    const { flagged, asked } = await run({
      ...links,
      known: ['café'],
      inner: `
        <a class="here" href="#here">Turtle diets</a><p id="here"></p>
        <a class="known" href="#caf%C3%A9">Turtle cafes</a>
        <a class="unknown" href="#unknown">Turtle nothings</a>`,
    });
    expect(flagged).toEqual(['unknown']);
    expect(asked).toEqual([
      ['caf%C3%A9', 'known'],
      ['café', 'known'],
      ['unknown', 'unknown'],
    ]);
  });

  test('Duplicate IDs are looked for in the documents of fixed roots', async () => {
    const twins = (name) => `<a href="#${name}">Turtles</a>
      <p id="${name}"></p><p id="${name}" class="${name}"></p>`;
    const { flagged } = await run({
      ruleset: 'developer',
      key: 'DUPLICATE_ID',
      outer: twins('outer-twin'),
      inner: twins('inner-twin'),
    });
    expect(flagged).toEqual(['inner-twin']);
  });

  test('aria-labelledby finds labels in its own tree', async () => {
    const names = await page.evaluate(async () => {
      const { computeAccessibleName } = await import('/src/js/utils/computeAccessibleName.js');
      const host = document.createElement('div');
      host.innerHTML = '<span id="label">Page label</span><span id="page-label">Page label</span>';
      const frame = document.createElement('iframe');
      document.body.append(host, frame);
      const markup = (label) => `<span id="label">${label}</span>
        <b class="own" aria-labelledby="label"></b><b class="page" aria-labelledby="page-label"></b>`;
      frame.contentDocument.body.innerHTML = markup('Frame label');
      const shadowHost = document.createElement('div');
      host.append(shadowHost);
      const shadow = shadowHost.attachShadow({ mode: 'open' });
      shadow.innerHTML = markup('Shadow label');
      // An element that is not in a page has no tree to search.
      const detached = document.createElement('b');
      detached.setAttribute('aria-labelledby', 'page-label');
      const nameOf = (scope, selector) =>
        computeAccessibleName(scope.querySelector(selector)).trim();
      const found = {
        frame: [nameOf(frame.contentDocument, '.own'), nameOf(frame.contentDocument, '.page')],
        shadow: [nameOf(shadow, '.own'), nameOf(shadow, '.page')],
        detached: computeAccessibleName(detached).trim(),
      };
      host.remove();
      frame.remove();
      return found;
    });
    expect(names).toEqual({
      frame: ['Frame label', ''],
      shadow: ['Shadow label', ''],
      detached: 'Page label',
    });
  });
});
