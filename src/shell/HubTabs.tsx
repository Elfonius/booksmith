/**
 * Room and Notebook tab strip (North Star `app.js renderHub`). Each tab is a
 * link to its own view (`role="tab"`, the selected tab `aria-selected`); Left/Right/Home/End move focus and the tab. The tab strip
 * is above the screen body; screens give their own heading plate to the top bar.
 */

import type { KeyboardEvent, ReactNode } from 'react';

import { t } from '../i18n';
import type { Hub } from './hubs';
import type { Navigate, ViewName } from './types';
import '../styles/hubtabs.css';

/** Tab address: the current query (mock, theme, language) is kept; screen-specific parameters are not carried. */
function tabHref(view: ViewName): string {
  const query = new URLSearchParams(window.location.search);
  query.set('view', view);
  for (const key of ['type', 'tab', 'page']) query.delete(key);
  return `?${query.toString()}`;
}

export function HubTabs({
  hub,
  view,
  navigate,
}: {
  hub: Hub;
  view: ViewName;
  navigate: Navigate;
}): ReactNode {
  const move = (event: KeyboardEvent<HTMLElement>, index: number): void => {
    let target = -1;
    if (event.key === 'ArrowRight') target = (index + 1) % hub.tabs.length;
    else if (event.key === 'ArrowLeft') target = (index - 1 + hub.tabs.length) % hub.tabs.length;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = hub.tabs.length - 1;
    const next = target < 0 ? undefined : hub.tabs[target];
    if (next === undefined) return;
    event.preventDefault();
    navigate(next.view);
    document.getElementById(`bs-hub-tab-${next.view}`)?.focus();
  };

  return (
    <div className="bs-hub" data-hub={hub.key}>
      <div className="bs-hub-tabs" role="tablist" aria-label={t(hub.tabsLabel)}>
        {hub.tabs.map((tab, index) => {
          const selected = tab.view === view;
          return (
            <a
              key={tab.view}
              id={`bs-hub-tab-${tab.view}`}
              className="bs-hub-tab"
              role="tab"
              href={tabHref(tab.view)}
              data-tab={tab.view}
              aria-selected={selected ? 'true' : 'false'}
              aria-controls="bs-main"
              tabIndex={selected ? 0 : -1}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                if (!selected) navigate(tab.view);
              }}
              onKeyDown={(event) => move(event, index)}
            >
              <span>{t(tab.label)}</span>
            </a>
          );
        })}
      </div>
    </div>
  );
}
