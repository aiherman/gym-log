import SessionsView from "./Sessions";
import SmcBindView from "./SmcBind";
import StatsPane from "./StatsPane";

/** Data Tab：统计 / 历史 / 同步 三合一，通过顶部 seg 切换 */
export default function DataView({
  pane,
  onSwitchPane,
}: {
  pane: string;
  onSwitchPane: (p: string) => void;
}) {
  const active = ["stats", "hist", "sync"].includes(pane) ? pane : "stats";

  return (
    <>
      <div className="seg">
        <button className={active === "stats" ? "on" : ""} onClick={() => onSwitchPane("stats")}>统计</button>
        <button className={active === "hist" ? "on" : ""} onClick={() => onSwitchPane("hist")}>历史</button>
        <button className={active === "sync" ? "on" : ""} onClick={() => onSwitchPane("sync")}>同步</button>
      </div>

      <div className="pane">
        {active === "stats" && <StatsPane />}
        {active === "hist" && <SessionsView />}
        {active === "sync" && <SmcBindView embedded />}
      </div>
    </>
  );
}
