import { useEffect, useState } from "react";
import { BookOpen, Download, RefreshCw, Sparkles, Lightbulb, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { TabId } from "../types/api";

type GuideSectionId = TabId | "tips";

interface GuideModalProps {
  open: boolean;
  initialTab: TabId;
  onClose: () => void;
}

export function GuideModal({ open, initialTab, onClose }: GuideModalProps) {
  const { t } = useI18n();
  const [section, setSection] = useState<GuideSectionId>(initialTab);

  useEffect(() => {
    if (open) {
      setSection(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const sections: Array<{ id: GuideSectionId; label: string; icon: typeof Download }> = [
    { id: "grab", label: t.nav.grab, icon: Download },
    { id: "forge", label: t.nav.forge, icon: RefreshCw },
    { id: "enhance", label: t.nav.enhance, icon: Sparkles },
    { id: "tips", label: t.guide.tabTips, icon: Lightbulb },
  ];

  const cards = t.guide.sections[section];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[85vh] rounded-[10px] wolf-popover flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--wm-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--wm-gold)] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[14.5px] font-semibold text-[var(--wm-text)] leading-tight">
                {t.guide.title}
              </h2>
              <p className="text-[11px] text-[var(--wm-text-muted)] truncate">{t.guide.subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-[6px] wolf-btn-secondary flex items-center justify-center text-[var(--wm-text-muted)] hover:text-[var(--wm-text)] cursor-pointer shrink-0"
            aria-label={t.toolsModal.close}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3.5 pb-2 shrink-0 flex items-center justify-between gap-3 flex-wrap">
          <div className="p-[2px] rounded-[6px] wolf-segmented inline-flex flex-wrap gap-[2px]">
            {sections.map((s) => {
              const Icon = s.icon;
              const active = section === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => setSection(s.id)}
                  className={`h-7 px-3 rounded-[4px] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer ${
                    active
                      ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                      : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>
          <span className="font-tech text-[10.5px] text-[var(--wm-text-dim)]">
            {t.guide.switchHint}
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-2.5">
          {cards.map((item, idx) => (
            <div
              key={`${section}-${idx}`}
              className="p-3.5 rounded-[8px] wolf-card space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-[var(--wm-text)]">{item.title}</h3>
                {item.badge && (
                  <span className="font-tech text-[10px] px-1.5 py-[1px] rounded-[4px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/40 text-[var(--wm-gold)] shrink-0">
                    {item.badge}
                  </span>
                )}
              </div>
              <p className="text-[12px] text-[var(--wm-text-muted)] leading-relaxed">{item.body}</p>
            </div>
          ))}
        </div>

        <div className="px-5 py-3 border-t border-[var(--wm-border)] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-[var(--wm-text-dim)]">{t.guide.footerNote}</span>
          <button
            onClick={onClose}
            className="h-8 px-4 rounded-[6px] wolf-btn-primary text-[12px] font-semibold cursor-pointer"
          >
            {t.guide.gotIt}
          </button>
        </div>
      </div>
    </div>
  );
}
