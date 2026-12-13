import { memo } from "react";
import { Box, ButtonBase, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { colors } from "./theme.ts";
import type { Segment } from "./assumptions.ts";
import type { SectionId } from "./Section.tsx";

interface Props {
  sentences: Segment[][];
  /** Opens a panel (the settings drawer first, on touch devices) */
  onOpen: (section: SectionId) => void;
}

/**
 * What applies to every row but isn't in the table, in plain prose: each value opens the panel
 * that sets it
 */
function Assumptions({ sentences, onOpen }: Props) {
  return (
    <Typography variant="body2" color="text.secondary" px={2}>
      {sentences.map((sentence, i) => (
        <span key={i}>
          {i > 0 && " "}
          {sentence.map((segment, j) =>
            segment.section ? (
              <ButtonBase
                key={j}
                component="button"
                type="button"
                title={segment.title}
                aria-label={`${segment.text}. ${segment.title}`}
                onClick={() => onOpen(segment.section!)}
                sx={{
                  display: "inline",
                  font: "inherit",
                  color: colors.goldLight,
                  borderRadius: "2px",
                  verticalAlign: "baseline",
                  textAlign: "inherit",
                  "&:hover, &:focus-visible": { backgroundColor: alpha(colors.gold, 0.12) },
                  "&:focus-visible": { outline: `2px solid ${colors.gold}`, outlineOffset: 1 },
                }}
              >
                {segment.text}
              </ButtonBase>
            ) : (
              <Box key={j} component="span">
                {segment.text}
              </Box>
            ),
          )}
        </span>
      ))}
    </Typography>
  );
}

export default memo(Assumptions);
