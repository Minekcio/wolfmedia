import type { Lang } from "../types/api";

export function getFriendlyErrorHint(rawError: string, lang: Lang): string {
  const err = (rawError || "").toLowerCase();
  if (!err) return "";

  if (
    err.includes("could not copy chrome cookie database") ||
    err.includes("dpapi") ||
    err.includes("failed to decrypt")
  ) {
    return lang === "pl"
      ? "Wskazówka: Przeglądarki Chromium (Opera GX / Chrome / Edge / Brave) blokują bazę cookies, gdy są otwarte. Zamknij przeglądarkę na chwilę lub użyj lokalnego pliku cookies.txt (działa zawsze bez zamykania)."
      : "Tip: Chromium browsers (Opera GX / Chrome / Edge / Brave) lock their cookie DB while running. Close the browser briefly or use a local cookies.txt file (always works without closing).";
  }

  if (err.includes("could not find") && err.includes("cookies")) {
    return lang === "pl"
      ? "Wskazówka: Nie znaleziono profilu wybranej przeglądarki. Wybierz wykrytą przeglądarkę z listy (np. Opera GX) lub wskaż plik cookies.txt."
      : "Tip: Selected browser profile was not found. Pick an auto-detected browser (e.g. Opera GX) or choose a local cookies.txt file.";
  }

  if (
    err.includes("isn't available to everyone") ||
    err.includes("sign in") ||
    err.includes("login required") ||
    err.includes("age-restricted") ||
    err.includes("private") ||
    err.includes("members-only") ||
    err.includes("confirm your age")
  ) {
    return lang === "pl"
      ? "Wskazówka: Ten materiał wymaga zalogowanego konta (ograniczenie wiekowe/widowni). Wybierz swoją przeglądarkę lub plik cookies.txt w sekcji Lokalna sesja."
      : "Tip: This media requires a logged-in account (age/audience gate). Select your browser or a local cookies.txt file under Local Session.";
  }

  return "";
}
