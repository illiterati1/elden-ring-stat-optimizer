import {
  cloneElement,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type Ref,
} from "react";
import { Tooltip, type TooltipProps } from "@mui/material";
import { useForkRef } from "@mui/material/utils";

/**
 * MUI's Tooltip, mounted only once its child is first hovered or focused: a results table has
 * thousands of tooltips, and mounting them all made each render of its rows about twice as slow.
 * Until then, the child gets the accessible name the tooltip would give it.
 *
 * Mounting the tooltip mounts its child again, so the hover is passed on to the new child, and
 * focus moved to it.
 */
export default function LazyTooltip(props: TooltipProps) {
  const { children, title, describeChild } = props;
  const [activation, setActivation] = useState<"hover" | "focus" | null>(null);
  const [open, setOpen] = useState(false);
  // Where the focus was in the child that was replaced: child indexes from the child down
  const focusPath = useRef<number[]>([]);
  const childRef = useRef<Element>(null);
  const ref = useForkRef(childRef, (children as { ref?: Ref<Element> }).ref);

  useEffect(() => {
    const element = childRef.current;
    if (!activation || !element) return;
    if (activation === "hover") {
      // (unless the pointer has already moved on)
      if (element.matches(":hover")) {
        element.dispatchEvent(new globalThis.MouseEvent("mouseover", { bubbles: true }));
      }
    } else if (document.activeElement === document.body) {
      // (unless the focus has already moved on)
      const focused = focusPath.current.reduce<Element | undefined>(
        (parent, i) => parent?.children[i],
        element,
      );
      if (focused instanceof HTMLElement) {
        focused.focus({ preventScroll: true });
        // (programmatic focus doesn't show, so the tooltip wouldn't open on it)
        setOpen(true);
      }
    }
  }, [activation]);

  if (activation) {
    return (
      <Tooltip
        {...props}
        ref={ref}
        open={open}
        onOpen={(event) => {
          setOpen(true);
          props.onOpen?.(event);
        }}
        onClose={(event) => {
          setOpen(false);
          props.onClose?.(event);
        }}
      />
    );
  }
  return cloneElement(children, {
    ...(!describeChild && typeof title === "string" && { "aria-label": title }),
    ...children.props,
    ref,
    onMouseOver: (event: MouseEvent) => {
      children.props.onMouseOver?.(event);
      setActivation("hover");
    },
    onFocus: (event: FocusEvent) => {
      children.props.onFocus?.(event);
      // Only focus from the keyboard opens a tooltip. Focus from a click would mount it between
      // the press and the release, so the click would be lost.
      if (!event.target.matches(":focus-visible")) return;
      const path = [];
      for (let node = event.target; node !== event.currentTarget; node = node.parentElement!) {
        path.unshift([...node.parentElement!.children].indexOf(node));
      }
      focusPath.current = path;
      setActivation("focus");
    },
  });
}
