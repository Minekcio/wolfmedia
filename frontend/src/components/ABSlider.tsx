import { useEffect, useRef, useState } from "react";
import { MoveHorizontal } from "lucide-react";

interface ABSliderProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel: string;
  afterLabel: string;
  beforeMeta?: string;
  afterMeta?: string;
  savedBadge?: string;
  heightClass?: string;
}

const ZOOM_LEVELS = [1, 2, 4] as const;

export function ABSlider({
  beforeUrl,
  afterUrl,
  beforeLabel,
  afterLabel,
  beforeMeta,
  afterMeta,
  savedBadge,
  heightClass = "h-full min-h-[340px]",
}: ABSliderProps) {
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<"none" | "split" | "pan">("none");
  const panStartRef = useRef<{ cx: number; cy: number; px: number; py: number }>({
    cx: 0,
    cy: 0,
    px: 0,
    py: 0,
  });

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [beforeUrl]);

  const updateSplitFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(2, Math.min(98, pct)));
  };

  const clampPan = (nx: number, ny: number, z: number) => {
    const el = containerRef.current;
    if (!el || z <= 1) return { x: 0, y: 0 };
    const maxX = (el.clientWidth * (z - 1)) / 2;
    const maxY = (el.clientHeight * (z - 1)) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, nx)),
      y: Math.max(-maxY, Math.min(maxY, ny)),
    };
  };

  const imgTransformStyle: React.CSSProperties =
    zoom > 1
      ? {
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: "center center",
        }
      : {};

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => {
        if (zoom > 1) {
          dragModeRef.current = "pan";
          panStartRef.current = { cx: e.clientX, cy: e.clientY, px: pan.x, py: pan.y };
        } else {
          dragModeRef.current = "split";
          updateSplitFromClientX(e.clientX);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (dragModeRef.current === "split") {
          updateSplitFromClientX(e.clientX);
        } else if (dragModeRef.current === "pan") {
          const dx = e.clientX - panStartRef.current.cx;
          const dy = e.clientY - panStartRef.current.cy;
          setPan(clampPan(panStartRef.current.px + dx, panStartRef.current.py + dy, zoom));
        }
      }}
      onPointerUp={(e) => {
        dragModeRef.current = "none";
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onDoubleClick={() => {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }}
      className={`relative w-full ${heightClass} rounded-[8px] overflow-hidden wolf-checkered border border-[var(--wm-border-strong)] shadow-[inset_0_2px_14px_rgba(0,0,0,0.55)] select-none ${
        zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-ew-resize"
      }`}
    >
      <img
        src={afterUrl}
        alt={afterLabel}
        draggable={false}
        style={imgTransformStyle}
        className="absolute inset-0 w-full h-full object-contain pointer-events-none"
      />

      <div
        className="absolute inset-0 overflow-hidden pointer-events-none"
        style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
      >
        <img
          src={beforeUrl}
          alt={beforeLabel}
          draggable={false}
          style={imgTransformStyle}
          className="w-full h-full object-contain"
        />
      </div>

      {/* Interactive split divider (always draggable even when zoomed in) */}
      <div
        onPointerDown={(e) => {
          e.stopPropagation();
          dragModeRef.current = "split";
          containerRef.current?.setPointerCapture(e.pointerId);
          updateSplitFromClientX(e.clientX);
        }}
        className="absolute top-0 bottom-0 w-7 -translate-x-1/2 cursor-ew-resize z-10 flex justify-center"
        style={{ left: `${split}%` }}
      >
        <div className="w-[1.5px] h-full bg-[var(--wm-gold)] shadow-[0_0_12px_var(--wm-accent-glow)] relative">
          <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-9 rounded-[6px] wolf-btn-primary border border-[var(--wm-gold)] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.65)]">
            <MoveHorizontal className="w-3.5 h-3.5 text-[var(--wm-accent-fg)]" />
          </div>
        </div>
      </div>

      <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-[5px] bg-black/80 backdrop-blur-sm border border-white/12 text-[11px] pointer-events-none z-20">
        <span className="font-semibold text-white">{beforeLabel}</span>
        {beforeMeta && <span className="font-tech ml-1.5 text-[10.5px] text-[var(--wm-text-muted)]">{beforeMeta}</span>}
      </div>

      <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-[5px] bg-black/80 backdrop-blur-sm border border-[var(--wm-gold-border)] text-[11px] pointer-events-none z-20 flex items-center gap-1.5">
        <span className="font-semibold text-[var(--wm-gold)]">{afterLabel}</span>
        {afterMeta && <span className="font-tech text-[10.5px] text-white">{afterMeta}</span>}
        {savedBadge && (
          <span className="font-tech text-[9.5px] px-1.5 py-[1px] rounded-[3px] bg-emerald-500/20 border border-emerald-400/45 text-emerald-300 font-semibold">
            {savedBadge}
          </span>
        )}
      </div>

      {/* Clean 1x / 2x / 4x pixel inspection zoom bar */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute bottom-2.5 right-2.5 p-[2px] rounded-[5px] bg-black/80 backdrop-blur-sm border border-white/12 inline-flex gap-[2px] z-20"
      >
        {ZOOM_LEVELS.map((z) => (
          <button
            key={z}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setZoom(z);
              if (z === 1) setPan({ x: 0, y: 0 });
              else setPan((prev) => clampPan(prev.x, prev.y, z));
            }}
            className={`font-tech h-6 px-2 rounded-[3px] text-[10.5px] font-semibold cursor-pointer transition-colors ${
              zoom === z
                ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                : "text-[var(--wm-text-muted)] hover:text-white"
            }`}
          >
            {z}×
          </button>
        ))}
      </div>
    </div>
  );
}
