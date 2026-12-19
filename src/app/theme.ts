import { createTheme, alpha } from "@mui/material/styles";
import type { TypographyOptions } from "@mui/material/styles/createTypography";
import "@fontsource/cinzel/600.css";

const fontFamily = "Prompt";
/** A serif in the spirit of ELDEN RING's titles, for headings */
const headingFontFamily = `Cinzel, Georgia, serif`;

const fontDefinition = [
  {
    fontFamily,
    fontStyle: "normal",
    fontWeight: 500,
    fontDisplay: "swap",
    src: `url(/prompt-v10-latin-medium.woff2) format("woff2")`,
  },
];

/** Black and gold */
export const colors = {
  background: "#0a0908",
  /** Panels, and the chart surface (its palette is validated against this) */
  surface: "#14120f",
  /** Raised surfaces like tooltips */
  surfaceRaised: "#201c16",
  gold: "#c9a45c",
  goldLight: "#e3c789",
  goldDark: "#8a6d34",
  /** Panel borders and dividers */
  border: alpha("#c9a45c", 0.22),
  text: "#ece4d3",
  textSecondary: "#a89c84",
};

/**
 * A bar color per stat, for charts that show which stat a level raised. Checked in protanopia,
 * deuteranopia and tritanopia simulation at the bars' 55% opacity: lightness keeps Dex and Arc apart.
 */
export const statColors = {
  str: "#e07020",
  dex: "#80e8b0",
  int: "#4a8fe7",
  fai: "#f0e050",
  arc: "#b02848",
} as const;

/**
 * A color per damage type, for the hits timeline's stacked bars (by AttackPowerType: physical,
 * magic, fire, lightning, holy). Physical and holy are kept apart by lightness, as are the yellows.
 */
export const damageTypeColors: Readonly<Record<number, string>> = {
  0: "#9a9488",
  1: "#5b8fe0",
  2: "#e0703a",
  3: "#e8cf3a",
  4: "#f6efd9",
};

/** statColors as text on tooltips: Arc's bar crimson is too dark to read (2.6:1), so lightened to 5.2:1 */
export const statTextColors = { ...statColors, arc: "#e8607c" } as const;

const typography: TypographyOptions = {
  fontFamily: `${fontFamily}, sans-serif`,
  h1: {
    fontFamily: headingFontFamily,
    fontWeight: 600,
    letterSpacing: "0.04em",
    color: colors.goldLight,
    fontSize: "1.375rem",
    "@media (min-width: 600px)": {
      fontSize: "1.75rem",
    },
  },
  h6: {
    fontFamily: headingFontFamily,
    fontWeight: 600,
    letterSpacing: "0.03em",
    color: colors.goldLight,
  },
  button: {
    textTransform: "none",
  },
  overline: {
    textTransform: "none",
  },
  fontWeightLight: 500,
  fontWeightRegular: 500,
  fontWeightMedium: 500,
  fontWeightBold: 500,
};

export default createTheme({
  palette: {
    mode: "dark",
    divider: colors.border,
    text: {
      primary: colors.text,
      secondary: colors.textSecondary,
    },
    primary: {
      main: colors.gold,
      light: colors.goldLight,
      dark: colors.goldDark,
    },
    secondary: {
      main: "#9c7a4a",
    },
    background: {
      paper: colors.surface,
      default: colors.background,
    },
  },
  typography,
  components: {
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: "none",
          border: `1px solid ${colors.border}`,
        },
      },
    },
    MuiTooltip: {
      // On touch devices, shown on a tap rather than a long press, for long enough to read
      defaultProps: {
        enterTouchDelay: 0,
        leaveTouchDelay: 4000,
      },
      styleOverrides: {
        tooltip: {
          backgroundColor: colors.surfaceRaised,
          border: `1px solid ${colors.border}`,
          color: colors.text,
        },
      },
    },
    MuiCssBaseline: {
      styleOverrides: {
        "@font-face": fontDefinition,
        body: {
          minHeight: "100vh",
          // A faint warm glow at the top, fading to black
          backgroundImage: `radial-gradient(
            ellipse at 50% -10%,
            ${alpha("#5a4523", 0.35)} 0%,
            ${alpha("#5a4523", 0.08)} 40%,
            ${alpha("#5a4523", 0)} 70%
          )`,
          backgroundAttachment: "fixed",
        },
        // Dim gold scrollbars on a dark track (the results table's sideways one, and the page's)
        "*": {
          scrollbarColor: `${alpha(colors.gold, 0.4)} ${colors.surface}`,
        },
        // Focusable charts (timeline, leveling graph): no focus ring; the tooltip
        // they open on focus already shows it
        "svg[tabindex]:focus": { outline: "none" },
        "::selection": {
          backgroundColor: colors.gold,
          color: colors.background,
        },
      },
    },
  },
});
