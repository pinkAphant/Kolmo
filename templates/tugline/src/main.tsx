import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { game, helm } from "./game/session.js";
import "./styles.css";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
createRoot(root).render(
  <React.StrictMode>
    <App game={game} helm={helm} />
  </React.StrictMode>,
);
