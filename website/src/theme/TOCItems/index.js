import React, {useLayoutEffect, useRef, useState} from 'react';
import TOCItems from '@theme-original/TOCItems';

// The table of contents beside a page: a thin line runs along its items, and the
// stretch over the heading being read moves to the next one as the page
// scrolls. Docusaurus marks that heading's link with linkActiveClassName; this
// follows the mark. The collapsible table of a narrow screen passes no
// linkActiveClassName and is left as it is.
export default function TOCItemsWrapper(props) {
  const {linkActiveClassName} = props;
  const ref = useRef(null);
  const [indicator, setIndicator] = useState(null);
  const [line, setLine] = useState(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !linkActiveClassName) return undefined;
    // The line runs from the first link to the last, not over the padding of
    // the list around them.
    const place = () => {
      const box = root.getBoundingClientRect();
      const links = root.querySelectorAll('a');
      if (links.length) {
        const first = links[0].getBoundingClientRect();
        const last = links[links.length - 1].getBoundingClientRect();
        setLine({top: first.top - box.top, height: last.bottom - first.top});
      }
      const link = root.querySelector(`.${linkActiveClassName}`);
      if (!link) {
        setIndicator(null);
        return;
      }
      const rect = link.getBoundingClientRect();
      setIndicator({top: rect.top - box.top, height: rect.height});
    };
    place();
    const observer = new MutationObserver(place);
    observer.observe(root, {subtree: true, attributes: true, attributeFilter: ['class']});
    const resize = new ResizeObserver(place);
    resize.observe(root);
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  }, [linkActiveClassName]);

  if (!linkActiveClassName) return <TOCItems {...props} />;
  return (
    <div ref={ref} className="toc-track">
      <TOCItems {...props} />
      {line && (
        <span
          className="toc-track__line"
          aria-hidden="true"
          style={{top: line.top, height: line.height}}
        />
      )}
      <span
        className="toc-track__indicator"
        aria-hidden="true"
        style={
          indicator
            ? {transform: `translateY(${indicator.top}px)`, height: indicator.height, opacity: 1}
            : {opacity: 0}
        }
      />
    </div>
  );
}
