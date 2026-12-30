import { JevSetupProvider } from "./components/JevSetup";
import { ReadingProvider } from "./components/ReadingMode";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./workspace.css";
import "./navigation.css";
import "./discovery.css";
import "./portfolio.css";

document.documentElement.dataset.stockscopeVersion = "0.7.2";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ReadingProvider><JevSetupProvider><App /></JevSetupProvider></ReadingProvider>
  </React.StrictMode>,
);
