import { memo, useEffect, useMemo, useRef } from "react";

export interface WolfEchoPalette {
  base: string;
  shade: string;
  low: string;
  mid: string;
  gold: string;
  light: string;
  paper: string;
  iris: string;
  rgb: string;
}

export const WOLF_INTRO_PALETTES: Record<string, WolfEchoPalette> = {
  "wms-amber": {
    base: "#0d0906",
    shade: "#28170b",
    low: "#9c4714",
    mid: "#e69a3c",
    gold: "#f5c378",
    light: "#fff1cd",
    paper: "#fff7eb",
    iris: "#ff1638",
    rgb: "242 164 72",
  },
  "crimson-wheat": {
    base: "#0a090e",
    shade: "#2e101a",
    low: "#851833",
    mid: "#db405a",
    gold: "#ff887d",
    light: "#ffdb9c",
    paper: "#fff2ec",
    iris: "#ffac2f",
    rgb: "232 84 100",
  },
  "midnight-violet": {
    base: "#09080f",
    shade: "#20143f",
    low: "#4a2ca1",
    mid: "#905eff",
    gold: "#c5a6ff",
    light: "#efe0ff",
    paper: "#f7f3ff",
    iris: "#a363ff",
    rgb: "158 115 255",
  },
};

export interface WolfIntroOverlayProps {
  theme?: string;
  appName?: string;
  appVersion?: string;
  customPalette?: Partial<WolfEchoPalette>;
  onComplete: () => void;
}

const ANIM_DURATION_MS = 1250;
const EXIT_AT_MS = 1320;
const EXIT_SMOOTH_MS = 420;
const EXIT_FAST_MS = 200;

const VB_X = 0;
const VB_Y = 25;
const VB_W = 480;
const VB_H = 305;

const BAR_RADIUS = 32;
const BAR_DATA = Array.from({ length: 2 * BAR_RADIUS + 1 }, (_, k) => {
  const idx = k - BAR_RADIUS;
  const d = Math.abs(idx);
  const shape = 0.18 + 0.82 * Math.sin(d * 7.3 + (idx + 32) * 0.12) ** 2;
  const body = Math.exp(-(((d - 17) / 5.3) ** 2));
  const outerFade = 1 - (Math.min(1, Math.max(0, (d - 20) / 13)) ** 2 * (3 - 2 * Math.min(1, Math.max(0, (d - 20) / 13))));
  const centerKeep = Math.min(1, Math.max(0, (d - 12) / 4));
  const centerSmooth = centerKeep * centerKeep * (3 - 2 * centerKeep);
  return {
    idx,
    d,
    x: idx * 6.8,
    w: idx % 3 === 0 ? 2.5 : 2.0,
    shape,
    body,
    outerFade,
    centerMask: 1 - centerSmooth,
  };
});

const STRIP_DATA = Array.from({ length: 23 }, (_, k) => {
  const idx = k - 11;
  return {
    x: 240 + idx * 6.8,
    delay: Math.abs(idx) * 6 + 43 * Math.sin((idx + 12) * 2.9) ** 2,
  };
});

const COLLAR_PATH = `M82.7 67.5C62 82.4 45 110.2 43.1 140
  Q48.1 132 55.1 126.3C43.4 165.1 59.8 186.2 101.9 203.8
  C120.1 211.4 130.7 218.5 136.1 231.6
  C143.4 206.6 132.4 194.5 110.1 176.3
  C79.8 154.2 72.7 124.3 87.8 96.6Q80.1 83.3 82.7 67.5Z`;
const FAR_EAR_PATH = `M129 50.8Q138.6 43.3 147.6 32
  Q150.9 27.9 151.7 35.1Q153.7 46.5 150 63.3
  Q142.8 59.1 130.2 56Z`;
const HEAD_PATH = `M90.6 93.5C80.2 72.7 93.4 48.8 109.7 26.9
  Q113.2 21.8 115.8 27.4C121.1 36.2 125 54.2 130.3 67.5
  L130 60.1C145.7 63.6 160.7 73.1 169.6 85.9
  C174.2 92.5 172.3 99.5 180.9 105.9
  C190.2 112.6 204.4 120.3 214.4 125.8
  Q219.3 128.1 216.2 132.4
  C206.5 148.8 195.6 149.4 176.7 143.8
  C162.8 139.6 153.5 136.3 141.2 137.4
  C120.2 139.2 110 153.9 111.2 170.9
  Q95.1 158 89.2 144
  C96.3 118.1 119.9 101.2 143.4 99.7
  C150 109.3 157.8 104.1 166.9 109.9
  C159.6 98.3 159 95.1 143.8 96
  C117.1 97.4 95.8 113.1 86.1 134.9
  C76.7 81.7 131 91.2 113.6 37.4
  Q112.1 32.8 109.6 37.2
  C100 52.3 100.8 62.9 102.4 73.6
  C103.6 81.9 95.5 84.9 90.6 93.5Z`;
