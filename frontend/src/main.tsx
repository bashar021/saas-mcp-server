import React from "react";
import ReactDOM from "react-dom/client";
import { App as AntApp, ConfigProvider } from "antd";
import { AuthProvider } from "./auth/AuthProvider";
import { App } from "./app/App";
import "./styles/app.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider theme={{ token: { colorPrimary: "#315fba", borderRadius: 10, fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif" } }}>
      <AntApp><AuthProvider><App /></AuthProvider></AntApp>
    </ConfigProvider>
  </React.StrictMode>,
);
