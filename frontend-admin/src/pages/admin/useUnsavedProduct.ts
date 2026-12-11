import { useContext, useEffect, useRef, type RefObject } from 'react';
import { UNSAFE_NavigationContext } from 'react-router';
import { t } from '../../i18n';

/** BrowserRouter has no data-router blocker: intercept its navigator and native history traversal. */
export function useUnsavedProduct(dirty: boolean, onDiscard: () => void, bypass: RefObject<boolean>) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const current = useRef({ dirty, onDiscard });
  current.current = { dirty, onDiscard };

  useEffect(() => {
    const allow = () => {
      if (bypass.current || !current.current.dirty) return true;
      if (!window.confirm(t('Discard unsaved product changes and leave?'))) return false;
      current.current.onDiscard();
      return true;
    };
    const push = navigator.push;
    const replace = navigator.replace;
    const go = navigator.go;
    let index: number | undefined = window.history.state?.idx;
    let reverting = false;
    navigator.push = (...args) => {
      if (allow()) { push.apply(navigator, args); index = window.history.state?.idx; }
    };
    navigator.replace = (...args) => {
      if (allow()) { replace.apply(navigator, args); index = window.history.state?.idx; }
    };
    navigator.go = (...args) => {
      // Memory history traversals have no popstate; browser traversals are confirmed below.
      if (!('index' in navigator) || allow()) go.apply(navigator, args);
    };
    const onPop = (event: PopStateEvent) => {
      const next = event.state?.idx as number | undefined;
      if (reverting) {
        reverting = false;
        event.stopImmediatePropagation();
        return;
      }
      if (next === index || allow()) {
        index = next;
        return;
      }
      if (typeof index === 'number' && typeof next === 'number') {
        reverting = true;
        event.stopImmediatePropagation();
        window.history.go(index - next);
      }
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (current.current.dirty && !bypass.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const onSignOut = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.admin-tabs__signout') && !allow()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('popstate', onPop, true);
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onSignOut, true);
    return () => {
      navigator.push = push;
      navigator.replace = replace;
      navigator.go = go;
      window.removeEventListener('popstate', onPop, true);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onSignOut, true);
    };
  }, [navigator, bypass]);
}
