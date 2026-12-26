import { forwardRef, useEffect, useRef } from "react";

// After a navigation, focus waits on <main> until the page's heading has loaded
const PageTitle = forwardRef(function PageTitle({ children }, outerRef) {
  const ref = useRef(null);
  useEffect(() => {
    if (document.activeElement?.id === "main") ref.current.focus({ preventScroll: true });
  }, []);
  const setRef = (node) => {
    ref.current = node;
    if (outerRef) outerRef.current = node;
  };
  return <h1 ref={setRef} tabIndex={-1}>{children}</h1>;
});

export default PageTitle;
