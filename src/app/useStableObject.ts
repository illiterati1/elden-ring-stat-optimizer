import { useRef } from "react";

/**
 * The object from the last render if each of its values is the same, so what's worked out from it
 * can be memoized on it alone (instead of listing every value as a dependency)
 */
export default function useStableObject<T extends object>(object: T): T {
  const ref = useRef(object);
  const previous = ref.current as Record<string, unknown>;
  const keys = Object.keys(object);
  if (
    previous !== object &&
    !(
      keys.length === Object.keys(previous).length &&
      keys.every((key) => previous[key] === (object as Record<string, unknown>)[key])
    )
  ) {
    ref.current = object;
  }
  return ref.current;
}
