import { test, expect } from '@playwright/test';
import { waitForCheckComplete } from './unit-test-utils';

/* Unit tests for finding shadow hosts: which ones are marked, so that checks look inside them. */
const shadowHost = (tag, content) =>
  `<${tag}><template shadowrootmode="open">${content}</template></${tag}>`;
const emptyHeading = (name) => `<h2 class="${name}"></h2>`;
const duplicateIds = (name) =>
  `<a href="#${name}">Turtle twins</a><p id="${name}">One</p><p id="${name}" class="${name}">Two</p>`;

test.describe('Shadow hosts', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('sa11y-developer', 'On'));
    await page.goto('/test/pages/no-props.html');
    await waitForCheckComplete(page);
  });

  // Replaces the content of <main> and checks the page again with other options. `frame` is put
  // in an iframe in <main>. `fixedRoots` is a selector, looked up in the iframe if there is one.
  // Returns the class of each element flagged by `key`, and what is left behind after a reset.
  const check = (page, options) =>
    page.evaluate(async ({ key, html = '', frame = '', fixedRoots = '', option }) => {
      const { default: checkAll } = await import('/src/js/core/checkAll.js');
      const { resetAll } = await import('/src/js/core/resetAll.js');
      const { State, setState } = await import('/src/js/core/state.js');
      await resetAll(false);

      const main = document.querySelector('main');
      main.setHTMLUnsafe(html);
      let content = document;
      if (frame) {
        const iframe = document.createElement('iframe');
        main.append(iframe);
        content = iframe.contentDocument;
        content.body.setHTMLUnsafe(frame);
      }
      setState({
        ...option,
        ...(fixedRoots && { fixedRoots: [...content.querySelectorAll(fixedRoots)] }),
      });

      const complete = new Promise((resolve) => {
        document.addEventListener('sa11y-check-complete', resolve, { once: true });
      });
      await checkAll();
      await complete;
      const flagged = State.results
        .filter((result) => result.test === key)
        .map((result) => result.element.className)
        .sort();

      const hosts = [...content.querySelectorAll('*')].filter((el) =>
        el.localName.startsWith('turtle-'),
      );
      const count = () => ({
        marked: hosts.filter((el) => el.hasAttribute('data-sa11y-has-shadow-root')).length,
        styled: hosts.filter((el) => el.shadowRoot?.querySelector('.sa11y-css-utilities')).length,
      });
      const during = count();
      await resetAll(false);
      return { flagged, during, after: count() };
    }, options);

  const none = { marked: 0, styled: 0 };
  const one = { marked: 1, styled: 1 };

  test('A provided component without a shadow root does not stop the check', async ({ page }) => {
    const { flagged, during } = await check(page, {
      key: 'HEADING_EMPTY',
      html: `${emptyHeading('light')}<turtle-late></turtle-late>
        ${shadowHost('turtle-ready', emptyHeading('shadow'))}`,
      option: { shadowComponents: 'turtle-late, turtle-ready' },
    });
    expect(flagged).toEqual(['light', 'shadow']);
    expect(during).toEqual(one);
  });

  for (const [name, option] of [
    ['autoDetectShadowComponents', { autoDetectShadowComponents: true }],
    ['shadowComponents', { shadowComponents: 'turtle-host' }],
  ]) {
    test.describe(name, () => {
      const host = shadowHost('turtle-host', emptyHeading('shadow'));

      test('Hosts are found in every root', async ({ page }) => {
        const { flagged, during, after } = await check(page, {
          key: 'HEADING_EMPTY',
          html: `<div class="root">${host}</div><div class="root">${host}</div>`,
          option: { ...option, checkRoot: '.root' },
        });
        expect(flagged).toEqual(['shadow', 'shadow']);
        expect(during).toEqual({ marked: 2, styled: 2 });
        expect(after).toEqual(none);
      });

      test('Hosts are found in fixed roots', async ({ page }) => {
        // checkRoot does not apply to fixed roots, so it matches something else here.
        const { flagged, during, after } = await check(page, {
          key: 'HEADING_EMPTY',
          html: `<div class="fixed">${host}</div>`,
          fixedRoots: '.fixed',
          option: { ...option, checkRoot: 'footer' },
        });
        expect(flagged).toEqual(['shadow']);
        expect(during).toEqual(one);
        expect(after).toEqual(none);
      });

      test('Hosts are found in fixed roots in an iframe, and reset', async ({ page }) => {
        const { flagged, during, after } = await check(page, {
          key: 'HEADING_EMPTY',
          frame: `<div class="fixed">${host}</div>`,
          fixedRoots: '.fixed',
          option,
        });
        expect(flagged).toEqual(['shadow']);
        expect(during).toEqual(one);
        expect(after).toEqual(none);
      });

      test('Hosts in ignored containers are left alone', async ({ page }) => {
        const { flagged, during } = await check(page, {
          key: 'DUPLICATE_ID',
          html: `${shadowHost('turtle-host', duplicateIds('checked'))}
            <div class="sa11y-ignore">${shadowHost('turtle-host', duplicateIds('ignored'))}</div>`,
          option,
        });
        expect(flagged).toEqual(['checked']);
        expect(during).toEqual(one);
      });
    });
  }
});
