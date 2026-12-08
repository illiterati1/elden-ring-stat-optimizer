import React from "react";
import ReactDOM from "react-dom/client";
import { Alert, Box, CssBaseline, ThemeProvider } from "@mui/material";
import theme from "./app/theme.ts";
import { initEngine } from "./engine/engine.ts";

const root = ReactDOM.createRoot(document.getElementById("root")!);

// The app reads the game constants from the Rust engine when its modules load, so it's imported
// once the engine has started
initEngine()
  .then(() => import("./app/App.tsx"))
  .then(
    ({ default: App }) =>
      root.render(
        <React.StrictMode>
          <App />
        </React.StrictMode>,
      ),
    (error: unknown) =>
      root.render(
        <ThemeProvider theme={theme}>
          <CssBaseline />
          <Box p={2}>
            <Alert severity="error">
              Couldn't load weapon data: {error instanceof Error ? error.message : String(error)}
            </Alert>
          </Box>
        </ThemeProvider>,
      ),
  );
