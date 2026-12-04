/**
 * 统一 SVG 图标 —— 从 test.html 移植
 * 用法：<Icon name="bolt" /> 或 <Icon name="bolt" className="ic" />
 */

export type IconName =
  | "bolt" | "cal" | "grid" | "chart" | "user" | "play"
  | "star" | "trash" | "search" | "sync" | "chev" | "db"
  | "set" | "out" | "info" | "plus" | "close" | "check"
  | "arrow-up" | "arrow-down" | "arrow-left" | "arrow-right"
  | "edit" | "save" | "shield" | "flame" | "logout" | "copy" | "share";

interface Props {
  name: IconName;
  className?: string;
  size?: number;
  style?: React.CSSProperties;
}

export function Icon({ name, className = "ic", size, style }: Props) {
  const s = size ? { width: size, height: size, ...style } : style;
  return (
    <svg className={className} style={s} viewBox="0 0 24 24">
      {PATHS[name]}
    </svg>
  );
}

const PATHS: Record<IconName, JSX.Element> = {
  bolt: <path d="M13 2 3.5 13.5h7L9.5 22 19 10.5h-7L13 2Z" />,
  cal: <><rect x="3" y="4.5" width="18" height="17" rx="3" /><path d="M16 2.5v4M8 2.5v4M3 10h18" /></>,
  grid: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  chart: <><path d="M3.5 3v17.5H21" /><path d="M7.5 14.5l4-5 3.5 3 5.5-7" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5c.8-3.8 4-5.5 7.5-5.5s6.7 1.7 7.5 5.5" /></>,
  play: <path d="M8 5.5v13l11-6.5-11-6.5Z" />,
  star: <path d="m12 3 2.7 5.7 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3 1.2-6.2L3 9.5l6.3-.8L12 3Z" />,
  trash: <path d="M4 6.5h16M9 6.5V4.8c0-.7.6-1.3 1.3-1.3h3.4c.7 0 1.3.6 1.3 1.3v1.7M6 6.5l1 13.2c.1.8.7 1.3 1.5 1.3h7c.8 0 1.4-.5 1.5-1.3l1-13.2" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20.5 20.5-4.9-4.9" /></>,
  sync: <><path d="M20.5 4.5v5.5H15" /><path d="M19.8 15a8.2 8.2 0 1 1-1.9-8.5l2.6 3" /></>,
  chev: <path d="m9 6 6 6-6 6" />,
  db: <path d="M6.8 5.5v13M17.2 5.5v13M3 8.5v7M21 8.5v7M6.8 12h10.4" />,
  set: <><path d="M4 8h10M18 8h2M4 16h4M12 16h8" /><circle cx="16" cy="8" r="2" /><circle cx="10" cy="16" r="2" /></>,
  out: <><path d="M12 3v11M8 7l4-4 4 4" /><path d="M5 12v7.5c0 .8.7 1.5 1.5 1.5h11c.8 0 1.5-.7 1.5-1.5V12" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="m5 12 5 5L20 7" />,
  "arrow-up": <path d="M12 19V5M6 11l6-6 6 6" />,
  "arrow-down": <path d="M12 5v14M6 13l6 6 6-6" />,
  "arrow-left": <path d="M19 12H5M11 6l-6 6 6 6" />,
  "arrow-right": <path d="M5 12h14M13 6l6 6-6 6" />,
  edit: <path d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />,
  save: <><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" /><path d="M17 21v-8H7v8M7 3v5h8" /></>,
  shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  flame: <path d="M8.5 14.5A2.5 2.5 0 0011 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 11-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 002.5 2.5z" />,
  logout: <><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></>,
  copy: <><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 012-2h10" /></>,
  share: <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="M8.6 10.5l6.8-4M8.6 13.5l6.8 4" /></>,
};
