import { useRef } from "react";

/**
 * The map from the last render if it has the same entries, so a memoized component given it
 * doesn't render again just because it was worked out again
 */
export default function useStableMap<M extends ReadonlyMap<unknown, unknown>>(map: M): M {
  const ref = useRef(map);
  const previous = ref.current;
  if (
    previous !== map &&
    !(
      previous.size === map.size &&
      [...map].every(([key, value]) => previous.has(key) && previous.get(key) === value)
    )
  ) {
    ref.current = map;
  }
  return ref.current;
}
