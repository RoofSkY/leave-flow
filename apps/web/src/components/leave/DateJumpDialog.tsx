import { useState } from "react";
import { createPortal } from "react-dom";
import { formatDateKo, localToday } from "../../lib/format.ts";
import { parseJumpDate } from "./dateJump.ts";

/** 원하는 날짜로 이동 (.) — 쓴 말을 날짜로 바꿔 Enter 로 이동 */
export function DateJumpDialog({ onJump, onClose }: { onJump: (date: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const date = parseJumpDate(text, localToday());

  return createPortal(
    // 다른 단축키가 이 창이 열린 동안 멈추도록 modal-overlay 를 씀
    <div
      className="modal-overlay lf-jump-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lf-jump" role="dialog" aria-modal="true" aria-label="원하는 날짜로 이동">
        <span className="lf-jump-label">원하는 날짜로 이동</span>
        <div className="lf-jump-row">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" strokeLinecap="round" />
          </svg>
          <input
            autoFocus
            className="lf-jump-input"
            placeholder="예: 11월 5일, 10주 후"
            value={text}
            aria-invalid={tried && !date}
            onChange={(e) => {
              setText(e.target.value);
              setTried(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (date) onJump(date);
                else setTried(true);
              }
            }}
          />
        </div>
        {(date || tried) && (
          <div className={["lf-jump-hint", !date && "is-error"].filter(Boolean).join(" ")}>
            {date ? `${formatDateKo(date, true)}로 이동` : "알아볼 수 없는 날짜입니다"}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