const CHEST_PATH = `M117.8 176.4C111.1 152.9 129.5 136.8 154.1 141.4
  C170.2 144.4 185.8 154.4 199.7 149.2
  C184 165.6 156.5 139.7 146.6 155.7
  C137.3 170.7 170.8 183.5 143.1 224.3
  C145 203 134.4 190.9 117.8 176.4Z`;
const SILHOUETTE_STR = `${COLLAR_PATH} ${FAR_EAR_PATH} ${HEAD_PATH} ${CHEST_PATH}`;
const EYE_MAIN_STR = "M145.7 99.3C152.3 98.1 157.2 99.5 161.7 105.1C155.8 103.8 150.4 106.2 145.7 99.3Z";
const EYE_HI_STR = "M147.5 100Q155.4 98 159.3 103.4Q151 104.1 147.5 100Z";
const EYE_SPARK_STR = "M148.5 100Q151.4 99.4 154.1 100.9Q150.6 102.9 148.5 100";

const TAN_SKEW = Math.tan((-18 * Math.PI) / 180);

function phase(t: number, start: number, end: number): number {
  return Math.min(1, Math.max(0, (t - start) / (end - start)));
}

function ease(x: number): number {
  return 1 - (1 - x) ** 3;
}

function out(t: number, a: number, b: number): number {
  return ease(phase(t, a, b));
}

function smooth(t: number, a: number, b: number): number {
  const x = phase(t, a, b);
  return x * x * (3 - 2 * x);
}

function pulse(t: number, a: number, b: number, c: number): number {
  return smooth(t, a, b) * (1 - smooth(t, b, c));
}

function hexAlpha(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  tracking: number,
) {
  const chars = Array.from(text);
  if (chars.length === 0) return;
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + tracking * (chars.length - 1);
  let x = centerX - total / 2;
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], x, y);
    x += widths[i] + tracking;
  }
}

