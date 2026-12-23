import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./deck.css";
import { AdminApp } from "./pages/AdminApp";
import { Presenter } from "./pages/Presenter";
import { Audience } from "./pages/Audience";

function Router() {
  const path = location.pathname;
  // 聴衆: ログイン不要。オープニングも出さず、すぐ回答できるようにする
  const join = path.match(/^\/j\/(\d{6})$/);
  if (join) return <Audience code={join[1]!} />;
  // 発表者・管理: 管理者ログインが必要
  const present = path.match(/^\/present\/(\d{6})$/);
  return <AdminApp presentCode={present?.[1] ?? null} renderPresenter={(code) => <Presenter code={code} />} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Router />
  </StrictMode>,
);
