<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef } from "vue";
import { ChevronRightIcon } from "@lucide/vue";

type GsapInstance = typeof import("gsap").default;
type GsapTimeline = ReturnType<GsapInstance["timeline"]>;
type GsapContext = ReturnType<GsapInstance["context"]>;

const emit = defineEmits<{ enterGallery: [] }>();
/** 手写结束后启动落地页原生动画 */
const landingReady = shallowRef(false);

const overlayRef = useTemplateRef<HTMLElement>("overlay");
const writeSvgRef = useTemplateRef<SVGSVGElement>("writeSvg");
const writeTextRef = useTemplateRef<SVGTextElement>("writeText");
const clipRectRef = useTemplateRef<SVGRectElement>("clipRect");
const trailRef = useTemplateRef<SVGPathElement>("trail");
const penRef = useTemplateRef<HTMLElement>("pen");
const writeSubRef = useTemplateRef<HTMLElement>("writeSub");

const LOGO_TEXT = "Lucia Image";
const WRITE_DURATION = 1;
const SVG_H = 168;
const TEXT_X = 20;
const TEXT_Y = 108;
const CLIP_Y = -24;
const CLIP_H = 220;

/** gsap 只在真的要跑动画时才加载：落地页首屏不再为它付首包体积（prefers-reduced-motion 时完全不加载）。 */
let gsapInstance: GsapInstance | null = null;
let disposed = false;
let timeline: GsapTimeline | null = null;
let ctx: GsapContext | null = null;

