import { quartOut } from "svelte/easing";
import { prefersReducedMotion } from "svelte/motion";

/**
 * 모션 공용값(B-7) — app.css 토큰(--dur-fast · --dur · --ease-out-quart)의 JS 짝.
 * Svelte transition·animate·Tween 은 CSS 전역 "움직임 줄이기" 규칙이 닿지 않으므로 길이를 반드시 ms() 로 넣는다
 * — 움직임 줄이기 설정이면 0 이 되어 전부 즉시 바뀐다.
 */
export const DUR_FAST = 150;
export const DUR = 200;

/** --ease-out-quart(cubic-bezier(0.25, 1, 0.5, 1))의 짝 — 1 - (1 - t)^4 */
export const easeOut = quartOut;

export function ms(duration: number): number {
  return prefersReducedMotion.current ? 0 : duration;
}
