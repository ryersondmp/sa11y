import findShadowComponents from './find-shadow-components';
import { State } from './state';
import { store } from '../utils/utils';
import Constants from '../utils/constants';
import Elements from '../utils/elements';
import ConsoleErrors from '../interface/console-error';
import updateResults from './updateResults';
import resetCaches from './reset-caches';

// Checks/rulesets
import checkImages from '../rulesets/images';
import checkHeaders from '../rulesets/headers';
import checkLinkText from '../rulesets/link-text';
import checkContrast from '../contrast/checkContrast';
import checkLabels from '../rulesets/labels';
import checkReadability from '../rulesets/readability';
import checkEmbeddedContent from '../rulesets/embedded-content';
import checkQA from '../rulesets/quality-assurance';
import checkDeveloper from '../rulesets/developer';
import checkCustom from '../sa11y-custom-checks';
import checkPageLanguage from '../rulesets/page-language';

// ID of the check that is waiting for custom checks, if any, and its timeout.
let waitingRunId = null;
let customChecksTimeout;

const finishCustomChecks = () => {
  window.clearTimeout(customChecksTimeout);
  waitingRunId = null;
  updateResults();
};

// The page has pushed its custom checks. Two kinds of answer are ignored:
// - one that nobody is waiting for: it came after the timeout, or a newer check has started.
// - one for an earlier check, recognised by the `detail.runId` it echoes. Answers without a
//   runId cannot be told apart, and count for the current check.
const onCustomChecksResume = (event) => {
  if (waitingRunId === null || waitingRunId !== State.runId) return;
  const answeredRunId = event.detail?.runId ?? waitingRunId;
  if (Number(answeredRunId) === waitingRunId) finishCustomChecks();
};

// Asks the page for custom checks, and waits until it answers or time runs out.
function requestCustomChecks() {
  const { runId } = State;
  window.clearTimeout(customChecksTimeout);
  waitingRunId = runId;

  // Adding the same listener again has no effect, so there is only ever one.
  document.addEventListener('sa11y-resume', onCustomChecksResume);
  customChecksTimeout = window.setTimeout(() => {
    if (State.runId !== runId) return;
    finishCustomChecks();
    throw Error('Sa11y: No custom checks were returned.');
  }, State.option.delayCustomCheck);
  window.setTimeout(() => {
    if (State.runId !== runId) return;
    document.dispatchEvent(new CustomEvent('sa11y-custom-checks', { detail: { runId } }));
  }, 0);
}

/* *********************************************************** */
/*  Check All: Where all the magic happens.                    */
/* *********************************************************** */
export default async function checkAll(
  desiredRoot = State.option.checkRoot,
  desiredReadabilityRoot = State.option.readabilityRoot,
  fixedRoots = State.option.fixedRoots,
) {
  try {
    State.start = performance.now();

    // Number this check, so that async steps can tell if a newer one has replaced it.
    State.runId += 1;
    const { runId } = State;

    // Start from empty caches. Not every caller runs resetAll first (headless re-checks, SPA
    // route changes with the panel closed), and cached results go stale when the page changes.
    resetCaches();

    // Initialize root areas to check.
    Constants.initializeRoot(desiredRoot, desiredReadabilityRoot, fixedRoots);

    // Find all web components on the page.
    findShadowComponents();

    // Find and cache elements.
    Elements.initializeElements();

    // Ruleset checks.
    checkHeaders();
    checkLinkText();
    checkImages();
    checkLabels();
    checkQA();
    checkDeveloper();
    checkEmbeddedContent();
    checkContrast();
    if (State.option.readabilityPlugin || store.getItem('sa11y-readability') === 'On') {
      checkReadability();
    }
    await checkPageLanguage();
    if (State.runId !== runId) return;

    /* Custom checks */
    if (State.option.customChecks === true) {
      // Option 1: Provide via sa11y-custom-checks.js
      checkCustom();
    } else if (typeof State.option.customChecks === 'object') {
      // Option 2: Provide as an object when instantiated.
      State.results.push(...State.option.customChecks);
    } else if (State.option.customChecks === 'listen') {
      // Option 3: Provide via event listener. Yoinked from Editoria11y!
      requestCustomChecks();
      return;
    }

    // No custom checks to wait for.
    updateResults();
  } catch (error) {
    const consoleErrors = new ConsoleErrors(error);
    document.body.appendChild(consoleErrors);
    throw error;
  }
}
