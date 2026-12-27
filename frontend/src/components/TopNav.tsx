import { Download, RefreshCw, Sparkles, ListOrdered, Settings, Palette, AlertTriangle, BookOpen } from "lucide-react";
import { useI18n } from "../i18n";
import { ThemedSelect } from "./ThemedSelect";
import type { Lang, TabId, ThemeId, ToolsStatus } from "../types/api";

interface TopNavProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  tools: ToolsStatus | null;
  activeJobCount: number;
  totalJobs: number;
  queueOpen: boolean;
  theme: ThemeId;
  onToggleQueue: () => void;
  onOpenGuide: () => void;
  onOpenTools: () => void;
  onChangeTheme: (theme: ThemeId) => void;
  onChangeLang: (lang: Lang) => void;
}

export function TopNav({
  activeTab,
  onSelectTab,
  tools,
  activeJobCount,
  totalJobs,
  queueOpen,
  theme,
  onToggleQueue,
  onOpenGuide,
  onOpenTools,
  onChangeTheme,
  onChangeLang,
}: TopNavProps) {
  const { lang, t } = useI18n();
  const toolsMissing = Boolean(tools && !tools.ready);

  const tabs: Array<{ id: TabId; label: string; icon: typeof Download; tag?: string }> = [
    { id: "grab", label: t.nav.grab, icon: Download },
    { id: "forge", label: t.nav.forge, icon: RefreshCw },
    { id: "enhance", label: t.nav.enhance, icon: Sparkles },
  ];

  return (
    <header className="h-12 shrink-0 px-5 wolf-topbar-chrome flex items-center justify-between gap-4 select-none">
      <nav className="flex items-center h-full gap-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onSelectTab(tab.id)}
              className={`relative h-full px-3.5 inline-flex items-center gap-2 text-[13px] font-medium transition-colors cursor-pointer ${
                active
                  ? "text-[var(--wm-text)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${active ? "text-[var(--wm-gold)]" : "text-[var(--wm-text-dim)]"}`} />
              <span>{tab.label}</span>
              {tab.tag && (
                <span className="font-tech text-[9.5px] font-semibold px-1.5 py-[1px] rounded-[3px] bg-[var(--wm-gold-soft)] border border-[var(--wm-gold-border)]/40 text-[var(--wm-gold)]">
                  {tab.tag}
                </span>
              )}
              {active && (
                <span className="absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded-t-full bg-gradient-to-r from-[var(--wm-accent)] to-[var(--wm-gold)] shadow-[0_0_10px_var(--wm-accent-glow)]" />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2">
        {toolsMissing && (
          <button
            onClick={onOpenTools}
            className="h-8 px-2.5 rounded-[6px] bg-[var(--wm-accent-soft)] border border-[var(--wm-accent-border)] text-[11.5px] font-medium text-[var(--wm-gold)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>{t.topbar.toolsMissing}</span>
          </button>
        )}

        <button
          onClick={onOpenGuide}
          className="h-8 px-3 rounded-[6px] wolf-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <BookOpen className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          <span>{t.topbar.guide}</span>
        </button>

        <button
          onClick={onToggleQueue}
          className={`h-8 px-3 rounded-[6px] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
            queueOpen ? "wolf-tile-active" : "wolf-btn-secondary"
          }`}
        >
          <ListOrdered className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          <span>{t.topbar.queue}</span>
          {(activeJobCount > 0 || totalJobs > 0) && (
            <span
              className={`font-tech text-[10px] font-bold px-1.5 py-[1px] rounded-[4px] ${
                activeJobCount > 0
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)]"
                  : "bg-white/10 text-[var(--wm-gold)]"
              }`}
            >
              {activeJobCount > 0 ? activeJobCount : totalJobs}
            </span>
          )}
        </button>

        <ThemedSelect
          compact
          menuAlign="right"
          ariaLabel={t.topbar.themeLabel}
          icon={<Palette className="w-3.5 h-3.5 text-[var(--wm-gold)]" />}
          value={theme}
          onChange={(v) => onChangeTheme(v as ThemeId)}
          options={[
            { value: "crimson-wheat", label: t.topbar.themeCrimson },
            { value: "wms-amber", label: t.topbar.themeAmber },
            { value: "midnight-violet", label: t.topbar.themeViolet },
          ]}
        />

        <div className="h-8 p-[2px] rounded-[6px] wolf-segmented inline-flex items-center gap-[2px]">
          {(["en", "pl"] as const).map((code) => (
            <button
              key={code}
              onClick={() => onChangeLang(code)}
              className={`font-tech h-full px-2.5 rounded-[4px] text-[10.5px] font-semibold uppercase tracking-wide transition-all cursor-pointer ${
                lang === code
                  ? "bg-[var(--wm-accent)] text-[var(--wm-accent-fg)] shadow-[0_1px_6px_var(--wm-accent-glow)]"
                  : "text-[var(--wm-text-muted)] hover:text-[var(--wm-text)]"
              }`}
            >
              {code}
            </button>
          ))}
        </div>

        <button
          onClick={onOpenTools}
          title={t.nav.tools}
          className="h-8 px-3 rounded-[6px] wolf-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          <span>{t.topbar.settings}</span>
        </button>
      </div>
    </header>
  );
}
