import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  badge?: string;
  dotClass?: string;
}

interface ThemedSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  icon?: React.ReactNode;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
  menuAlign?: "left" | "right";
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
}

export function ThemedSelect({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  compact = false,
  disabled = false,
  className = "",
  menuAlign = "left",
}: ThemedSelectProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const [kbIdx, setKbIdx] = useState(-1);
  const kbIdxRef = useRef(-1);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  kbIdxRef.current = kbIdx;

  const selectedIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const selected = options[selectedIdx] || options[0];

  const computeCoords = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const estHeight = Math.min(368, options.length * 36 + 14);
    const spaceBelow = window.innerHeight - rect.bottom - 14;
    const spaceAbove = rect.top - 14;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(132, Math.min(368, openUp ? spaceAbove : spaceBelow));
    const menuWidth = Math.max(rect.width, 196);
    const maxWidth = Math.min(window.innerWidth - 16, Math.max(rect.width, 360));
    const left =
      menuAlign === "right"
        ? Math.max(8, rect.right - menuWidth)
        : Math.min(rect.left, window.innerWidth - menuWidth - 8);
    if (openUp) {
      setCoords({
        bottom: Math.max(8, window.innerHeight - rect.top + 5),
        left,
        minWidth: menuWidth,
        maxWidth,
        maxHeight,
      });
    } else {
      setCoords({
        top: rect.bottom + 5,
        left,
        minWidth: menuWidth,
        maxWidth,
        maxHeight,
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    computeCoords();
    setKbIdx(-1);

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setKbIdx((prev) => (prev < 0 ? selectedIdx : (prev + 1) % Math.max(1, options.length)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setKbIdx((prev) =>
          prev < 0 ? selectedIdx : (prev - 1 + options.length) % Math.max(1, options.length),
        );
      } else if (e.key === "Enter" && kbIdxRef.current >= 0 && options[kbIdxRef.current]) {
        e.preventDefault();
        onChange(options[kbIdxRef.current].value);
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => setOpen(false);

    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length, menuAlign]);

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={`w-full rounded-[6px] flex items-center justify-between gap-2 text-left transition-all ${
          disabled ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
        } ${
          compact
            ? "h-8 px-2.5 wolf-btn-secondary text-[12px] font-medium"
            : "h-9 px-3 wolf-input text-[12.5px] hover:border-[var(--wm-gold-border)]"
        } ${open ? "!border-[var(--wm-accent)] shadow-[0_0_0_2px_var(--wm-accent-soft)]" : ""}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {icon && <span className="shrink-0">{icon}</span>}
          {selected?.dotClass && (
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${selected.dotClass}`} />
          )}
          <span className="truncate text-[var(--wm-text)]">{selected?.label ?? ""}</span>
          {selected?.badge && (
            <span className="font-tech text-[9.5px] uppercase tracking-wide px-1.5 py-[1px] rounded-[3px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/40 text-[var(--wm-gold)] shrink-0">
              {selected.badge}
            </span>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--wm-text-muted)] shrink-0 transition-transform duration-150 ${
            open ? "rotate-180 text-[var(--wm-gold)]" : ""
          }`}
        />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              minWidth: coords.minWidth,
              maxWidth: coords.maxWidth,
            }}
            className="fixed z-[120] rounded-[8px] wolf-popover overflow-hidden"
          >
            <div
              style={{ maxHeight: coords.maxHeight - 2 }}
              className="overflow-y-auto p-1.5 space-y-0.5"
            >
              {options.map((opt, idx) => {
                const active = opt.value === value;
                const kbFocused = idx === kbIdx;
                return (
                  <button
                    key={opt.value}
                    role="option"
                    aria-selected={active}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`w-full px-2.5 py-[7px] rounded-[5px] text-left text-[12.5px] flex items-center justify-between gap-3 cursor-pointer ${
                      active
                        ? "bg-[var(--wm-accent-soft)] text-[var(--wm-text)] font-medium"
                        : kbFocused
                          ? "bg-white/[0.08] text-[var(--wm-text)]"
                          : "text-[var(--wm-text-muted)] hover:bg-white/[0.075] hover:text-[var(--wm-text)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {opt.dotClass && (
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dotClass}`} />
                      )}
                      <span className="truncate">{opt.label}</span>
                      {opt.badge && (
                        <span className="font-tech text-[9.5px] uppercase tracking-wide px-1.5 py-[1px] rounded-[3px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/40 text-[var(--wm-gold)] shrink-0">
                          {opt.badge}
                        </span>
                      )}
                    </span>
                    {active && <Check className="w-3.5 h-3.5 text-[var(--wm-gold)] shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
