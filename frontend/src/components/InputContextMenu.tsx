import { useEffect, useState } from "react";
import { ClipboardPaste, Copy, Scissors, CheckSquare, Eraser } from "lucide-react";
import { useI18n } from "../i18n";

interface MenuState {
  x: number;
  y: number;
  target: HTMLInputElement | HTMLTextAreaElement;
  hasSelection: boolean;
  hasValue: boolean;
}

export async function readClipboardText(): Promise<string> {
  if (window.pywebview?.api?.get_clipboard) {
    try {
      const txt = await window.pywebview.api.get_clipboard();
      if (typeof txt === "string") return txt;
    } catch {
      // fall through
    }
  }
  try {
    return await navigator.clipboard.readText();
  } catch {
    return "";
  }
}

export async function writeClipboardText(text: string): Promise<void> {
  if (window.pywebview?.api?.set_clipboard) {
    try {
      await window.pywebview.api.set_clipboard(text);
      return;
    } catch {
      // fall through
    }
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore
  }
}

function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
  caretPos?: number,
) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  if (typeof caretPos === "number") {
    try {
      el.setSelectionRange(caretPos, caretPos);
    } catch {
      // ignore for input types like number
    }
  }
}

export function InputContextMenu() {
  const { lang } = useI18n();
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    const onContextMenu = (ev: MouseEvent) => {
      const el = ev.target as HTMLElement | null;
      if (!el) return;
      const isTextInput =
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement &&
          !["checkbox", "radio", "range", "button", "submit", "file"].includes(el.type));
      if (!isTextInput) {
        setMenu(null);
        return;
      }

      ev.preventDefault();
      const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
      const start = inputEl.selectionStart ?? 0;
      const end = inputEl.selectionEnd ?? 0;
      const menuW = 208;
      const menuH = 204;
      const x = Math.min(ev.clientX, window.innerWidth - menuW - 8);
      const y = Math.min(ev.clientY, window.innerHeight - menuH - 8);
      setMenu({
        x: Math.max(8, x),
        y: Math.max(8, y),
        target: inputEl,
        hasSelection: end > start,
        hasValue: inputEl.value.length > 0,
      });
    };

    const close = () => setMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };

    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (!menu) return null;

  const labels =
    lang === "pl"
      ? {
          paste: "Wklej",
          copy: "Kopiuj",
          cut: "Wytnij",
          selectAll: "Zaznacz wszystko",
          clear: "Wyczyść pole",
        }
      : {
          paste: "Paste",
          copy: "Copy",
          cut: "Cut",
          selectAll: "Select All",
          clear: "Clear Field",
        };

  const handlePaste = async () => {
    const el = menu.target;
    setMenu(null);
    const clip = await readClipboardText();
    if (!clip) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const next = el.value.slice(0, start) + clip + el.value.slice(end);
    setNativeInputValue(el, next, start + clip.length);
  };

  const handleCopy = async () => {
    const el = menu.target;
    setMenu(null);
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const text = end > start ? el.value.slice(start, end) : el.value;
    if (text) await writeClipboardText(text);
  };

  const handleCut = async () => {
    const el = menu.target;
    setMenu(null);
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end <= start) return;
    const selected = el.value.slice(start, end);
    await writeClipboardText(selected);
    const next = el.value.slice(0, start) + el.value.slice(end);
    setNativeInputValue(el, next, start);
  };

  const handleSelectAll = () => {
    const el = menu.target;
    setMenu(null);
    el.focus();
    el.select();
  };

  const handleClear = () => {
    const el = menu.target;
    setMenu(null);
    setNativeInputValue(el, "", 0);
  };

  return (
    <div
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-[130] w-52 p-1.5 space-y-0.5 rounded-[8px] wolf-popover text-[12.5px] text-[var(--wm-text)] select-none"
    >
      <button
        onClick={() => void handlePaste()}
        className="w-full px-2.5 py-1.5 rounded-[5px] text-left hover:bg-[var(--wm-accent-soft)] flex items-center justify-between transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2">
          <ClipboardPaste className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          {labels.paste}
        </span>
        <span className="font-tech text-[10px] text-[var(--wm-text-dim)]">Ctrl+V</span>
      </button>

      <button
        disabled={!menu.hasValue}
        onClick={() => void handleCopy()}
        className="w-full px-2.5 py-1.5 rounded-[5px] text-left hover:bg-[var(--wm-accent-soft)] disabled:opacity-35 flex items-center justify-between transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2">
          <Copy className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          {labels.copy}
        </span>
        <span className="font-tech text-[10px] text-[var(--wm-text-dim)]">Ctrl+C</span>
      </button>

      <button
        disabled={!menu.hasSelection}
        onClick={() => void handleCut()}
        className="w-full px-2.5 py-1.5 rounded-[5px] text-left hover:bg-[var(--wm-accent-soft)] disabled:opacity-35 flex items-center justify-between transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2">
          <Scissors className="w-3.5 h-3.5 text-[var(--wm-gold)]" />
          {labels.cut}
        </span>
        <span className="font-tech text-[10px] text-[var(--wm-text-dim)]">Ctrl+X</span>
      </button>

      <div className="my-1 mx-1 border-t border-[var(--wm-border)]" />

      <button
        disabled={!menu.hasValue}
        onClick={handleSelectAll}
        className="w-full px-2.5 py-1.5 rounded-[5px] text-left hover:bg-[var(--wm-accent-soft)] disabled:opacity-35 flex items-center justify-between transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2">
          <CheckSquare className="w-3.5 h-3.5 text-[var(--wm-text-muted)]" />
          {labels.selectAll}
        </span>
        <span className="font-tech text-[10px] text-[var(--wm-text-dim)]">Ctrl+A</span>
      </button>

      <button
        disabled={!menu.hasValue}
        onClick={handleClear}
        className="w-full px-2.5 py-1.5 rounded-[5px] text-left hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-35 flex items-center gap-2 transition-colors cursor-pointer"
      >
        <Eraser className="w-3.5 h-3.5 text-rose-300" />
        {labels.clear}
      </button>
    </div>
  );
}
