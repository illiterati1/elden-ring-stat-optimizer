import { useState, type ReactNode } from "react";
import { ButtonBase, Popover } from "@mui/material";
import { colors } from "./theme.ts";

interface Props {
  /** Names the button for screen readers */
  label: string;
  children: ReactNode;
}

/** A small "?" button beside a setting, opening a popover with a note about it */
export default function InfoButton({ label, children }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <ButtonBase
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(evt) => setAnchor(evt.currentTarget)}
        sx={{
          flexShrink: 0,
          width: 20,
          height: 20,
          ml: 0.75,
          borderRadius: "50%",
          border: "1px solid currentColor",
          color: "text.secondary",
          fontSize: "0.75rem",
          fontWeight: 600,
          lineHeight: 1,
          "&:hover, &:focus-visible": { color: colors.gold },
          "&:focus-visible": { outline: `2px solid ${colors.gold}`, outlineOffset: 2 },
        }}
      >
        ?
      </ButtonBase>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        PaperProps={{
          sx: {
            maxWidth: 360,
            p: 1.5,
            mt: 0.5,
            bgcolor: colors.surfaceRaised,
            typography: "body2",
          },
        }}
      >
        {children}
      </Popover>
    </>
  );
}
