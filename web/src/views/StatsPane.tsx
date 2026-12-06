import { useEffect, useState } from "react";
import { api } from "../api";
import { OneRMChart } from "../components/OneRMChart";

interface MonthlyStat {
  month: string;
  session_count: number;
  pt_count: number;
  group_count: number;
  total_capacity_kg: number;
  _empty?: boolean;
}

interface BodyLoadStat {
  body_part: string;
  high_cnt: number;
  mid_cnt: number;
  low_cnt: number;
  total: number;
}

interface MuscleStat {
  name: string;
  n: number;
}

interface GrowthItem {
  motion_id: number;
  motion_name: string;
  first_kg: number;
  peak_kg: number;
  delta_kg: number;
  days: number;
}

interface HotMotionItem {
  motion_name: string;
  days: number;
  total_sets: number;
  total_capacity_kg: number;
  peak_kg: number | null;
  score: number;
}

interface TopClassItem {
  class_name: string;
  n: number;
}

interface TopTrainerItem {
  trainer: string;
  n: number;
  pt_count: number;
  group_count: number;
  first_date: string;
  last_date: string;
}

export default function StatsPane() {
  const [monthly, setMonthly] = useState<MonthlyStat[]>([]);
  const [body, setBody] = useState<BodyLoadStat[]>([]);
  const [muscles, setMuscles] = useState<MuscleStat[]>([]);
  const [growth, setGrowth] = useState<{ upper: GrowthItem[]; lower: GrowthItem[] }>({ upper: [], lower: [] });
  const [hot, setHot] = useState<{ upper: HotMotionItem[]; lower: HotMotionItem[] }>({ upper: [], lower: [] });
  const [classes, setClasses] = useState<TopClassItem[]>([]);
  const [trainers, setTrainers] = useState<TopTrainerItem[]>([]);
  const [selected1RMId, setSelected1RMId] = useState<number | null>(null);

  useEffect(() => {
    api<{ items: MonthlyStat[] }>("/api/stats/monthly").then((d) => setMonthly(d.items || [])).catch(() => {});
    api<{ items: BodyLoadStat[] }>("/api/stats/body-part").then((d) => setBody(d.items || [])).catch(() => {});
    api<{ muscles: MuscleStat[] }>("/api/muscles").then((d) => setMuscles(d.muscles || [])).catch(() => {});
    api<{ upper: GrowthItem[]; lower: GrowthItem[] }>("/api/stats/strength-growth")
      .then((d) => setGrowth({ upper: d.upper || [], lower: d.lower || [] })).catch(() => {});
    api<{ upper: HotMotionItem[]; lower: HotMotionItem[] }>("/api/stats/hot-motions")
      .then((d) => setHot({ upper: d.upper || [], lower: d.lower || [] })).catch(() => {});
    api<{ items: TopClassItem[] }>("/api/stats/top-classes").then((d) => setClasses(d.items || [])).catch(() => {});
    api<{ items: TopTrainerItem[] }>("/api/stats/top-trainers").then((d) => setTrainers(d.items || [])).catch(() => {});
  }, []);

  const totalSessions = monthly.reduce((s, m) => s + (m.session_count || 0), 0);
  const totalPT = monthly.reduce((s, m) => s + (m.pt_count || 0), 0);
  const totalGroup = monthly.reduce((s, m) => s + (m.group_count || 0), 0);
  const totalCap = monthly.reduce((s, m) => s + (m.total_capacity_kg || 0), 0);

  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthlyMap = new Map<string, MonthlyStat>(monthly.map((m) => [m.month, m]));
  const recentM: MonthlyStat[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const row = monthlyMap.get(key);
    recentM.push(
      row
        ? { ...row, _empty: false }
        : { month: key, session_count: 0, pt_count: 0, group_count: 0, total_capacity_kg: 0, _empty: true },
    );
  }
  const maxCount = Math.max(...recentM.map((m) => m.session_count || 0), 1);
  const maxBodyLoad = Math.max(...body.map((x) => x.total), 1);
  const maxMuscleCount = muscles[0]?.n || 1;
  const maxClassCount = classes[0]?.n || 1;
  const maxTrainerCount = trainers[0]?.n || 1;

  return (
    <>
      <div className="hero">
        <div className="lab">TOTAL VOLUME · 累计训练容量</div>
        <div className="big num">{(totalCap / 1000).toFixed(1)}<small>t</small></div>
        <p style={{ marginTop: 8, fontSize: 12, color: "var(--text-3)" }}>生涯全景 · 所有训练数据回顾</p>
      </div>

      <div className="statstrip">
        <div><div className="k">总次数</div><div className="v">{totalSessions}</div></div>
        <div><div className="k">私教</div><div className="v">{totalPT}</div></div>
        <div><div className="k">团课</div><div className="v">{totalGroup}</div></div>
      </div>

      <div className="slabel">近 12 个月 MONTHLY</div>
      <div className="chart">
        <div className="chart-row">
          {recentM.map((m) => {
            const heightPct = m._empty ? 100 : Math.max(6, (m.session_count / maxCount) * 100);
            return (
              <div
                key={m.month}
                className={`bar ${m.month === currentMonth ? "now" : ""} ${m._empty ? "empty" : ""}`}
                style={{ height: `${heightPct}%` }}
                title={m._empty ? `${m.month} · 无训练` : `${m.month} · ${m.session_count} 次`}
              />
            );
          })}
        </div>
        <div className="axis">
          {recentM.map((m, i) => (
            <span key={m.month} className={i % 3 !== 0 && i !== recentM.length - 1 ? "hid" : ""}>
              {i === recentM.length - 1 ? "今" : m.month.slice(5)}
            </span>
          ))}
        </div>
      </div>

      <div className="slabel">部位负荷 BODY LOAD</div>
      {body.slice(0, 12).map((b) => (
        <div key={b.body_part} className="hbar-row">
          <span className="hbar-name">{b.body_part}</span>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(b.high_cnt / maxBodyLoad) * 100}%` }} title={`high ${b.high_cnt}`} />
            <div className="hbar-fill mid" style={{ width: `${(b.mid_cnt / maxBodyLoad) * 100}%` }} title={`mid ${b.mid_cnt}`} />
            <div className="hbar-fill low" style={{ width: `${(b.low_cnt / maxBodyLoad) * 100}%` }} title={`low ${b.low_cnt}`} />
          </div>
          <span className="hbar-num">{b.total}</span>
        </div>
      ))}

      <div className="slabel">练过的肌群 MUSCLES</div>
      {muscles.slice(0, 15).map((m) => (
        <div key={m.name} className="hbar-row">
          <span className="hbar-name">{m.name}</span>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(m.n / maxMuscleCount) * 100}%` }} />
          </div>
          <span className="hbar-num">{m.n}</span>
        </div>
      ))}

      <div className="slabel">估算 1RM 曲线 ESTIMATED 1RM</div>
      <div className="growth-sub">Epley 公式估算单次最大重量（实线）· 实际最大负重（虚线）</div>
      <OneRMChart selectedMotionId={selected1RMId} onSelectMotion={setSelected1RMId} />

      {(growth.upper.length > 0 || growth.lower.length > 0) && (
        <>
          <div className="slabel">力量增长 STRENGTH GROWTH</div>
          <div className="growth-sub">同动作历史首次 → 峰值对比 · 点击查看 1RM 曲线</div>
          {(["upper", "lower"] as const).map((zone) => {
            const list = growth[zone];
            if (list.length === 0) return null;
            const maxDelta = Math.max(...list.map((g) => g.delta_kg), 1);
            return (
              <div key={zone} className="zone-block">
                <div className="zone-title">
                  <span className={`zone-dot ${zone}`} />
                  {zone === "upper" ? "上肢 UPPER BODY" : "下肢 LOWER BODY"}
                </div>
                {list.map((g) => (
                  <div
                    key={g.motion_id}
                    className="growth-row"
                    style={{ cursor: "pointer" }}
                    onClick={() => setSelected1RMId(g.motion_id)}
                  >
                    <div className="growth-head">
                      <span className="growth-name">{g.motion_name}</span>
                      <span className="growth-delta num">+{g.delta_kg}<em>kg</em></span>
                    </div>
                    <div className="growth-track">
                      <div className="growth-fill" style={{ width: `${(g.delta_kg / maxDelta) * 100}%` }} />
                    </div>
                    <div className="growth-meta num">
                      {g.first_kg}kg → {g.peak_kg}kg · {g.days} 次训练
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {(hot.upper.length > 0 || hot.lower.length > 0) && (
        <>
          <div className="slabel">最近半年热门 HOT MOTIONS</div>
          <div className="growth-sub">按训练容量 · 频次综合排序</div>
          {(["upper", "lower"] as const).map((zone) => {
            const list = hot[zone];
            if (list.length === 0) return null;
            const maxScore = list[0]?.score || 100;
            return (
              <div key={zone} className="zone-block">
                <div className="zone-title">
                  <span className={`zone-dot ${zone}`} />
                  {zone === "upper" ? "上肢 UPPER BODY" : "下肢 LOWER BODY"}
                </div>
                {list.map((h, idx) => (
                  <div key={h.motion_name} className="hot-row">
                    <span className="hot-rank num">{idx + 1}</span>
                    <div className="hot-body">
                      <div className="hot-name">{h.motion_name}</div>
                      <div className="hot-track">
                        <div className="hot-fill" style={{ width: `${(h.score / maxScore) * 100}%` }} />
                      </div>
                      <div className="hot-meta num">
                        {h.days} 天 · {h.total_sets} 组
                        {h.total_capacity_kg > 0 && ` · ${(h.total_capacity_kg / 1000).toFixed(1)}t`}
                        {h.peak_kg && ` · 峰值 ${h.peak_kg}kg`}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {classes.length > 0 && (
        <>
          <div className="slabel">训练地图 TOP CLASSES</div>
          <div className="growth-sub">最爱的 5 节团课</div>
          {classes.map((c, idx) => (
            <div key={c.class_name} className="klass-row">
              <span className="klass-rank num">#{idx + 1}</span>
              <div className="klass-body">
                <div className="klass-name">{c.class_name}</div>
                <div className="klass-track">
                  <div className="klass-fill" style={{ width: `${(c.n / maxClassCount) * 100}%` }} />
                </div>
              </div>
              <span className="klass-n num">{c.n}<em>次</em></span>
            </div>
          ))}
        </>
      )}

      {trainers.length > 0 && (
        <>
          <div className="slabel">常跟教练 TOP TRAINERS</div>
          <div className="growth-sub">带你练得最多的 5 位教练</div>
          {trainers.map((t, idx) => (
            <div key={t.trainer} className="klass-row">
              <span className="klass-rank num">#{idx + 1}</span>
              <div className="klass-body">
                <div className="klass-name">
                  {t.trainer}
                  <span className="trainer-type num">
                    {t.pt_count > 0 && `私教×${t.pt_count}`}
                    {t.pt_count > 0 && t.group_count > 0 && " · "}
                    {t.group_count > 0 && `团课×${t.group_count}`}
                  </span>
                </div>
                <div className="klass-track">
                  <div className="klass-fill trainer" style={{ width: `${(t.n / maxTrainerCount) * 100}%` }} />
                </div>
                <div className="trainer-meta num">
                  {t.first_date} → {t.last_date}
                </div>
              </div>
              <span className="klass-n num">{t.n}<em>次</em></span>
            </div>
          ))}
        </>
      )}

      <div style={{ height: 20 }} />
    </>
  );
}
