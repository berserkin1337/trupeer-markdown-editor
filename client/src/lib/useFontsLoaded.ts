import { useEffect, useState } from 'react';

/**
 * Re-renders when fonts finish loading, and returns a number that changes each time. A canvas draws
 * with a fallback font until then and, unlike the page, does not update by itself.
 */
export function useFontsLoaded(): number {
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    const onLoaded = () => setLoads((count) => count + 1);
    document.fonts.addEventListener('loadingdone', onLoaded);
    return () => document.fonts.removeEventListener('loadingdone', onLoaded);
  }, []);
  return loads;
}