function enterGallery() {
  emit("enterGallery");
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function revealLanding() {
  landingReady.value = true;
  const overlay = overlayRef.value;
  if (!overlay) return;
  const gsap = gsapInstance;
  if (!gsap) {
    // 未加载 gsap（reduced-motion 或加载失败）：直接给最终态，不播任何动画
    overlay.style.opacity = "0";
    overlay.style.visibility = "hidden";
    overlay.style.pointerEvents = "none";
    return;
  }
  gsap.to(overlay, {
    autoAlpha: 0,
    duration: prefersReducedMotion() ? 0.01 : 0.9,
    ease: "power2.inOut",
    onStart: () => {
      if (overlayRef.value) overlayRef.value.style.pointerEvents = "none";
    },
  });
}

function penYAt(progress: number, textH: number) {
  const base = textH * 0.58;
  return (
    base
    + Math.sin(progress * Math.PI * 7.5) * 4.2
    + Math.sin(progress * Math.PI * 2.4) * 2.4
    - Math.sin(progress * Math.PI * 13) * 1.1
  );
}

function measureTextWidth(): number {
  const el = writeTextRef.value;
  if (!el) return 420;
  try {
    const bb = el.getBBox();
    if (bb.width > 0) return bb.width;
    return Math.max(el.getComputedTextLength(), 40);
  } catch {
    try {
      return Math.max(el.getComputedTextLength(), 40);
    } catch {
      return 420;
    }
  }
}

function runHandwritingIntro(gsap: GsapInstance) {
  const overlay = overlayRef.value;
  const svg = writeSvgRef.value;
  const textEl = writeTextRef.value;
  const clipRect = clipRectRef.value;
  const trail = trailRef.value;
  const sub = writeSubRef.value;
  const pen = penRef.value;

  if (!overlay || !svg || !textEl || !clipRect || !sub) {
    revealLanding();
    return;
  }

  const textW = measureTextWidth();
  const padRight = 48;
  const viewW = Math.ceil(TEXT_X + textW + padRight);
  svg.setAttribute("viewBox", `0 0 ${viewW} ${SVG_H}`);

  ctx = gsap.context(() => {
    gsap.set(overlay, { autoAlpha: 1, pointerEvents: "none" });
    gsap.set(clipRect, {
      attr: { x: -12, y: CLIP_Y, width: 0, height: CLIP_H },
    });
    gsap.set(sub, { autoAlpha: 0 });
    if (pen) gsap.set(pen, { autoAlpha: 0, x: 0, y: 0 });

    const samples = 48;
    const points: { x: number; y: number }[] = [];
    for (let i = 0; i <= samples; i += 1) {
      const p = i / samples;
      points.push({
        x: TEXT_X + textW * p,
        y: penYAt(p, SVG_H * 0.55) + 18,
      });
    }

    if (trail) {
      const trailD = points
        .map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`)
        .join(" ");
      trail.setAttribute("d", trailD);
      trail.setAttribute("pathLength", "1");
      gsap.set(trail, {
        attr: { "stroke-dasharray": 1, "stroke-dashoffset": 1 },
        autoAlpha: 0.45,
      });
    }

    const tl = gsap.timeline({ defaults: { ease: "none" } });
    timeline = tl;
    const writeStart = 0.06;
    let subShown = false;
    const fullClipW = TEXT_X + textW + padRight;

    if (pen) {
      tl.set(pen, { autoAlpha: 1, x: points[0].x, y: points[0].y }, writeStart);
    }

    const proxy = { p: 0 };
    tl.to(
      proxy,
      {
        p: 1,
        duration: WRITE_DURATION,
        ease: "power1.inOut",
        onUpdate() {
          const p = proxy.p;
          clipRect.setAttribute("width", String(Math.max(fullClipW * p, 0)));

          if (!subShown && p >= 0.5) {
            subShown = true;
            gsap.to(sub, { autoAlpha: 1, duration: 0.35, ease: "power2.out" });
          }

          if (trail) trail.setAttribute("stroke-dashoffset", String(1 - p));

          if (pen) {
            const f = p * samples;
            const i0 = Math.min(samples - 1, Math.floor(f));
            const i1 = Math.min(samples, i0 + 1);
            const t = f - i0;
            const a = points[i0];
            const b = points[i1];
            const x = a.x + (b.x - a.x) * t;
            const y = a.y + (b.y - a.y) * t;
            const box = svg.getBoundingClientRect();
            const parent = pen.offsetParent as HTMLElement | null;
            const parentBox = parent?.getBoundingClientRect() ?? box;
            gsap.set(pen, {
              x: box.left - parentBox.left + (x / viewW) * box.width,
              y: box.top - parentBox.top + (y / SVG_H) * box.height,
            });
          }
        },
      },
      writeStart,
    );

    if (trail) {
      tl.to(trail, { autoAlpha: 0, duration: 0.3, ease: "power2.out" }, writeStart + WRITE_DURATION);
    }
    if (pen) {
      tl.to(pen, { autoAlpha: 0, scale: 0.45, duration: 0.2, ease: "power2.in" }, writeStart + WRITE_DURATION);
    }

    // 写完短暂停顿 → 遮罩淡出 + 启动原本落地页动画
    tl.to({}, { duration: 0.35 });
    tl.add(() => {
      revealLanding();
    });
  });
}

onMounted(async () => {
  const reducedMotion = prefersReducedMotion();
  // 与字体/首帧等待并行拉起 gsap chunk：动画开始时机不比改动前晚。
  // reduced-motion 时不加载（下面直接给最终态）。
  const gsapImport = reducedMotion ? null : import("gsap");

  await nextTick();
  try {
    await document.fonts.ready;
  } catch {
    // ignore
  }
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
  if (disposed) return;

  if (reducedMotion || !gsapImport) {
    const clipRect = clipRectRef.value;
    if (clipRect) {
      clipRect.setAttribute("x", "-12");
      clipRect.setAttribute("y", String(CLIP_Y));
      clipRect.setAttribute("height", String(CLIP_H));
      clipRect.setAttribute("width", "999");
    }
    const sub = writeSubRef.value;
    if (sub) {
      // 等价于 gsap.set(sub, { autoAlpha: 1 })，但不加载 gsap
      sub.style.opacity = "1";
      sub.style.visibility = "inherit";
    }
    revealLanding();
    return;
  }

  try {
    const { default: gsap } = await gsapImport;
    if (disposed) return;
    gsapInstance = gsap;
    runHandwritingIntro(gsap);
  } catch {
    // gsap 加载失败也不要把用户留在黑色遮罩上
    revealLanding();
  }
});

onUnmounted(() => {
  disposed = true;
  timeline?.kill();
  timeline = null;
  ctx?.revert();
  ctx = null;
  gsapInstance = null;
});
</script>

<template>
  <main class="landing" :class="{ 'is-ready': landingReady }">
    <!-- intro：仅 logo 手写；其余欢迎页保持原版 -->
    <div ref="overlay" class="landing-intro-overlay" aria-hidden="true">
      <div class="landing-intro-text">
        <div class="landing-write-stage">
          <svg
            ref="writeSvg"
            class="landing-write-svg"
            :viewBox="`0 0 560 ${SVG_H}`"
            role="img"
            :aria-label="LOGO_TEXT"
          >
            <defs>
              <linearGradient id="lucia-sky-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#0284c7" />
                <stop offset="35%" stop-color="#0ea5e9" />
                <stop offset="70%" stop-color="#38bdf8" />
                <stop offset="100%" stop-color="#bae6fd" />
              </linearGradient>
              <linearGradient id="lucia-trail-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.12" />
                <stop offset="70%" stop-color="#7dd3fc" stop-opacity="0.45" />
                <stop offset="100%" stop-color="#e0f2fe" stop-opacity="0.85" />
              </linearGradient>
              <filter id="lucia-glow" x="-15%" y="-30%" width="130%" height="160%">
                <feGaussianBlur stdDeviation="1.1" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <clipPath id="lucia-write-clip">
                <rect ref="clipRect" x="-12" :y="CLIP_Y" width="0" :height="CLIP_H" />
              </clipPath>
            </defs>

            <path
              ref="trail"
              class="landing-write-trail"
              fill="none"
              stroke="url(#lucia-trail-grad)"
              stroke-width="1.1"
              stroke-linecap="round"
              stroke-linejoin="round"
            />

            <text
              class="landing-write-svg-text is-stroke"
              :x="TEXT_X"
              :y="TEXT_Y"
              fill="none"
              stroke="url(#lucia-sky-grad)"
              stroke-width="0.45"
              stroke-linecap="round"
              stroke-linejoin="round"
              paint-order="stroke fill"
              clip-path="url(#lucia-write-clip)"
            >{{ LOGO_TEXT }}</text>

            <text
              ref="writeText"
              class="landing-write-svg-text is-fill"
              :x="TEXT_X"
              :y="TEXT_Y"
              fill="url(#lucia-sky-grad)"
              clip-path="url(#lucia-write-clip)"
              filter="url(#lucia-glow)"
            >{{ LOGO_TEXT }}</text>
          </svg>
          <span ref="pen" class="landing-write-pen" aria-hidden="true" />
        </div>
        <p ref="writeSub" class="landing-intro-sub">个人图床 · AI 智能标签</p>
      </div>
    </div>

    <div class="landing-bg" aria-hidden="true">
      <picture class="landing-picture landing-slides">
        <!-- 切换逻辑与断点保持原样：≤640px 走移动图，>640px 走桌面图；只换了候选格式与宽度档位 -->
        <source
          media="(max-width: 640px)"
          type="image/avif"
          srcset="/bg-mobile-720.avif 720w, /bg-mobile.avif 1080w"
          sizes="100vw"
        >
        <source
          media="(max-width: 640px)"
          type="image/webp"
          srcset="/bg-mobile-720.webp 720w, /bg-mobile.webp 1080w"
          sizes="100vw"
        >
        <source media="(max-width: 640px)" srcset="/bg-mobile.jpg">
        <source type="image/avif" srcset="/bg-1280.avif 1280w, /bg.avif 1920w" sizes="100vw">
        <source type="image/webp" srcset="/bg-1280.webp 1280w, /bg.webp 1920w" sizes="100vw">
        <img src="/bg.jpg" alt="" class="landing-img" fetchpriority="high" decoding="async">
      </picture>
    </div>

    <div class="landing-top">
      <div class="landing-nav">
        <span class="landing-brand-title cfbed-title cfbed-title--sm" translate="no">Lucia Image</span>
        <button class="landing-gallery-link" type="button" @click="enterGallery">
          进入图库
        </button>
      </div>
    </div>

    <div class="landing-hero">
      <button class="landing-cta" type="button" @click="enterGallery">
        <span>进入图库</span>
        <ChevronRightIcon class="landing-cta-arrow" aria-hidden="true" />
        <ChevronRightIcon class="landing-cta-arrow landing-cta-arrow--delay" aria-hidden="true" />
        <ChevronRightIcon class="landing-cta-arrow landing-cta-arrow--delay2" aria-hidden="true" />
      </button>
    </div>

    <div class="landing-bottom">
      <p class="landing-copy">LUCIA IMAGE © {{ new Date().getFullYear() }}</p>
    </div>

  </main>
</template>
