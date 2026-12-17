import "./lib/former";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerBuiltinActions } from "./actions/builtin";
import "./bays";
import { App } from "./App";
import { applyZoom } from "./lib/zoom";
import { queryClient } from "./state/query";

registerBuiltinActions();
void applyZoom();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
