import { useEffect, useId, useRef } from "react";

export default function Tabs({ label, tabs, selected, onSelect, panelRef }) {
  const base = useId();
  const refs = useRef({});
  const current = tabs.find((tab) => tab.id === selected) ?? tabs[0];

  // on a phone the row scrolls, and a tab opened from a link may be past its edge
  useEffect(() => {
    const tab = refs.current[current.id];
    const row = tab?.parentElement;
    if (row) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [current.id]);

  const onKeyDown = (event) => {
    const index = tabs.indexOf(current);
    const target = {
      ArrowRight: tabs[(index + 1) % tabs.length],
      ArrowLeft: tabs[(index - 1 + tabs.length) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    onSelect(target.id);
    refs.current[target.id].focus();
  };

  return (
    <>
      <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            ref={(node) => { refs.current[tab.id] = node; }}
            id={`${base}-${tab.id}`}
            role="tab"
            type="button"
            aria-selected={tab === current}
            aria-controls={`${base}-panel`}
            tabIndex={tab === current ? 0 : -1}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div ref={panelRef} className="tab-panel" id={`${base}-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${base}-${current.id}`}>
        {current.content}
      </div>
    </>
  );
}
