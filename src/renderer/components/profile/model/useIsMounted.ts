import { useEffect, useRef, type RefObject } from 'react';

/**
 * 返回一个在组件卸载后变为 false 的 ref，用于异步回调里避免卸载后 setState。
 */
export function useIsMounted(): RefObject<boolean> {
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return mounted;
}
