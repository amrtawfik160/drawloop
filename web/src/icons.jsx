const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" };

function Svg({ size = 16, children }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" {...stroke}>
      {children}
    </svg>
  );
}

export const ChatIcon = () => (
  <Svg>
    <path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 13V6A1.5 1.5 0 0 1 4 4.5Z" />
  </Svg>
);

export const CloseIcon = ({ size }) => (
  <Svg size={size}>
    <path d="M5 5l10 10M15 5L5 15" />
  </Svg>
);

export const NoteIcon = () => (
  <Svg size={14}>
    <path d="M4 15.5l1-3.5 8-8 2.5 2.5-8 8-3.5 1ZM11.5 5.5 14 8" />
  </Svg>
);

export const SendIcon = () => (
  <Svg size={15}>
    <path d="M3.5 10h11M10.5 5.5 15 10l-4.5 4.5" />
  </Svg>
);

export const EyeIcon = () => (
  <Svg size={15}>
    <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z" />
    <circle cx="10" cy="10" r="2.3" />
  </Svg>
);

export const CopyIcon = () => (
  <Svg size={14}>
    <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
    <path d="M13 4.5H5.5a2 2 0 0 0-2 2V13" />
  </Svg>
);

/** The agent's mark: a pencil stroke, the tool it shares with the user. */
export const AgentMark = () => (
  <span className="dl-avatar" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="13" height="13" {...stroke} strokeWidth="1.9">
      <path d="M3.5 13.5c2.5-6 4.5-6 5.5-2s3 4 7.5-4.5" />
    </svg>
  </span>
);

const SHAPES = {
  rectangle: <rect x="3" y="5" width="14" height="10" rx="2.5" />,
  ellipse: <ellipse cx="10" cy="10" rx="7.5" ry="5.5" />,
  diamond: <path d="M10 3.5 17 10l-7 6.5L3 10Z" />,
  arrow: <path d="M3.5 10h12M11.5 6l4 4-4 4" />,
  line: <path d="M3.5 14 16.5 6" />,
  text: <path d="M5 5.5h10M10 5.5v10" />,
  frame: <path d="M6 2.5v15M14 2.5v15M2.5 6h15M2.5 14h15" />,
  iframe: <path d="M7 6.5 3.5 10 7 13.5M13 6.5l3.5 3.5-3.5 3.5" />,
  freedraw: <path d="M3 12c2-6 4-6 5-1.5s3 3 4-1 3-4 5 .5" />,
  icon: <path d="M10 3.5l1.9 4 4.4.5-3.3 3 .9 4.3-3.9-2.2-3.9 2.2.9-4.3-3.3-3 4.4-.5Z" />,
  chart: <path d="M3.5 16.5h13M5.5 16.5v-5M10 16.5v-10M14.5 16.5v-7" />,
  image: (
    <>
      <rect x="3" y="4.5" width="14" height="11" rx="2" />
      <path d="m5.5 13 3-3 2.5 2.5 2-2 2.5 2.5" />
    </>
  ),
};

/** A small drawing of an element's type, so a chip reads as "this shape" before its label is read. */
export function ShapeGlyph({ type }) {
  return <Svg size={14}>{SHAPES[type] ?? SHAPES.rectangle}</Svg>;
}

export const CollapseIcon = () => (
  <Svg>
    <rect x="2.5" y="4" width="15" height="12" rx="2.5" />
    <path d="M12.5 4v12M6.5 8l2 2-2 2" />
  </Svg>
);

export const ExpandIcon = () => (
  <Svg>
    <rect x="2.5" y="4" width="15" height="12" rx="2.5" />
    <path d="M12.5 4v12M8.5 8l-2 2 2 2" />
  </Svg>
);

export const MoreIcon = () => (
  <Svg>
    <path d="M5 10h.01M10 10h.01M15 10h.01" strokeWidth="2.4" />
  </Svg>
);

export const ImageIcon = () => (
  <Svg>
    <rect x="3" y="4" width="14" height="12" rx="2.5" />
    <path d="m5.5 13.5 3-3 2.5 2.5 2-2 2 2" />
    <circle cx="7.5" cy="8" r="1" />
  </Svg>
);

export const WarningIcon = () => (
  <Svg>
    <path d="M10 3.5 17.5 16h-15ZM10 8.5v3.5M10 14h.01" />
  </Svg>
);

export const HistoryIcon = () => (
  <Svg>
    <path d="M3.5 10a6.5 6.5 0 1 0 2-4.7L3.5 7.2M3.5 4v3.2h3.2M10 6.5V10l2.5 1.5" />
  </Svg>
);

export const CheckIcon = () => (
  <Svg size={14}>
    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
  </Svg>
);

export const ShareIcon = () => (
  <Svg size={14}>
    <path d="M10 12.5V3.5M6.5 6.5 10 3l3.5 3.5M4.5 10.5v5h11v-5" />
  </Svg>
);
