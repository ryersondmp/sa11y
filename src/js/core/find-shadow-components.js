import styles from '../../css/global-utilities.css?inline';
import Constants from '../utils/constants';
import { State } from './state';

/* ************************************************************ */
/*  Auto-detect shadow DOM or process provided web components.  */
/* ************************************************************ */
const addStyleUtilities = (component) => {
  const CSSUtils = component.shadowRoot.querySelectorAll('.sa11y-css-utilities');
  if (CSSUtils.length === 0) {
    const style = document.createElement('style');
    style.setAttribute('class', 'sa11y-css-utilities');
    style.textContent = styles;
    component.shadowRoot.appendChild(style);
  }
};

export default function findShadowComponents() {
  const { autoDetectShadowComponents, shadowComponents, fixedRoots } = State.option;
  if (!autoDetectShadowComponents && !shadowComponents) return;

  // Auto-detect searches every root. Provided components can be anywhere on the page, or in fixed
  // roots, which may be inside iframes.
  const roots = [Constants.Root.areaToCheck].flat().filter(Boolean);
  let scopes;
  if (autoDetectShadowComponents) {
    scopes = roots.length ? roots : [document.body];
  } else {
    scopes = [document, fixedRoots].flat().filter(Boolean);
  }

  // Leave out ignored containers here: selectors for their content do not reach into shadow roots.
  const ignore = [...Constants.Exclusions.Container, ...Constants.Exclusions.Sa11yElements];
  const hosts = autoDetectShadowComponents ? '*' : `:is(${shadowComponents})`;
  const selector = `${hosts}:not(${ignore.join(', ')})`;

  // Mark open shadow roots & inject CSS utilities into them.
  scopes.forEach((scope) => {
    scope.querySelectorAll(selector).forEach((component) => {
      // Provided components may not have a shadow root (yet), or it may be closed.
      if (!component.shadowRoot) return;
      component.setAttribute('data-sa11y-has-shadow-root', '');
      addStyleUtilities(component);
    });
  });
}
