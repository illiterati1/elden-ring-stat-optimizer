import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box, ButtonBase, Collapse, Paper, Typography } from "@mui/material";

export type SectionId = "character" | "limits" | "weapon" | "timing" | "buffs" | "enemy";

const openEvent = "open-section";

/** Expands a panel, scrolls it into view, and focuses its title */
export function openSection(id: SectionId) {
  window.dispatchEvent(new CustomEvent(openEvent, { detail: id }));
}

interface Props {
  /** Identifies the panel, to remember whether it's collapsed */
  id: SectionId;
  title: ReactNode;
  /** Shown beside the title, even while the panel is collapsed */
  action?: ReactNode;
  /** A "?" button after the title, for a note about the panel */
  info?: ReactNode;
  /** Shown under the title, even while the panel is collapsed */
  status?: ReactNode;
  children?: ReactNode;
}

const storageKey = (id: string) => `section:${id}:collapsed`;

/** @returns whether the panel was left collapsed, remembered in this browser */
function readCollapsed(id: string) {
  try {
    return localStorage.getItem(storageKey(id)) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(id: string, collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(storageKey(id), "1");
    else localStorage.removeItem(storageKey(id));
  } catch {
    // Storage may be unavailable (e.g. private browsing); it just won't be remembered
  }
}

/**
 * A titled panel grouping related settings, which collapses to its title when the title is clicked
 */
export default function Section({ id, title, action, info, status, children }: Props) {
  const [collapsed, setCollapsed] = useState(() => readCollapsed(id));
  const paper = useRef<HTMLDivElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const collapsedNow = useRef(collapsed);
  collapsedNow.current = collapsed;
  // Set while it expands because it was asked to open: it's scrolled to once it has
  const scrollWhenOpen = useRef(false);
  const scrollTo = () => {
    scrollWhenOpen.current = false;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    paper.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    titleButton.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const onOpen = (evt: Event) => {
      if ((evt as CustomEvent<SectionId>).detail !== id) return;
      if (collapsedNow.current) {
        scrollWhenOpen.current = true;
        setCollapsed(false);
        writeCollapsed(id, false);
      } else {
        scrollTo();
      }
    };
    window.addEventListener(openEvent, onOpen);
    return () => window.removeEventListener(openEvent, onOpen);
    // (scrollTo only reads refs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const toggle = () => {
    setCollapsed(!collapsed);
    writeCollapsed(id, !collapsed);
  };
  return (
    <Paper ref={paper} sx={{ p: 2, scrollMarginTop: 16 }}>
      <Box display="flex" alignItems="center" justifyContent="space-between" columnGap={1}>
        <Box display="flex" alignItems="center" sx={{ minWidth: 0 }}>
          <ButtonBase
            ref={titleButton}
            onClick={toggle}
            aria-expanded={!collapsed}
            sx={{ borderRadius: 1, justifyContent: "flex-start", textAlign: "left" }}
          >
            <Typography component="h2" variant="h6" sx={{ fontSize: "1.0625rem" }}>
              <Box component="span" aria-hidden sx={{ display: "inline-block", width: "1em" }}>
                {collapsed ? "▸" : "▾"}
              </Box>
              {title}
            </Typography>
          </ButtonBase>
          {info}
        </Box>
        {action}
      </Box>
      {status && <Box mt={2}>{status}</Box>}
      {children && (
        <Collapse in={!collapsed} onEntered={() => scrollWhenOpen.current && scrollTo()}>
          <Box mt={2}>{children}</Box>
        </Collapse>
      )}
    </Paper>
  );
}