export const WolfIntroOverlay = memo(function WolfIntroOverlay({
  theme = "crimson-wheat",
  appName = "WolfMedia",
  appVersion = "",
  customPalette,
  onComplete,
}: WolfIntroOverlayProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const palette = useMemo<WolfEchoPalette>(() => {
    const base = WOLF_INTRO_PALETTES[theme] || WOLF_INTRO_PALETTES["crimson-wheat"];
    return customPalette ? { ...base, ...customPalette } : base;
  }, [theme, customPalette]);

  useEffect(() => {
    const rootEl = rootRef.current;
    const canvas = canvasRef.current;
    if (!rootEl || !canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const scalePx = 2;
    canvas.width = VB_W * scalePx;
    canvas.height = VB_H * scalePx;

    const silPath = new Path2D(SILHOUETTE_STR);
    const eyeMainPath = new Path2D(EYE_MAIN_STR);
    const eyeHiPath = new Path2D(EYE_HI_STR);
    const eyeSparkPath = new Path2D(EYE_SPARK_STR);

    // Pre-cache static fur-filled wolf silhouette (512x512)
    const wolfBuf = document.createElement("canvas");
    wolfBuf.width = 512;
    wolfBuf.height = 512;
    const wctx = wolfBuf.getContext("2d");
    if (wctx) {
      wctx.scale(2, 2);
      const furGrad = wctx.createLinearGradient(152, 31, 95, 235);
      furGrad.addColorStop(0, palette.light);
      furGrad.addColorStop(0.24, palette.light);
      furGrad.addColorStop(0.52, palette.gold);
      furGrad.addColorStop(0.88, palette.mid);
      furGrad.addColorStop(1, palette.low);
      wctx.fillStyle = furGrad;
      wctx.fill(silPath);
    }

    // Pre-cache static wolf rim stroke (256x256 - soft highlight needs 1/4 fill rate)
    const wolfEdgeBuf = document.createElement("canvas");
    wolfEdgeBuf.width = 256;
    wolfEdgeBuf.height = 256;
    const ectx = wolfEdgeBuf.getContext("2d");
    if (ectx) {
      ectx.strokeStyle = palette.paper;
      ectx.lineWidth = 3;
      ectx.lineJoin = "round";
      ectx.stroke(silPath);
    }

    // Pre-cache static eye iris (128x96)
    const eyeBuf = document.createElement("canvas");
    eyeBuf.width = 128;
    eyeBuf.height = 96;
    const eyectx = eyeBuf.getContext("2d");
    if (eyectx) {
      eyectx.scale(2, 2);
      eyectx.translate(-122, -78);
      eyectx.fillStyle = palette.iris;
      eyectx.fill(eyeMainPath);
      eyectx.globalAlpha = 0.36;
      eyectx.fillStyle = palette.paper;
      eyectx.fill(eyeHiPath);
    }

    // Pre-cache static wordmark + version (960x140)
    const titleBuf = document.createElement("canvas");
    titleBuf.width = VB_W * scalePx;
    titleBuf.height = 70 * scalePx;
    const tctx = titleBuf.getContext("2d");
    if (tctx) {
      tctx.scale(scalePx, scalePx);
      tctx.textBaseline = "alphabetic";
      tctx.textAlign = "left";
      tctx.font = '600 16.5px "Segoe UI Variable", "Segoe UI", "Inter", system-ui, sans-serif';
      tctx.fillStyle = palette.paper;
      drawTrackedText(tctx, appName.toUpperCase(), 242.5, 28, 5.4);
      if (appVersion) {
        tctx.font = '500 10.5px "Segoe UI Variable", "Segoe UI", "Inter", system-ui, sans-serif';
        tctx.fillStyle = palette.gold;
        drawTrackedText(tctx, appVersion, 241, 50, 2);
      }
    }

    // Single lightweight 256x256 sheen/rim compositing buffer (only used during t=433..943ms)
    const fxBuf = document.createElement("canvas");
    fxBuf.width = 256;
    fxBuf.height = 256;
    const fctx = fxBuf.getContext("2d");

    // Pre-cached gradients
    const auraGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    auraGrad.addColorStop(0, hexAlpha(palette.mid, 0.56));
    auraGrad.addColorStop(0.5, hexAlpha(palette.mid, 0.25));
    auraGrad.addColorStop(1, hexAlpha(palette.mid, 0));

    const ringGrad = ctx.createLinearGradient(0, 91, 0, 115);
    ringGrad.addColorStop(0, palette.gold);
    ringGrad.addColorStop(1, hexAlpha(palette.gold, 0));

    const flareGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    flareGrad.addColorStop(0, palette.iris);
    flareGrad.addColorStop(1, hexAlpha(palette.iris, 0));

    const sheenGrad = fctx ? fctx.createLinearGradient(-54, 0, 54, 0) : null;
    if (sheenGrad) {
      sheenGrad.addColorStop(0, hexAlpha(palette.paper, 0));
      sheenGrad.addColorStop(0.5, hexAlpha(palette.paper, 0.88));
      sheenGrad.addColorStop(1, hexAlpha(palette.paper, 0));
    }

    const edgeMaskGrad = fctx ? fctx.createLinearGradient(-48, 0, 48, 0) : null;
    if (edgeMaskGrad) {
      edgeMaskGrad.addColorStop(0, "rgba(255,255,255,0)");
      edgeMaskGrad.addColorStop(0.5, "rgba(255,255,255,1)");
      edgeMaskGrad.addColorStop(1, "rgba(255,255,255,0)");
    }

    const drawFrame = (ms: number) => {
      const t = Math.min(ANIM_DURATION_MS, Math.max(0, ms));
      const hit = pulse(t, 175, 398, 784);
      const glimmer = pulse(t, 567, 704, 999);
      const zoom = 0.972 + 0.028 * out(t, 175, 470) + 0.039 * hit;

      ctx.setTransform(scalePx, 0, 0, scalePx, -VB_X * scalePx, -VB_Y * scalePx);
      ctx.clearRect(VB_X, VB_Y, VB_W, VB_H);

      // 1. Warm radial aura
      const auraAlpha = 0.39 * out(t, 90, 603) + 0.26 * hit + 0.13 * glimmer;
      if (auraAlpha > 0.002) {
        ctx.save();
        ctx.globalAlpha = auraAlpha;
        ctx.translate(239, 158);
        ctx.scale(164, 138);
        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2. Expanding echo rings
      const frontAlpha = 0.48 * pulse(t, 175, 357, 788);
      const echoAlpha = 0.32 * pulse(t, 249, 429, 860);
      if (frontAlpha > 0.002 || echoAlpha > 0.002) {
        ctx.save();
        ctx.translate(240, 158);
        ctx.strokeStyle = ringGrad;
        if (frontAlpha > 0.002) {
          ctx.globalAlpha = frontAlpha;
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.arc(0, 0, 19 + 119 * out(t, 161, 868), 0, Math.PI * 2);
          ctx.stroke();
        }
        if (echoAlpha > 0.002) {
          ctx.globalAlpha = echoAlpha;
          ctx.lineWidth = 0.76;
          ctx.beginPath();
          ctx.arc(0, 0, 23 + 99 * out(t, 244, 920), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. 65 audio-meter wave bars rendered as fast GPU fillRect quads (zero round-cap stroke triangulation)
      const centerSuppress = smooth(t, 218, 470);
      ctx.save();
      ctx.translate(240, 158);
      ctx.fillStyle = palette.gold;
      for (let k = 0; k < BAR_DATA.length; k++) {
        const b = BAR_DATA[k];
        if (b.outerFade <= 0.002) continue;
        const vis = out(t - b.d * 8, 0, 200) * (1 - centerSuppress * b.centerMask);
        if (vis <= 0.003) continue;
        const main = pulse(t - b.d * 9, 0, 130, 365);
        const reply = pulse(t - b.d * 12, 292, 405, 680);
        const wave = 0.78 * (main + 0.75 * reply);
        const alpha = vis * b.outerFade * (0.55 + 0.4 * wave + 0.35 * b.body);
        if (alpha <= 0.003) continue;
        const span = 1 + b.shape * (b.body * 27 + wave * 32);
        ctx.globalAlpha = alpha > 1 ? 1 : alpha;
        ctx.fillRect(b.x - b.w * 0.5, -span, b.w, span * 2);
      }
      ctx.restore();

      // 4. Breathing wolf silhouette (direct hardware rect clip during reveal - zero offscreen RT switch!)
      const wolfAlpha = smooth(t, 152, 306);
      if (wolfAlpha > 0.002) {
        ctx.save();
        ctx.translate(240, 158);
        ctx.scale(zoom, zoom);
        ctx.translate(-240, -158);

        ctx.save();
        if (t < 760) {
          ctx.beginPath();
          for (let s = 0; s < STRIP_DATA.length; s++) {
            const st = STRIP_DATA[s];
            const h = 0.02 + 0.98 * out(t - st.delay, 178, 650);
            const w = 0.245 + 0.755 * smooth(t - st.delay, 222, 498);
            const rw = 8.6 * w;
            const rh = 192 * h;
            ctx.rect(st.x - rw * 0.5, 158 - rh * 0.5, rw, rh);
          }
          ctx.clip();
        }
        ctx.globalAlpha = wolfAlpha;
        ctx.translate(240, 158);
        ctx.scale(0.834, 0.834);
        ctx.translate(-130, -128);
        ctx.drawImage(wolfBuf, 0, 0, 256, 256);
        ctx.restore();

        // Diagonal sheen & rim flash via single lightweight 256x256 offscreen pass
        const polishOp = 0.96 * pulse(t, 452, 693, 931);
        const edgeOp = pulse(t, 433, 693, 943);
        if ((polishOp > 0.002 || edgeOp > 0.002) && fctx && sheenGrad && edgeMaskGrad) {
          const sweepX = 2 + 313 * smooth(t, 433, 943);

          if (polishOp > 0.002) {
            fctx.setTransform(1, 0, 0, 1, 0, 0);
            fctx.globalCompositeOperation = "source-over";
            fctx.clearRect(0, 0, 256, 256);
            fctx.save();
            fctx.translate(sweepX, 0);
            fctx.transform(1, 0, TAN_SKEW, 1, 0, 0);
            fctx.fillStyle = sheenGrad;
            fctx.fillRect(-54, 11, 108, 233);
            fctx.restore();
            fctx.globalCompositeOperation = "destination-in";
            fctx.drawImage(wolfBuf, 0, 0, 256, 256);

            ctx.save();
            ctx.globalAlpha = polishOp;
            ctx.translate(240, 158);
            ctx.scale(0.834, 0.834);
            ctx.translate(-130, -128);
            ctx.drawImage(fxBuf, 0, 0, 256, 256);
            ctx.restore();
          }

          if (edgeOp > 0.002) {
            fctx.setTransform(1, 0, 0, 1, 0, 0);
            fctx.globalCompositeOperation = "source-over";
            fctx.clearRect(0, 0, 256, 256);
            fctx.save();
            fctx.translate(sweepX, 0);
            fctx.fillStyle = edgeMaskGrad;
            fctx.fillRect(-48, 0, 96, 256);
            fctx.restore();
            fctx.globalCompositeOperation = "source-in";
            fctx.drawImage(wolfEdgeBuf, 0, 0, 256, 256);

            ctx.save();
            ctx.globalAlpha = edgeOp;
            ctx.translate(240, 158);
            ctx.scale(0.834, 0.834);
            ctx.translate(-130, -128);
            ctx.drawImage(fxBuf, 0, 0, 256, 256);
            ctx.restore();
          }
        }

        // Glowing Holo / theme eye
        const eyeOp = 0.84 * out(t, 536, 727) + 0.16 * glimmer;
        if (eyeOp > 0.002) {
          ctx.save();
          ctx.translate(240, 158);
          ctx.scale(0.834, 0.834);
          ctx.translate(-130, -128);

          ctx.save();
          ctx.globalAlpha = eyeOp * (0.54 + 0.37 * glimmer);
          ctx.translate(154.5, 101.5);
          ctx.scale(23, 14);
          ctx.fillStyle = flareGrad;
          ctx.beginPath();
          ctx.arc(0, 0, 1, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          ctx.globalAlpha = eyeOp;
          ctx.drawImage(eyeBuf, 122, 78, 64, 48);

          ctx.globalAlpha = eyeOp * (0.7 + 0.3 * glimmer);
          ctx.fillStyle = palette.paper;
          ctx.fill(eyeSparkPath);
          ctx.restore();
        }

        ctx.restore();
      }

      // 5. Pre-rendered wordmark quad blit
      const appear = out(t, 480, 1000);
      if (appear > 0.002) {
        const yOff = 10 * (1 - appear);
        const s = 0.965 + 0.035 * appear;
        ctx.save();
        ctx.globalAlpha = appear;
        ctx.translate(240, 286 + yOff);
        ctx.scale(s, s);
        ctx.drawImage(titleBuf, -240, -28, VB_W, 70);
        ctx.restore();
      }
    };

    // Guaranteed-from-t=0 rAF state machine with clamped dt (prevents mid-animation start or jumps)
    let cancelled = false;
    let rafId = 0;
    let state: "waiting" | "warmup" | "stabilize" | "playing" = "waiting";
    let warmupStep = 0;
    let stableCount = 0;
    let stabilizeDeadline = 0;
    let prevNow: number | null = null;
    let elapsed = 0;
    let exiting = false;
    let exitElapsed = 0;
    let exitDur = EXIT_SMOOTH_MS;
    let finished = false;
    const reducedMotion = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    const triggerSkip = () => {
      if (finished) return;
      if (!exiting) {
        exiting = true;
        exitElapsed = 0;
        exitDur = EXIT_FAST_MS;
        rootEl.style.pointerEvents = "none";
      }
      if (state !== "playing") {
        state = "playing";
        prevNow = null;
        canvas.style.opacity = "1";
        if (!rafId) rafId = window.requestAnimationFrame(loop);
      }
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" || ev.key === " " || ev.key === "Enter") {
        ev.preventDefault();
        triggerSkip();
      }
    };
    const onClick = () => triggerSkip();
    window.addEventListener("keydown", onKey);
    rootEl.addEventListener("click", onClick);

    const warmupTimes = [320, 680, 960];

    const loop = (now: number) => {
      if (cancelled || finished) return;

      if (state === "warmup") {
        if (warmupStep < warmupTimes.length) {
          drawFrame(warmupTimes[warmupStep]);
          warmupStep += 1;
          rafId = window.requestAnimationFrame(loop);
          return;
        }
        drawFrame(0);
        state = "stabilize";
        stableCount = 0;
        prevNow = now;
        stabilizeDeadline = now + 450;
        rafId = window.requestAnimationFrame(loop);
        return;
      }

      if (state === "stabilize") {
        const probeDt = prevNow === null ? 99 : now - prevNow;
        prevNow = now;
        if (probeDt <= 22) {
          stableCount += 1;
        } else {
          stableCount = 0;
        }
        if (stableCount >= 4 || now >= stabilizeDeadline) {
          // Paint exact t=0 on the very first visible frame so the intro NEVER starts mid-way
          state = "playing";
          elapsed = 0;
          prevNow = null;
          drawFrame(reducedMotion ? ANIM_DURATION_MS : 0);
          canvas.style.opacity = "1";
          rafId = window.requestAnimationFrame(loop);
          return;
        }
        rafId = window.requestAnimationFrame(loop);
        return;
      }

      // Clamped monotonic delta guarantees exact real-time 60-144 FPS with zero sudden skips/teleports
      const rawDt = prevNow === null ? 0 : now - prevNow;
      prevNow = now;
      const dt = Math.min(20, Math.max(0, rawDt));

      elapsed += dt;
      drawFrame(reducedMotion ? ANIM_DURATION_MS : elapsed);

      if (!exiting && elapsed >= (reducedMotion ? 560 : EXIT_AT_MS)) {
        exiting = true;
        exitElapsed = 0;
        exitDur = EXIT_SMOOTH_MS;
        rootEl.style.pointerEvents = "none";
      }

      if (exiting) {
        exitElapsed += dt;
        const p = Math.min(1, exitElapsed / exitDur);
        const eased = p * p * (3 - 2 * p);
        rootEl.style.opacity = (1 - eased).toFixed(4);
        canvas.style.transform = `translate3d(0, ${(-6 * eased).toFixed(2)}px, 0) scale(${(1 + 0.036 * eased).toFixed(4)})`;
        if (p >= 1) {
          finished = true;
          onCompleteRef.current();
          return;
        }
      }

      rafId = window.requestAnimationFrame(loop);
    };

    const beginWarmup = () => {
      if (cancelled || state !== "waiting") return;
      state = "warmup";
      warmupStep = 0;
      rafId = window.requestAnimationFrame(loop);
    };

    const win = window as unknown as {
      pywebview?: unknown;
      __WOLFMEDIA_SHOWN__?: boolean;
    };
    const isEmbedded = Boolean(win.pywebview) || navigator.userAgent.includes("Edg/");
    let fallbackTimer = 0;
    const onShown = () => {
      if (document.visibilityState === "visible") beginWarmup();
    };
    const onVis = () => {
      if (document.visibilityState === "visible" && win.__WOLFMEDIA_SHOWN__) beginWarmup();
    };

    if (win.__WOLFMEDIA_SHOWN__ || !isEmbedded) {
      beginWarmup();
    } else {
      window.addEventListener("wolfmedia:window-shown", onShown);
      document.addEventListener("visibilitychange", onVis);
      fallbackTimer = window.setTimeout(beginWarmup, 2600);
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(fallbackTimer);
      window.removeEventListener("keydown", onKey);
      rootEl.removeEventListener("click", onClick);
      window.removeEventListener("wolfmedia:window-shown", onShown);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [appName, appVersion, palette]);

  return (
    <div
      ref={rootRef}
      role="presentation"
      className="we-intro-root"
      style={{
        backgroundColor: palette.base,
        ["--we-rgb" as string]: palette.rgb,
      }}
    >
      <style>{`
        .we-intro-root {
          position: fixed;
          inset: 0;
          z-index: 9999;
          display: flex;
          align-items: center;
          justify-content: center;
          user-select: none;
          cursor: pointer;
          overflow: hidden;
          opacity: 1;
          will-change: opacity;
          background-image: radial-gradient(
            ellipse 64% 58% at 50% 46%,
            rgb(var(--we-rgb) / 0.085),
            transparent 70%
          );
        }
        .we-intro-canvas {
          width: min(92vw, 88vh, 860px);
          max-height: 90vh;
          aspect-ratio: 480 / 305;
          display: block;
          opacity: 0;
          transform: translate3d(0, 0, 0) scale(1);
          will-change: transform, opacity;
        }
        .we-intro-skip {
          position: fixed;
          bottom: 20px;
          right: 24px;
          font-family: "Segoe UI", "Inter", system-ui, sans-serif;
          font-size: 11px;
          letter-spacing: 0.1em;
          opacity: 0.28;
          pointer-events: none;
        }
      `}</style>

      <canvas ref={canvasRef} className="we-intro-canvas" aria-hidden="true" />

      <span className="we-intro-skip" style={{ color: palette.paper }}>
        ESC
      </span>
    </div>
  );
});
