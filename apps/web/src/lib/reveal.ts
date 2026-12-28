import { useEffect, type RefObject } from "react";

/** 나타나게 할 큰 덩어리: 표 상자·카드 (안에 든 것끼리는 바깥 것만) */
const SELECTOR = ".table-wrap, .card";

/**
 * 스크롤해서 처음 화면에 들어오는 표 상자·카드를 한 번만 부드럽게 보여 줌 (base.css .lf-reveal).
 * 처음부터 화면 안에 있는 것, 창(모달) 안, 움직임 줄이기 설정이면 그대로 둠.
 * 다 나타나면 표시를 지워 원래 상태로 (고정 위치 팝업 등에 영향 없게)
 */
export function useScrollReveal(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el || !("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const seen = new WeakSet<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = entry.target;
          io.unobserve(target);
          target.classList.add("is-revealed");
          target.addEventListener("transitionend", () => target.classList.remove("lf-reveal", "is-revealed"), {
            once: true,
          });
        }
      },
      { rootMargin: "0px 0px -40px 0px" },
    );
    const scan = () => {
      for (const target of el.querySelectorAll(SELECTOR)) {
        if (seen.has(target)) continue;
        seen.add(target);
        if (target.parentElement?.closest(SELECTOR) || target.closest(".modal")) continue;
        if (target.getBoundingClientRect().top < window.innerHeight) continue;
        target.classList.add("lf-reveal");
        io.observe(target);
      }
    };
    scan();
    const mo = new MutationObserver(scan);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, [root]);
}
